/**
 * Photos sent after their mail (src/email/latePhotos.ts) through the retry
 * worker, against a real Postgres (TEST_DATABASE_URL). Telegram is faked at the
 * sender.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import { eq } from "drizzle-orm";
import { claimDuePhotos, findLogsWithDuePhotos } from "../../src/db/repos/deliveryLogs.js";
import { tryStartPhotos, notePhotoFlood } from "../../src/telegram/photoPacing.js";
import { markBotHealthy } from "../../src/telegram/health.js";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import {
  readDeliveryLog,
  seedDeliveryLog,
  seedOwnerAndAlias,
} from "../helpers/deliveryFixtures.js";
import type {
  SendOptions,
  SendResult,
  SendPhotosOptions,
  SendPhotosResult,
} from "../../src/telegram/sender.js";
import type { WaitBudget } from "../../src/telegram/waitBudget.js";
import type { TelegramSendFailure } from "../../src/telegram/errorClassifier.js";
import { runCleanup } from "../../src/storage/cleanup.js";
import { pipelineTracker } from "../../src/utils/inFlight.js";
import {
  countMailsWithLostAttachments,
  resetAttachmentHealthForTests,
} from "../../src/observability/attachmentHealth.js";

type Send = (api: unknown, opts: SendOptions, waitBudget: WaitBudget) => Promise<SendResult>;
const mockSend = vi.fn<Send>();
const mockPhotos =
  vi.fn<(api: Api, opts: SendPhotosOptions, budget: WaitBudget) => Promise<SendPhotosResult>>();
vi.mock("../../src/telegram/sender.js", () => ({
  sendTelegramMessage: (...args: Parameters<Send>) => mockSend(...args),
  sendTelegramPhotos: (...args: Parameters<typeof mockPhotos>) => mockPhotos(...args),
}));

const { runRetryWorker } = await import("../../src/email/retry.js");

const OWNER = 7401n;
const CHAT = -7401n;
const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

function failed(failure: Partial<TelegramSendFailure>): SendResult {
  const full: TelegramSendFailure = {
    code: null,
    description: "network",
    migrateToChatId: null,
    retryAfter: null,
    transient: true,
    ...failure,
  };
  return { ok: false, error: full.description, failure: full };
}

describe.skipIf(!hasTestDatabase)("late photos on real Postgres", () => {
  let t: PgTestDatabase;
  let alias: schema.EmailAddress;

  beforeAll(async () => {
    process.env["HMAC_SECRET"] = "hmac-secret-test-32chars-abcdef";
    markBotHealthy();
    t = await createPgTestDatabase();
    await t.migrate();
  });

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockSend.mockReset();
    mockSend.mockResolvedValue({ ok: true, telegramMessageId: 50 });
    mockPhotos.mockReset().mockResolvedValue({ ok: true, failedPhotos: [], retryPhotoIds: [] });
    resetAttachmentHealthForTests();
    alias = await seedOwnerAndAlias(t.db, { owner: OWNER, chatId: CHAT });
  });

  /** A delivered mail with `names` stored; `owed` of them have not arrived. */
  async function seedMail({
    names = ["a.png", "b.png"],
    owed = names,
    retry = [],
    target = alias,
    dueInMs = -1000,
    textAgeMs = 5 * MINUTE_MS,
  }: {
    names?: string[];
    owed?: string[];
    retry?: string[];
    target?: schema.EmailAddress;
    dueInMs?: number;
    textAgeMs?: number;
  } = {}): Promise<string> {
    const log = await seedDeliveryLog(t.db, target, { finalStatus: "delivered" });
    await t.db.insert(schema.deliveryAttempts).values({
      deliveryLogId: log.id,
      attemptNo: 1,
      targetChatId: target.chatId,
      telegramMessageId: 42n,
      status: "succeeded",
      createdAt: new Date(Date.now() - textAgeMs),
    });
    const rows = await t.db
      .insert(schema.attachments)
      .values(
        names.map((name) => ({
          deliveryLogId: log.id,
          originalFilename: name,
          contentType: "image/png",
          sizeBytes: 10,
          storagePath: `/data/att/${name}`,
        })),
      )
      .returning();
    await t.db
      .update(schema.deliveryLogs)
      .set({
        pendingPhotoIds: rows
          .filter((row) => owed.includes(row.originalFilename ?? ""))
          .map((row) => row.id),
        photosDueAt: new Date(Date.now() + dueInMs),
        retryPhotoIds: retry.length
          ? rows.filter((row) => retry.includes(row.originalFilename ?? "")).map((row) => row.id)
          : null,
      })
      .where(eq(schema.deliveryLogs.id, log.id));
    return log.id;
  }

  const run = (shouldStop?: () => boolean, api = {} as Api): Promise<void> =>
    runRetryWorker(t.db, api, {
      settings: {
        publicBaseUrl: "https://mail.example.com",
        attachmentDir: "/data/att",
        attachmentTtlHours: 24,
        rawEmailTtlHours: 24,
        telegramRichMessagesEnabled: true,
      },
      shouldStop,
    });

  /** Minutes until the photos are due, and how many are owed; null when settled. */
  async function owed(id: string): Promise<{ inMinutes: number; count: number } | null> {
    const { pendingPhotoIds, photosDueAt } = await readDeliveryLog(t.db, id);
    if (!photosDueAt) {
      expect(pendingPhotoIds).toBeNull();
      expect(await readDeliveryLog(t.db, id)).toMatchObject({
        retryPhotoIds: null,
        photoRetryStage: 0,
      });
      return null;
    }
    return {
      // `|| 0`: a due time just past rounds to -0.
      inMinutes: Math.round((photosDueAt.getTime() - Date.now()) / MINUTE_MS) || 0,
      count: pendingPhotoIds?.length ?? 0,
    };
  }
  const lost = (ignoreRecipientSide = false): number =>
    countMailsWithLostAttachments(HOUR_MS, ignoreRecipientSide);

  it("sends links for the owed photos only, once, as a reply to the mail", async () => {
    const id = await seedMail({ owed: ["b.png"] });

    await run();
    await run();

    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockPhotos).not.toHaveBeenCalled();
    const opts = mockSend.mock.calls[0]?.[1];
    expect(opts).toMatchObject({ chatId: CHAT, threadId: null, replyToMessageId: 42 });
    expect(opts?.text).toContain("b.png: https://mail.example.com/dl/");
    expect(opts?.text).not.toContain("a.png");
    expect(await owed(id)).toBeNull();
    expect((await readDeliveryLog(t.db, id)).finalStatus).toBe("delivered");
    expect(lost()).toBe(0);
  });

  it("follows a moved alias, without replying into the old chat", async () => {
    await seedMail({ retry: ["a.png"] });
    await t.db.update(schema.emailAddresses).set({ chatId: -9n });
    await run();
    expect(mockPhotos).not.toHaveBeenCalled();
    expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ chatId: -9n });
    expect(mockSend.mock.calls[0]?.[1].replyToMessageId).toBeUndefined();
  });

  it("never uploads photos after moving to another topic of the same chat", async () => {
    await seedMail({ retry: ["a.png"] });
    await t.db.update(schema.emailAddresses).set({ messageThreadId: 123n });
    await run();
    expect(mockPhotos).not.toHaveBeenCalled();
    expect(mockSend.mock.calls[0][1]).toMatchObject({ chatId: CHAT, threadId: 123n });
    expect(mockSend.mock.calls[0][1].replyToMessageId).toBeUndefined();
  });

  it("only retries known refusals and links only the ambiguous or still failed photos", async () => {
    const id = await seedMail({ names: ["a.png", "b.png", "c.png"], retry: ["b.png", "c.png"] });
    mockPhotos.mockImplementationOnce(async (_api, opts) => {
      expect((await readDeliveryLog(t.db, id)).retryPhotoIds).toBeNull();
      return {
        ok: false,
        failedPhotos: [opts.photos[1]],
        retryPhotoIds: [],
        failure: failed({ code: 400, transient: false }).failure,
      };
    });
    await run();
    expect(mockPhotos.mock.calls[0][1].photos.map((p) => p.filename)).toEqual(["b.png", "c.png"]);
    const text = mockSend.mock.calls[0][1].text;
    expect(text).toContain("a.png:");
    expect(text).toContain("c.png:");
    expect(text).not.toContain("b.png:");
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(0);
  });

  it("consumes the upload claim even across a crash and a stale scan", async () => {
    const id = await seedMail({ retry: ["a.png", "b.png"] });
    const [snapshot] = await findLogsWithDuePhotos(t.db, new Date());
    const now = new Date();
    expect(await claimDuePhotos(t.db, snapshot, now, new Date(now.getTime() + 60000))).toBe(true);
    await t.db.update(schema.deliveryLogs).set({ photosDueAt: now });
    expect(await claimDuePhotos(t.db, snapshot, now, new Date(now.getTime() + 60000))).toBe(false);
    await run();
    expect(mockPhotos).not.toHaveBeenCalled();
    expect(mockSend).toHaveBeenCalledOnce();
    expect(await owed(id)).toBeNull();
  });

  it("keeps the next album for a flooded chat and continues with another chat", async () => {
    const retry = ["a.png", "b.png"];
    const first = await seedMail({ retry, dueInMs: -8000 });
    const next = await seedMail({ retry, dueInMs: -4000 });
    const later = await seedMail({ retry, dueInMs: 30000 });
    const expires = await seedMail({
      retry,
      dueInMs: 30000,
      textAgeMs: 24 * HOUR_MS - 3 * MINUTE_MS,
    });
    const alreadyLater = await seedMail({ retry, dueInMs: 20 * MINUTE_MS });
    const [other] = await t.db
      .insert(schema.emailAddresses)
      .values({
        chatId: -999n,
        createdBy: OWNER,
        localPart: "other",
        fullAddress: "other@mail.example.com",
      })
      .returning();
    await seedMail({ retry, target: other });
    const refusal = failed({ code: 429, retryAfter: 600 }).failure!;
    mockPhotos.mockImplementationOnce((_api, opts, budget) => {
      budget.noteFailure(refusal);
      return Promise.resolve({
        ok: false,
        failedPhotos: opts.photos,
        retryPhotoIds: opts.photos.map((p) => p.id),
        failure: refusal,
      });
    });
    await run();
    expect(mockPhotos.mock.calls.map((call) => call[1].chatId)).toEqual([CHAT, other.chatId]);
    expect(await owed(first)).toEqual({ count: 2, inMinutes: 10 });
    expect(await owed(later)).toEqual({ count: 2, inMinutes: 10 });
    expect((await readDeliveryLog(t.db, later)).retryPhotoIds).toHaveLength(2);
    expect(await owed(expires)).toEqual({ count: 2, inMinutes: 3 });
    expect(await owed(alreadyLater)).toEqual({ count: 2, inMinutes: 20 });
    expect((await readDeliveryLog(t.db, first)).retryPhotoIds).toHaveLength(2);
    expect((await readDeliveryLog(t.db, first)).photoRetryStage).toBe(1);
    expect((await readDeliveryLog(t.db, next)).retryPhotoIds).toHaveLength(2);
    expect(mockSend).not.toHaveBeenCalled();
    await run();
    expect(mockPhotos).toHaveBeenCalledTimes(2);
    expect(await owed(next)).toEqual({ count: 2, inMinutes: 10 });
    await t.db
      .update(schema.deliveryLogs)
      .set({ photosDueAt: new Date() })
      .where(eq(schema.deliveryLogs.id, next));
    await run();
    expect(mockPhotos).toHaveBeenCalledTimes(3);
    expect(await owed(next)).toBeNull();
  });

  it("rejects a stale claim even when the same ids return at the next stage", async () => {
    const id = await seedMail({ retry: ["a.png", "b.png"] });
    const [snapshot] = await findLogsWithDuePhotos(t.db, new Date());
    const refusal = failed({ code: 429, retryAfter: 1800 }).failure!;
    mockPhotos.mockImplementationOnce((_api, opts, budget) => {
      budget.noteFailure(refusal);
      return Promise.resolve({
        ok: false,
        failedPhotos: opts.photos,
        retryPhotoIds: opts.photos.map((p) => p.id),
        failure: refusal,
      });
    });
    await run();
    expect(await owed(id)).toEqual({ count: 2, inMinutes: 30 });
    await t.db.update(schema.deliveryLogs).set({ photosDueAt: new Date() });
    expect(await claimDuePhotos(t.db, snapshot, new Date(), null)).toBe(false);
    await run();
    expect(mockPhotos).toHaveBeenCalledTimes(2);
    expect(await owed(id)).toBeNull();
  });

  it("keeps a paced tail at the final stage without linking or resending the successful chunk", async () => {
    const names = Array.from({ length: 11 }, (_, i) => i + ".png");
    const id = await seedMail({ names, retry: names });
    await t.db.update(schema.deliveryLogs).set({ photoRetryStage: 2 });
    mockPhotos.mockImplementationOnce((_api, opts) =>
      Promise.resolve({
        ok: false,
        paced: true,
        failedPhotos: opts.photos.slice(10),
        retryPhotoIds: [opts.photos[10].id],
      }),
    );
    await run();
    expect(mockSend).not.toHaveBeenCalled();
    const row = await readDeliveryLog(t.db, id);
    expect(row.photoRetryStage).toBe(2);
    expect(row.retryPhotoIds).toEqual(row.pendingPhotoIds);
    expect(row.retryPhotoIds).toHaveLength(1);
    await run();
    expect(mockPhotos.mock.calls[1][1].photos.map((p) => p.filename)).toEqual(["10.png"]);
    expect(await owed(id)).toBeNull();
  });

  it("serves a ready chat before a cooling one and stops without claiming the latter", async () => {
    const api = {} as Api;
    const id = await seedMail({ retry: ["a.png"], dueInMs: -5000 });
    const [other] = await t.db
      .insert(schema.emailAddresses)
      .values({
        chatId: -888n,
        createdBy: OWNER,
        localPart: "ready",
        fullAddress: "ready@mail.example.com",
      })
      .returning();
    await seedMail({ retry: ["a.png"], target: other });
    tryStartPhotos(api, CHAT, 10);
    await run(() => mockPhotos.mock.calls.length > 0, api);
    expect(mockPhotos.mock.calls.map((c) => c[1].chatId)).toEqual([other.chatId]);
    expect((await readDeliveryLog(t.db, id)).retryPhotoIds).toHaveLength(1);
  });

  it("preserves a concurrent longer flood when rearming an identical album", async () => {
    const api = {} as Api;
    const id = await seedMail({ retry: ["a.png", "b.png"] });
    mockPhotos.mockImplementationOnce((_api, opts, budget) => {
      const refusal = failed({ code: 429, retryAfter: 1 }).failure!;
      budget.noteFailure(refusal);
      notePhotoFlood(api, CHAT, failed({ code: 429, retryAfter: 2700 }).failure!);
      return Promise.resolve({
        ok: false,
        failedPhotos: opts.photos,
        retryPhotoIds: opts.photos.map((p) => p.id),
        failure: refusal,
      });
    });
    await run(undefined, api);
    expect(await owed(id)).toEqual({ count: 2, inMinutes: 45 });
    expect((await readDeliveryLog(t.db, id)).photoRetryStage).toBe(1);
  });

  it("reserves the last hour for links even with a busy photo queue, but respects floods", async () => {
    const api = {} as Api;
    const id = await seedMail({ retry: ["a.png"], textAgeMs: 23.5 * HOUR_MS });
    await t.db
      .update(schema.deliveryLogs)
      .set({ receivedAt: new Date(Date.now() - 23.5 * HOUR_MS) });
    tryStartPhotos(api, CHAT, 10);
    notePhotoFlood(api, CHAT, failed({ code: 429, retryAfter: 300 }).failure!);
    await run(undefined, api);
    expect(mockSend).not.toHaveBeenCalled();
    expect(await owed(id)).toEqual({ count: 2, inMinutes: 5 });
    await t.db.update(schema.deliveryLogs).set({ photosDueAt: new Date() });
    await run();
    expect(mockSend).toHaveBeenCalledOnce();
    expect(mockPhotos).not.toHaveBeenCalled();
    expect(await owed(id)).toBeNull();
  });

  it("leaves photos that are not due, or whose delivery is still running", async () => {
    await seedMail({ dueInMs: MINUTE_MS });
    await run();
    const active = await seedMail();
    await pipelineTracker.runFor(active, () => run());
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("stops before the next mail at shutdown", async () => {
    await seedMail();
    await run(() => true);
    expect(mockSend).not.toHaveBeenCalled();
  });

  it("waits out a flood limit, however long", async () => {
    const id = await seedMail();
    const flood = failed({ code: 429, description: "Too Many Requests", retryAfter: 30 * 60 });
    mockSend.mockImplementation((_api, _opts, waitBudget) => {
      waitBudget.noteFailure(flood.failure!);
      return Promise.resolve(flood);
    });
    await run();
    expect(await owed(id)).toEqual({ inMinutes: 30, count: 2 });
    expect(lost()).toBe(0);
  });

  it("reports photos a flood limit holds past the day no later than that", async () => {
    const id = await seedMail({ textAgeMs: 24 * HOUR_MS - 5 * MINUTE_MS });
    const flood = failed({ code: 429, description: "Too Many Requests", retryAfter: 3600 });
    mockSend.mockImplementation((_api, _opts, waitBudget) => {
      waitBudget.noteFailure(flood.failure!);
      return Promise.resolve(flood);
    });
    await run();
    expect(await owed(id)).toEqual({ inMinutes: 5, count: 2 });
  });

  it("tries again after an outage, and only what did not arrive", async () => {
    // Two messages: the second one fails.
    const names = Array.from({ length: 30 }, (_, i) => `${i}-${"n".repeat(150)}.png`);
    const id = await seedMail({ names });
    mockSend
      .mockResolvedValueOnce({ ok: true, telegramMessageId: 50 })
      .mockResolvedValueOnce(failed({}));

    await run();

    const first = mockSend.mock.calls[0]?.[1].text ?? "";
    expect(first.length).toBeLessThanOrEqual(4096);
    const sent = first.split("/dl/").length - 1;
    expect(sent).toBeGreaterThan(0);
    expect(await owed(id)).toEqual({ inMinutes: 2, count: 30 - sent });
    // A link is stored only once its message is about to go out.
    const stored = (await t.db.select().from(schema.attachmentLinks)).length;
    expect(stored).toBeGreaterThan(sent);
    expect(stored).toBeLessThan(30);
    expect(lost()).toBe(0);
  });

  it.each([
    ["a refusal of the message", failed({ code: 400, description: "bad", transient: false }), 1],
    ["a blocked bot", failed({ code: 403, description: "Forbidden", transient: false }), 0],
    [
      "a missing right to post",
      failed({ code: 400, description: "Bad Request: not enough rights", transient: false }),
      0,
    ],
  ])("gives up on %s", async (_name, result, countedForOperator) => {
    const id = await seedMail();
    mockSend.mockResolvedValue(result);
    await run();
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(1);
    expect(lost(true)).toBe(countedForOperator);
  });

  it.each([
    ["the mail is a day old", { textAgeMs: 25 * HOUR_MS }, {}, 1],
    ["the alias is paused", {}, { status: "paused" }, 0],
    ["privacy mode was switched on", {}, { privacyModeEnabled: true }, 0],
  ])("gives up when %s", async (_name, mail, aliasValues, countedForOperator) => {
    const id = await seedMail({ ...mail, retry: ["a.png", "b.png"] });
    await t.db.update(schema.emailAddresses).set({ status: "active", ...aliasValues });
    await run();
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockPhotos).not.toHaveBeenCalled();
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(1);
    expect(lost(true)).toBe(countedForOperator);
  });

  it("gives up when the attachments are gone", async () => {
    const id = await seedMail();
    await t.db.delete(schema.attachments);
    await run();
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(1);
  });

  it("outlive the retention of their mail until the loss is counted", async () => {
    const id = await seedMail({ dueInMs: HOUR_MS });
    await t.db.delete(schema.attachments);
    await t.db
      .update(schema.deliveryLogs)
      .set({ rawEmailPath: null, createdAt: new Date(Date.now() - 365 * 24 * HOUR_MS) });
    const cleanup = (): Promise<void> =>
      runCleanup(t.db, {
        attachmentDir: "/nonexistent/att",
        rawEmailDir: "/nonexistent/raw",
        attachmentTtlHours: 24,
        rawEmailTtlHours: 24,
        deliveryLogRetentionDays: 1,
      });
    await cleanup();
    expect(await owed(id)).toMatchObject({ count: 2 });

    // The retry worker never came to it: Telegram has been down for a day.
    await t.db
      .update(schema.deliveryLogs)
      .set({ photosDueAt: new Date(Date.now() - 24 * HOUR_MS - 1000) });
    await cleanup();
    expect(lost()).toBe(1);
    expect(await t.db.select().from(schema.deliveryLogs)).toHaveLength(0);
  });

  it("counts a photo whose attachment is gone and sends the rest", async () => {
    const id = await seedMail();
    await t.db.delete(schema.attachments).where(eq(schema.attachments.originalFilename, "a.png"));
    await run();
    expect(mockSend.mock.calls[0]?.[1].text).toContain("b.png");
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(1);
  });

  it("counts a mail once when one photo is gone and the rest is refused", async () => {
    const id = await seedMail();
    await t.db.delete(schema.attachments).where(eq(schema.attachments.originalFilename, "a.png"));
    mockSend.mockResolvedValue(failed({ code: 403, description: "Forbidden", transient: false }));
    await run();
    expect(await owed(id)).toBeNull();
    expect(lost()).toBe(1);
    expect(lost(true)).toBe(1);
  });

  it("counts no loss for an account erased during the send", async () => {
    await seedMail();
    mockSend.mockImplementation(async () => {
      await t.db.delete(schema.deliveryLogs);
      return failed({ code: 400, description: "bad", transient: false });
    });
    await run();
    expect(lost()).toBe(0);
  });

  it("keeps the photos over an answer that is not about the mail", async () => {
    const id = await seedMail();
    mockSend.mockResolvedValue(
      failed({ code: 401, description: "Unauthorized", transient: false }),
    );
    await run();
    expect(await owed(id)).toEqual({ inMinutes: 2, count: 2 });
    expect(lost()).toBe(0);
  });

  it("ends the pass when Telegram does not answer", async () => {
    await seedMail({ dueInMs: -5000 });
    const next = await seedMail();
    mockSend.mockResolvedValue(failed({}));
    await run();
    expect(mockSend).toHaveBeenCalledOnce();
    expect(await owed(next)).toEqual({ inMinutes: 0, count: 2 });
  });

  it.each([null, 503])(
    "stops on an album outage (%s) even when a paced tail defers links",
    async (code) => {
      const names = Array.from({ length: 11 }, (_, i) => i + ".png");
      const id = await seedMail({ names, retry: names, dueInMs: -8000 });
      const next = await seedMail({ names, retry: names });
      mockPhotos.mockImplementationOnce((_api, opts) =>
        Promise.resolve({
          ok: false,
          paced: true,
          failedPhotos: opts.photos,
          retryPhotoIds: [opts.photos[10].id],
          failure: failed({ code }).failure,
        }),
      );
      await run();
      expect(mockPhotos).toHaveBeenCalledOnce();
      expect(mockSend).not.toHaveBeenCalled();
      const row = await readDeliveryLog(t.db, id);
      expect(row.retryPhotoIds).toEqual(row.pendingPhotoIds?.slice(10));
      expect(row.pendingPhotoIds).toHaveLength(11);
      expect((await readDeliveryLog(t.db, next)).retryPhotoIds).toHaveLength(11);
      expect(lost()).toBe(0);
    },
  );

  it("goes on with the next mail after an unexpected error", async () => {
    const broken = await seedMail({ dueInMs: -5000 });
    const fine = await seedMail();
    mockSend.mockRejectedValueOnce(new Error("boom"));
    await run();
    expect(await owed(broken)).toEqual({ inMinutes: 10, count: 2 });
    expect(await owed(fine)).toBeNull();
  });
});
