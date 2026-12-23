/**
 * Photos sent after their mail (src/email/latePhotos.ts) through the retry
 * worker, against a real Postgres (TEST_DATABASE_URL). Telegram is faked at the
 * sender.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import { eq } from "drizzle-orm";
import { markBotHealthy } from "../../src/telegram/health.js";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import {
  readDeliveryLog,
  seedDeliveryLog,
  seedOwnerAndAlias,
} from "../helpers/deliveryFixtures.js";
import type { SendOptions, SendResult } from "../../src/telegram/sender.js";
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
vi.mock("../../src/telegram/sender.js", () => ({
  sendTelegramMessage: (...args: Parameters<Send>) => mockSend(...args),
  sendTelegramPhotos: () => Promise.reject(new Error("photos are not sent twice")),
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
    resetAttachmentHealthForTests();
    alias = await seedOwnerAndAlias(t.db, { owner: OWNER, chatId: CHAT });
  });

  /** A delivered mail with `names` stored; `owed` of them have not arrived. */
  async function seedMail({
    names = ["a.png", "b.png"],
    owed = names,
    dueInMs = -1000,
    textAgeMs = 5 * MINUTE_MS,
  }: {
    names?: string[];
    owed?: string[];
    dueInMs?: number;
    textAgeMs?: number;
  } = {}): Promise<string> {
    const log = await seedDeliveryLog(t.db, alias, { finalStatus: "delivered" });
    await t.db.insert(schema.deliveryAttempts).values({
      deliveryLogId: log.id,
      attemptNo: 1,
      targetChatId: CHAT,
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
      })
      .where(eq(schema.deliveryLogs.id, log.id));
    return log.id;
  }

  const run = (shouldStop?: () => boolean): Promise<void> =>
    runRetryWorker(t.db, {} as Api, {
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
    const opts = mockSend.mock.calls[0]?.[1];
    expect(opts).toMatchObject({ chatId: CHAT, threadId: null, replyToMessageId: 42 });
    expect(opts?.text).toContain("b.png: https://mail.example.com/dl/");
    expect(opts?.text).not.toContain("a.png");
    expect(await owed(id)).toBeNull();
    expect((await readDeliveryLog(t.db, id)).finalStatus).toBe("delivered");
    expect(lost()).toBe(0);
  });

  it("follows a moved alias, without replying into the old chat", async () => {
    await seedMail();
    await t.db.update(schema.emailAddresses).set({ chatId: -9n });
    await run();
    expect(mockSend.mock.calls[0]?.[1]).toMatchObject({ chatId: -9n });
    expect(mockSend.mock.calls[0]?.[1].replyToMessageId).toBeUndefined();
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
    const id = await seedMail(mail);
    await t.db.update(schema.emailAddresses).set({ status: "active", ...aliasValues });
    await run();
    expect(mockSend).not.toHaveBeenCalled();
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

  it("goes on with the next mail after an unexpected error", async () => {
    const broken = await seedMail({ dueInMs: -5000 });
    const fine = await seedMail();
    mockSend.mockRejectedValueOnce(new Error("boom"));
    await run();
    expect(await owed(broken)).toEqual({ inMinutes: 10, count: 2 });
    expect(await owed(fine)).toBeNull();
  });
});
