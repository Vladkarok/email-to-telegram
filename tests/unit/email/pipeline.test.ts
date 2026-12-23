import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  queueInboundEmail,
  deliverQueuedEmail,
  type DeliverySettings,
} from "../../../src/email/pipeline.js";
import { ACCEPTED_FOR, processInboundEmail } from "../../helpers/processInboundEmail.js";
import { insertDeliveryAttempt } from "../../../src/db/repos/deliveryAttempts.js";
import { WaitBudget } from "../../../src/telegram/waitBudget.js";
import { getPlanDefinition } from "../../../src/billing/plans.js";
import { metricsRegistry, resetMetricsForTests } from "../../../src/observability/metrics.js";
import { readFileSync } from "fs";
import { join } from "path";

const mockFindAlias = vi.fn();
const mockFindAliasById = vi.fn();
const mockListAllowRules = vi.fn();
const mockAuthenticateSender = vi.fn();
const mockIsDuplicate = vi.fn();
const mockCreateLog = vi.fn();
const mockSettleLog = vi.fn();
const mockReopenLog = vi.fn();
const mockResetLog = vi.fn();
const mockMarkProcessing = vi.fn();
const mockMarkPrepared = vi.fn();
const mockReadPreparation = vi.fn();
const mockListAttachments = vi.fn();
const mockCountRecentDeliveries = vi.fn();
const mockCreateAttachment = vi.fn();
const mockCreateAttachmentLink = vi.fn();
const mockCreateDeliveryViewLink = vi.fn();
const mockSendTelegramPhotos = vi.fn();
const mockWriteAttachment = vi.fn();
const mockDeleteFile = vi.fn();
const mockCheckInboundLimit = vi.fn().mockResolvedValue({ ok: true });
const mockIncrementOrganizationUsageMonth = vi
  .fn()
  .mockResolvedValue({ deliveredCount: 1, rejectedCount: 0 });
const mockIncrementOrganizationStorageUsage = vi.fn().mockResolvedValue(undefined);
const mockDecrementOrganizationStorageUsage = vi.fn().mockResolvedValue(undefined);
const mockUsageMonthForDate = vi.fn(() => "2026-04");
const mockDecrementUserUsageMonth = vi.fn();

vi.mock("../../../src/db/repos/aliases.js", () => ({
  findAliasById: (...args: unknown[]): unknown => mockFindAliasById(...args),
  findAliasByLocalPart: (...args: unknown[]): unknown => mockFindAlias(...args),
  findAliasByLocalPartAndDomainId: (...args: unknown[]): unknown => mockFindAlias(...args),
}));
vi.mock("../../../src/db/repos/allowRules.js", () => ({
  listAllowRules: (...args: unknown[]): unknown => mockListAllowRules(...args),
}));
vi.mock("../../../src/email/authenticateSender.js", () => ({
  authenticateSender: (...args: unknown[]): unknown => mockAuthenticateSender(...args),
}));
vi.mock("../../../src/email/dedup.js", () => ({
  isDuplicate: (...args: unknown[]): unknown => mockIsDuplicate(...args),
}));
vi.mock("../../../src/db/repos/deliveryLogs.js", () => ({
  createDeliveryLog: (...args: unknown[]): unknown => mockCreateLog(...args),
  // Always a promise: the code chains .catch() on these, and a reset mock returns undefined.
  // The owed photos are left out: tests/db/latePhotos.pg.test.ts covers them.
  settleDeliveryLogAfterSend: (db: unknown, id: unknown, outcome: unknown): Promise<unknown> =>
    Promise.resolve(mockSettleLog(db, id, outcome)),
  setPendingPhotos: (): Promise<boolean> => Promise.resolve(true),
  reopenDeliveryLogAfterMigration: (...args: unknown[]): Promise<unknown> =>
    Promise.resolve(mockReopenLog(...args)),
  resetDeliveryLogAfterError: (...args: unknown[]): Promise<unknown> =>
    Promise.resolve(mockResetLog(...args)),
  markDeliveryLogProcessing: (...args: unknown[]): unknown => mockMarkProcessing(...args),
  markDeliveryLogPrepared: (...args: unknown[]): unknown => mockMarkPrepared(...args),
  readDeliveryLogPreparation: (...args: unknown[]): unknown => mockReadPreparation(...args),
  countRecentDeliveriesByAlias: (...args: unknown[]): unknown => mockCountRecentDeliveries(...args),
}));
vi.mock("../../../src/db/repos/deliveryAttempts.js", () => ({
  insertDeliveryAttempt: vi.fn().mockResolvedValue(undefined),
}));
const mockMarkAliasFirstDelivered = vi.fn();
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  markAliasFirstDelivered: (...args: unknown[]): unknown => mockMarkAliasFirstDelivered(...args),
  isFirstMailWindowOpen: vi.fn().mockResolvedValue(false),
  closeFirstMailWindow: vi.fn().mockResolvedValue(undefined),
  findFirstMailOffer: vi.fn().mockResolvedValue(null),
}));

const mockSendTelegram = vi.fn();
vi.mock("../../../src/telegram/sender.js", () => ({
  sendTelegramMessage: (...args: unknown[]): unknown => mockSendTelegram(...args),
  sendTelegramPhotos: (...args: unknown[]): unknown => mockSendTelegramPhotos(...args),
}));

const mockRepairChatMigration = vi.fn();
vi.mock("../../../src/telegram/chatMigration.js", () => ({
  repairChatMigration: (...args: unknown[]): unknown => mockRepairChatMigration(...args),
}));

vi.mock("../../../src/db/repos/attachments.js", () => ({
  createAttachment: (...args: unknown[]): unknown => mockCreateAttachment(...args),
  listAttachmentsByDeliveryLogId: (...args: unknown[]): unknown => mockListAttachments(...args),
}));
vi.mock("../../../src/db/repos/attachmentLinks.js", () => ({
  createAttachmentLink: (...args: unknown[]): unknown => mockCreateAttachmentLink(...args),
}));
vi.mock("../../../src/db/repos/deliveryViewLinks.js", () => ({
  createDeliveryViewLink: (...args: unknown[]): unknown => mockCreateDeliveryViewLink(...args),
}));
const mockDeleteDir = vi.fn();
vi.mock("../../../src/storage/disk.js", () => ({
  writeAttachment: (...args: unknown[]): unknown => mockWriteAttachment(...args),
  deleteFile: (...args: unknown[]): unknown => mockDeleteFile(...args),
  deleteDir: (...args: unknown[]): unknown => mockDeleteDir(...args),
}));
const mockResolveInboundPlan = vi.fn();
vi.mock("../../../src/billing/limits.js", async () => {
  const { getPlanDefinition } = await import("../../../src/billing/plans.js");
  return {
    checkInboundLimitForPlan: (...args: unknown[]): unknown => mockCheckInboundLimit(...args),
    // Tracked; falls back to the free plan.
    resolveInboundPlan: (...args: unknown[]): unknown =>
      mockResolveInboundPlan(...args) ??
      Promise.resolve({ hosted: true, user: null, plan: getPlanDefinition("free") }),
  };
});
vi.mock("../../../src/db/repos/usage.js", () => ({
  incrementUserUsageMonth: (...args: unknown[]): unknown =>
    mockIncrementOrganizationUsageMonth(...args),
  usageMonthForDate: (): unknown => mockUsageMonthForDate(),
  decrementUserUsageMonth: (...args: unknown[]): unknown => mockDecrementUserUsageMonth(...args),
}));
vi.mock("../../../src/db/repos/storageUsage.js", () => ({
  incrementUserStorageUsage: (...args: unknown[]): unknown =>
    mockIncrementOrganizationStorageUsage(...args),
  decrementUserStorageUsage: (...args: unknown[]): unknown =>
    mockDecrementOrganizationStorageUsage(...args),
}));

function fixture(name: string): Buffer {
  return readFileSync(join(import.meta.dirname, "../../fixtures", name));
}

function simpleEmail() {
  return fixture("simple.eml");
}

const PIPELINE_CONFIG: DeliverySettings = {
  publicBaseUrl: "https://mail.example.com",
  attachmentDir: "/tmp/att",
  attachmentTtlHours: 24,
  rawEmailTtlHours: 24,
  telegramRichMessagesEnabled: true,
};

const activeAlias = {
  id: "alias-uuid-1",
  localPart: "alerts",
  fullAddress: "alerts@example.com",
  createdBy: 1n,
  chatId: 100n,
  messageThreadId: null,
  status: "active",
  renderMode: "plaintext",
  privacyModeEnabled: false,
  bodyDedupEnabled: false,
};

const authenticatedExampleRules = [{ matchType: "domain", matchValue: "example.com" }];

// What a nested tx.transaction() hands its callback: the savepoint handle.
const SAVEPOINT = { savepoint: true };
const mockSavepoint = vi.fn();

function fakeTx<E>(execute: E) {
  return {
    execute,
    transaction: async <T>(fn: (savepoint: unknown) => Promise<T>): Promise<T> => {
      mockSavepoint();
      return fn(SAVEPOINT);
    },
  };
}

function fakeDb() {
  return {
    transaction: async <T>(
      fn: (tx: ReturnType<typeof fakeTx<ReturnType<typeof vi.fn>>>) => Promise<T>,
    ) => fn(fakeTx(vi.fn().mockResolvedValue(undefined))),
  };
}

function fakeDbHarness() {
  const execute = vi.fn().mockResolvedValue(undefined);
  return {
    db: {
      transaction: async <T>(fn: (tx: ReturnType<typeof fakeTx<typeof execute>>) => Promise<T>) =>
        fn(fakeTx(execute)),
    } as Parameters<typeof processInboundEmail>[0],
    execute,
  };
}

describe("processInboundEmail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockCheckInboundLimit.mockResolvedValue({ ok: true });
    mockListAllowRules.mockResolvedValue(authenticatedExampleRules);
    mockAuthenticateSender.mockResolvedValue({
      headerFromEmail: "sender@example.com",
      headerFromDomain: "example.com",
      authenticatedDomains: ["example.com"],
      status: "pass",
    });
    mockFindAliasById.mockResolvedValue(activeAlias);
    mockIncrementOrganizationUsageMonth.mockResolvedValue({ deliveredCount: 1, rejectedCount: 0 });
    mockIncrementOrganizationStorageUsage.mockResolvedValue(undefined);
    mockDecrementOrganizationStorageUsage.mockResolvedValue(undefined);
    mockDeleteFile.mockResolvedValue(undefined);
    mockUsageMonthForDate.mockReturnValue("2026-04");
    mockCountRecentDeliveries.mockResolvedValue(0);
    // createAttachment returns the inserted row.
    mockCreateAttachment.mockImplementation((_db: unknown, row: object) => Promise.resolve(row));
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockMarkProcessing.mockResolvedValue(true);
    mockDeleteDir.mockResolvedValue(undefined);
    mockCreateAttachmentLink.mockResolvedValue(undefined);
    mockCreateDeliveryViewLink.mockResolvedValue(undefined);
    mockWriteAttachment.mockResolvedValue({
      encryptionMode: "none",
      wrappedDek: null,
      kekKeyId: null,
      encryptedAt: null,
    });
    mockSendTelegramPhotos.mockResolvedValue({ ok: true, failedPhotos: [] });
    process.env["HMAC_SECRET"] = "hmac-secret-test-32chars-abcdef";
  });

  it("returns a domainless sender rejection when the mail has several From addresses", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      null,
      {
        rawEmail: Buffer.from("From: a@one.example, b@two.example\r\nSubject: two\r\n\r\nbody"),
        localPart: "alerts",
      },
      PIPELINE_CONFIG,
    );
    expect(result).toEqual({
      ok: false,
      reason: "sender_not_allowed",
      senderRejection: { aliasId: "alias-uuid-1", headerFromDomain: null },
    });
  });

  it("allows authenticated RFC5322 From when envelopeFrom is missing", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-no-envelope" });
    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      null,
      {
        rawEmail: Buffer.from("From: allowed@example.com\r\nSubject: spoof\r\n\r\nbody"),
        localPart: "alerts",
      },
      PIPELINE_CONFIG,
    );
    expect(result).toEqual({ ok: true });
    expect(mockAuthenticateSender).toHaveBeenCalledWith(expect.any(Buffer), null);
  });

  describe("the owner's plan in the queue transaction", () => {
    it("uses one plan, resolved in the transaction, for quota and hourly cap", async () => {
      const pro = getPlanDefinition("pro");
      const snapshot = {
        hosted: true,
        user: { id: 1n },
        plan: { ...pro, limits: { ...pro.limits, aliasEmailsPerHour: 2 } },
      };
      // Only the first resolution gets the snapshot; a second one would see
      // the free plan's 60 and let the mail through.
      mockResolveInboundPlan.mockResolvedValueOnce(snapshot);
      mockFindAlias.mockResolvedValue(activeAlias);
      mockIsDuplicate.mockResolvedValue(false);
      mockCountRecentDeliveries.mockResolvedValue(2);
      const { db, execute } = fakeDbHarness();

      const result = await queueInboundEmail(db, {
        acceptedFor: ACCEPTED_FOR,
        rawEmail: simpleEmail(),
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
      });

      expect(result).toMatchObject({ queued: false, result: { reason: "rate_limited" } });
      expect(mockResolveInboundPlan).toHaveBeenCalledOnce();
      const [resolvedWith, ownerId] = mockResolveInboundPlan.mock.calls[0] as [unknown, bigint];
      expect(resolvedWith).toHaveProperty("execute", execute); // the transaction
      expect(ownerId).toBe(1n);
      expect(mockCheckInboundLimit.mock.calls[0]?.[1]).toBe(snapshot);
    });

    it("resolves the plan and the hour window only after both locks", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        vi.setSystemTime(new Date("2026-10-06T12:00:00Z"));
        const order: string[] = [];
        const { db, execute } = fakeDbHarness();
        execute.mockImplementation(() => {
          order.push("lock");
          // The second lock waited ten minutes.
          if (order.length === 2) vi.setSystemTime(new Date("2026-10-06T12:10:00Z"));
          return Promise.resolve(undefined);
        });
        mockResolveInboundPlan.mockImplementationOnce(() => {
          order.push("resolve");
          return Promise.resolve({ hosted: true, user: null, plan: getPlanDefinition("free") });
        });
        mockFindAlias.mockResolvedValue(activeAlias);
        mockIsDuplicate.mockResolvedValue(false);
        mockCreateLog.mockResolvedValue({ id: "log-uuid-window" });
        mockCountRecentDeliveries.mockResolvedValue(0);

        await queueInboundEmail(db, {
          acceptedFor: ACCEPTED_FOR,
          rawEmail: simpleEmail(),
          localPart: "alerts",
          envelopeFrom: "sender@example.com",
        });

        expect(order).toEqual(["lock", "lock", "resolve"]);
        expect(mockCountRecentDeliveries.mock.calls[0]?.[2]).toEqual(
          new Date("2026-10-06T11:10:00Z"),
        );
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("persists the authoritative envelopeFrom in the delivery log", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-uuid-audit" });
    mockSettleLog.mockResolvedValue(undefined);

    await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      null,
      {
        rawEmail: simpleEmail(),
        rawEmailPath: "/data/rawemails/2026-01-01/test.eml",
        localPart: "alerts",
        envelopeFrom: "real-sender@sender.example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockCreateLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        envelopeFrom: "real-sender@sender.example.com",
        rawEmailPath: "/data/rawemails/2026-01-01/test.eml",
        bodyDedupApplied: false,
      }),
    );
  });

  it("passes the alias body dedup setting into the duplicate check and delivery log", async () => {
    mockFindAlias.mockResolvedValue({ ...activeAlias, bodyDedupEnabled: true });
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-dedup-enabled" });
    mockSettleLog.mockResolvedValue(undefined);

    await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      null,
      {
        rawEmail: simpleEmail(),
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockIsDuplicate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bodyDedupEnabled: true }),
    );
    expect(mockCreateLog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ bodyDedupApplied: true }),
    );
  });

  it("returns ok:true when api is null (no send)", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-uuid-1" });
    mockSettleLog.mockResolvedValue(undefined);

    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      null,
      {
        rawEmail: simpleEmail(),
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );
    expect(result).toEqual({ ok: true });
  });

  it("delivers and returns ok:true on successful send", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-uuid-2" });
    mockSettleLog.mockResolvedValue(undefined);
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 42 });

    const fakeApi = {} as Parameters<typeof processInboundEmail>[1];
    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      fakeApi,
      {
        rawEmail: simpleEmail(),
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );
    expect(result).toEqual({ ok: true });
    expect(vi.mocked(insertDeliveryAttempt)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        deliveryLogId: "log-uuid-2",
        attemptNo: 1,
        status: "succeeded",
        telegramMessageId: 42n,
      }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(expect.anything(), "log-uuid-2", "delivered");
    // The alias is now working: the first-delivered marker follows the
    // persisted success.
    expect(mockMarkAliasFirstDelivered).toHaveBeenCalledWith(expect.anything(), activeAlias.id);
    expect(mockMarkAliasFirstDelivered.mock.invocationCallOrder[0]).toBeGreaterThan(
      mockSettleLog.mock.invocationCallOrder[0] ?? Infinity,
    );
  });

  it("cleans quoted replies from the email body before sending to Telegram", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-quoted" });
    mockSettleLog.mockResolvedValue(undefined);
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 43 });

    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        rawEmail: fixture("quoted-reply.eml"),
        localPart: "alerts",
        envelopeFrom: "colleague@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(result).toEqual({ ok: true });
    const [, opts] = mockSendTelegram.mock.calls[0] as [unknown, { text: string }];
    expect(opts.text).toContain("Sounds good, see you then!");
    expect(opts.text).not.toContain("Can everyone join the meeting tomorrow");
  });

  it("returns send_failed when Telegram delivery fails", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCreateLog.mockResolvedValue({ id: "log-uuid-3" });
    mockSettleLog.mockResolvedValue(undefined);
    mockSendTelegram.mockResolvedValue({ ok: false, error: "flood wait" });

    const fakeApi = {} as Parameters<typeof processInboundEmail>[1];
    const result = await processInboundEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      fakeApi,
      {
        rawEmail: simpleEmail(),
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );
    expect(result).toEqual({ ok: false, reason: "send_failed" });
    expect(mockSettleLog).toHaveBeenCalledWith(expect.anything(), "log-uuid-3", "failed");
    expect(mockMarkAliasFirstDelivered).not.toHaveBeenCalled();
    expect(mockIncrementOrganizationUsageMonth).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        userId: activeAlias.createdBy,
        deliveredCount: 1,
      }),
    );
  });

  // Queue-time refusal wiring (parser/renderer fixture coverage lives in
  // parser.test.ts, renderer.test.ts, and goldenRender.test.ts).
  describe("queue-time refusals", () => {
    async function run(name: string, envelopeFrom?: string) {
      return processInboundEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as never,
        {
          rawEmail: fixture(name),
          localPart: "alerts",
          envelopeFrom,
        },
        PIPELINE_CONFIG,
      );
    }

    beforeEach(() => {
      mockFindAlias.mockResolvedValue(activeAlias);
      mockIsDuplicate.mockResolvedValue(false);
      mockCreateLog.mockResolvedValue({ id: "log-fixture" });
      mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 99 });
    });

    it.each([
      ["unknown", null],
      ["paused", { ...activeAlias, status: "paused" }],
    ])("refuses a %s alias as alias_not_found", async (_label, alias) => {
      mockFindAlias.mockResolvedValue(alias);
      expect(await run("simple.eml")).toEqual({ ok: false, reason: "alias_not_found" });
      expect(mockSendTelegram).not.toHaveBeenCalled();
    });

    it("refuses a sender no rule allows, carrying the From domain for the owner's notice", async () => {
      mockListAllowRules.mockResolvedValue([
        { matchType: "domain", matchValue: "trusted.example" },
      ]);
      expect(await run("simple.eml", "spam@attacker.com")).toEqual({
        ok: false,
        reason: "sender_not_allowed",
        senderRejection: { aliasId: activeAlias.id, headerFromDomain: "example.com" },
      });
      expect(mockSendTelegram).not.toHaveBeenCalled();
    });

    it("refuses a duplicate Message-ID without logging or sending", async () => {
      mockIsDuplicate.mockResolvedValue(true);
      expect(await run("simple.eml", "sender@example.com")).toEqual({
        ok: false,
        reason: "duplicate",
      });
      expect(mockCreateLog).not.toHaveBeenCalled();
      expect(mockSendTelegram).not.toHaveBeenCalled();
    });
  });
});

describe("queueInboundEmail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockFindAliasById.mockResolvedValue(activeAlias);
    mockCheckInboundLimit.mockResolvedValue({ ok: true });
    mockIncrementOrganizationUsageMonth.mockResolvedValue({ deliveredCount: 1, rejectedCount: 0 });
    mockIncrementOrganizationStorageUsage.mockResolvedValue(undefined);
    mockDecrementOrganizationStorageUsage.mockResolvedValue(undefined);
    mockDeleteFile.mockResolvedValue(undefined);
    mockUsageMonthForDate.mockReturnValue("2026-04");
    mockListAllowRules.mockResolvedValue(authenticatedExampleRules);
    mockAuthenticateSender.mockResolvedValue({
      headerFromEmail: "sender@example.com",
      headerFromDomain: "example.com",
      authenticatedDomains: ["example.com"],
      status: "pass",
    });
  });

  it("returns duplicate when the delivery-log insert loses a DB race", async () => {
    mockFindAlias.mockResolvedValue(activeAlias);
    mockIsDuplicate.mockResolvedValue(false);
    mockCountRecentDeliveries.mockResolvedValue(0);
    mockCreateLog.mockResolvedValue(null);
    const harness = fakeDbHarness();

    const result = await queueInboundEmail(harness.db, {
      acceptedFor: ACCEPTED_FOR,
      rawEmail: simpleEmail(),
      rawEmailPath: "/data/rawemails/test.eml",
      localPart: "alerts",
      envelopeFrom: "sender@example.com",
    });

    expect(result).toEqual({ queued: false, result: { ok: false, reason: "duplicate" } });
    // The winner of the race was charged; the loser must not be.
    expect(mockIncrementOrganizationUsageMonth).not.toHaveBeenCalled();
  });
});

describe("deliverQueuedEmail", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockSettleLog.mockResolvedValue(undefined);
    mockFindAliasById.mockResolvedValue(activeAlias);
    mockDeleteFile.mockResolvedValue(undefined);
    mockDecrementOrganizationStorageUsage.mockResolvedValue(undefined);
    // createAttachment returns the inserted row.
    mockCreateAttachment.mockImplementation((_db: unknown, row: object) => Promise.resolve(row));
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockMarkProcessing.mockResolvedValue(true);
    mockDeleteDir.mockResolvedValue(undefined);
    mockCreateAttachmentLink.mockResolvedValue(undefined);
    mockCreateDeliveryViewLink.mockResolvedValue(undefined);
    mockRepairChatMigration.mockResolvedValue({ aliasCount: 1 });
    mockWriteAttachment.mockResolvedValue({
      encryptionMode: "none",
      wrappedDek: null,
      kekKeyId: null,
      encryptedAt: null,
    });
    mockSendTelegramPhotos.mockResolvedValue({ ok: true, failedPhotos: [] });
    process.env["HMAC_SECRET"] = "hmac-secret-test-32chars-abcdef";
  });

  it("marks the queued delivery failed when an unexpected error escapes", async () => {
    mockSendTelegram.mockRejectedValue(new Error("telegram exploded"));

    await expect(
      deliverQueuedEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as Parameters<typeof processInboundEmail>[1],
        {
          alias: activeAlias,
          parsed: {
            messageId: "<id@test>",
            subject: "Hi",
            envelopeFrom: "sender@example.com",
            headerFrom: "Sender <sender@example.com>",
            headerFromDisplay: "Sender <sender@example.com>",
            headerFromEmail: "sender@example.com",
            headerFromDomain: "example.com",
            textBody: "hello",
            htmlBody: null,
            bodySha256: "hash",
            attachments: [],
            rawSizeBytes: 5,
          },
          deliveryLog: { id: "log-failed" } as never,
          envelopeFrom: "sender@example.com",
        },
        PIPELINE_CONFIG,
      ),
    ).rejects.toThrow("telegram exploded");

    expect(mockMarkProcessing).toHaveBeenCalledWith(expect.anything(), "log-failed");
    expect(mockResetLog).toHaveBeenCalledWith(expect.anything(), "log-failed");
  });

  it("aborts before Telegram send when the queued alias was deleted", async () => {
    mockFindAliasById.mockResolvedValue(null);

    const result = await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Hi",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [],
          rawSizeBytes: 5,
        },
        deliveryLog: { id: "log-deleted" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(result).toEqual({ ok: false, reason: "user_deleted" });
    expect(mockSendTelegram).not.toHaveBeenCalled();
    // The log is left as queued: neither claimed for processing nor settled.
    expect(mockMarkProcessing).not.toHaveBeenCalled();
    expect(mockSettleLog).not.toHaveBeenCalled();
  });

  it.each(["retrying", "delivered"])(
    "leaves a log the retry worker already moved to %s alone: no send, no reset, no storage",
    async () => {
      // The guarded markDeliveryLogProcessing finds the log no longer `received`.
      mockMarkProcessing.mockResolvedValue(false);

      const result = await deliverQueuedEmail(
        fakeDb() as never,
        {} as Parameters<typeof processInboundEmail>[1],
        {
          alias: activeAlias as never,
          parsed: {
            messageId: "<id@test>",
            subject: "Hi",
            envelopeFrom: "sender@example.com",
            headerFrom: "Sender <sender@example.com>",
            headerFromDisplay: "Sender <sender@example.com>",
            headerFromEmail: "sender@example.com",
            headerFromDomain: "example.com",
            textBody: "hello",
            htmlBody: null,
            bodySha256: "hash",
            attachments: [
              {
                filename: "report.pdf",
                contentType: "application/pdf",
                sizeBytes: 3,
                sha256: "abc",
                content: Buffer.from("pdf"),
              },
            ],
            rawSizeBytes: 5,
          },
          deliveryLog: { id: "log-claimed" } as never,
          envelopeFrom: "sender@example.com",
        },
        PIPELINE_CONFIG,
      );

      expect(result).toEqual({ ok: true });
      expect(mockMarkProcessing).toHaveBeenCalledWith(expect.anything(), "log-claimed");
      expect(mockWriteAttachment).not.toHaveBeenCalled();
      expect(mockCreateAttachment).not.toHaveBeenCalled();
      expect(mockSendTelegram).not.toHaveBeenCalled();
      expect(mockSettleLog).not.toHaveBeenCalled();
      expect(mockResetLog).not.toHaveBeenCalled();
    },
  );

  it("delivers the whole attempt to the route from the fresh pre-send read (move after queue)", async () => {
    // The queued job still carries the old chat (100n); the alias was moved
    // to chat 999n / thread 7n between queueing and this delivery attempt.
    mockFindAliasById.mockResolvedValue({ ...activeAlias, chatId: 999n, messageThreadId: 7n });
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 77 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Moved",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [],
          rawSizeBytes: 5,
        },
        deliveryLog: { id: "log-moved" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockSendTelegram).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: 999n, threadId: 7n }),
      expect.any(WaitBudget),
    );
    expect(vi.mocked(insertDeliveryAttempt)).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ targetChatId: 999n, targetThreadId: 7n }),
    );
  });

  it("uses HTML parse mode for html-rendered deliveries", async () => {
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 77 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: { ...activeAlias, renderMode: "html" },
        parsed: {
          messageId: "<id@test>",
          subject: "Markdown",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "Heading\n\nBold",
          htmlBody: "<h1>Heading</h1><p><b>Bold</b></p>",
          bodySha256: "hash",
          attachments: [],
          rawSizeBytes: 5,
        },
        deliveryLog: { id: "log-markdown" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    const [, opts] = mockSendTelegram.mock.calls[0] as [
      unknown,
      { parseMode?: string; text: string; richHtml?: string; richMessagesEnabled?: boolean },
    ];
    expect(opts.parseMode).toBe("HTML");
    expect(opts.text).toContain("<b>Heading</b>");
    expect(opts.text).toContain("<b>Bold</b>");
    expect(opts.richHtml).toContain("<h1>Heading</h1>");
    expect(opts.richMessagesEnabled).toBe(true);
  });

  it("passes the rich ineligibility reason of an over-limit body to the send", async () => {
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 98 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: { ...activeAlias, renderMode: "html" },
        parsed: {
          messageId: "<id@test>",
          subject: "Big",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: null,
          htmlBody: "<p>x</p>".repeat(501),
          bodySha256: "hash",
          attachments: [],
          rawSizeBytes: 5,
        },
        deliveryLog: { id: "log-over-limit" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    const [, opts] = mockSendTelegram.mock.calls[0] as [
      unknown,
      { richHtml?: string; richIneligibleReason?: string },
    ];
    expect(opts.richHtml).toBeUndefined();
    expect(opts.richIneligibleReason).toBe("block_limit");
  });

  it("hides body and photos in privacy mode, creating a view link using rawEmailTtlHours and no attachment links", async () => {
    const privacyAlias = { ...activeAlias, privacyModeEnabled: true };
    const receivedAt = new Date("2026-04-07T12:00:00.000Z");
    mockFindAliasById.mockResolvedValue(privacyAlias);
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 88 });

    const result = await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: privacyAlias,
        parsed: {
          messageId: "<id@privacy>",
          subject: "Private code",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "Secret body 999999",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "report.pdf",
              contentType: "application/pdf",
              sizeBytes: 12,
              sha256: "pdf-hash",
              content: Buffer.from("pdf-bytes"),
            },
            {
              filename: "pic.png",
              contentType: "image/png",
              sizeBytes: 100,
              sha256: "png-hash",
              content: Buffer.from("png-bytes"),
            },
          ],
          rawSizeBytes: 112,
        },
        deliveryLog: {
          id: "log-privacy",
          rawEmailPath: "/data/rawemails/2026-04-07/privacy.eml",
          receivedAt,
        } as never,
        envelopeFrom: "sender@example.com",
      },
      { ...PIPELINE_CONFIG, attachmentTtlHours: 12, rawEmailTtlHours: 72 },
    );

    expect(result).toEqual({ ok: true });
    expect(mockCreateAttachment).toHaveBeenCalledTimes(2);
    expect(mockCreateAttachmentLink).not.toHaveBeenCalled();
    expect(mockSendTelegramPhotos).not.toHaveBeenCalled();
    expect(mockCreateDeliveryViewLink).toHaveBeenCalledOnce();
    const [, viewLogId, , expiresAt] = mockCreateDeliveryViewLink.mock.calls[0] as [
      unknown,
      string,
      string,
      Date,
    ];
    expect(viewLogId).toBe("log-privacy");
    expect(expiresAt).toEqual(new Date(receivedAt.getTime() + 72 * 3_600_000));

    const [, opts] = mockSendTelegram.mock.calls[0] as [unknown, { text: string }];
    expect(opts.text).toContain("https://mail.example.com/view/");
    expect(opts.text).not.toContain("Secret body 999999");
  });

  it("sends a fallback download link when inline photo upload fails", async () => {
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 50 });
    mockSendTelegramPhotos.mockImplementationOnce(
      (_api: unknown, opts: { photos: Array<{ id: string; storagePath: string }> }) =>
        Promise.resolve({ ok: false, failedPhotos: opts.photos }),
    );

    const result = await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@photo-fallback>",
          subject: "Photo",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "See attached photo",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "photo.png",
              contentType: "image/png",
              sizeBytes: 100,
              sha256: "png-hash",
              content: Buffer.from("png-bytes"),
            },
          ],
          rawSizeBytes: 100,
        },
        deliveryLog: { id: "log-photo-fallback" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(result).toEqual({ ok: true });
    expect(mockSendTelegramPhotos).toHaveBeenCalledOnce();
    expect(mockCreateAttachmentLink).toHaveBeenCalledOnce();
    expect(mockSendTelegram).toHaveBeenCalledTimes(2);
    const [, fallbackOpts] = mockSendTelegram.mock.calls[1] as [unknown, { text: string }];
    expect(fallbackOpts.text).toContain("photo.png");
    expect(fallbackOpts.text).toContain("https://mail.example.com/dl/");
  });

  it("maps a photo-phase chat migration to chat_migrated and reopens the log", async () => {
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 51 });
    mockSendTelegramPhotos.mockResolvedValueOnce({
      ok: false,
      failedPhotos: [],
      failure: {
        code: 400,
        description: "Bad Request: group chat was upgraded to a supergroup chat",
        transient: false,
        migrateToChatId: -100999888777n,
      },
    });

    const result = await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@photo-migrate>",
          subject: "Photo migrate",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "photo.png",
              contentType: "image/png",
              sizeBytes: 100,
              sha256: "png-hash",
              content: Buffer.from("png-bytes"),
            },
          ],
          rawSizeBytes: 100,
        },
        deliveryLog: { id: "log-photo-migrate" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(result).toEqual({ ok: false, reason: "chat_migrated" });
    expect(mockRepairChatMigration).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      activeAlias.chatId,
      -100999888777n,
    );
    expect(mockReopenLog).toHaveBeenCalledWith(expect.anything(), "log-photo-migrate");
  });

  it("releases reserved attachment storage when attachment persistence fails", async () => {
    mockCreateAttachment.mockRejectedValueOnce(new Error("insert failed"));
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 99 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Attachment failure",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "report.pdf",
              contentType: "application/pdf",
              sizeBytes: 12,
              sha256: "pdf-hash",
              content: Buffer.from("pdf-bytes"),
            },
          ],
          rawSizeBytes: 12,
        },
        deliveryLog: { id: "log-attachment-fail" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockDeleteFile).toHaveBeenCalled();
    expect(mockDecrementOrganizationStorageUsage).toHaveBeenCalledWith(
      expect.anything(),
      activeAlias.createdBy,
      { attachmentBytes: 12n },
    );
  });

  it("does not release attachment storage when rollback file deletion fails", async () => {
    mockCreateAttachment.mockRejectedValueOnce(new Error("insert failed"));
    mockDeleteFile.mockRejectedValueOnce(new Error("unlink failed"));
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 99 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Attachment rollback failure",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "report.pdf",
              contentType: "application/pdf",
              sizeBytes: 12,
              sha256: "pdf-hash",
              content: Buffer.from("pdf-bytes"),
            },
          ],
          rawSizeBytes: 12,
        },
        deliveryLog: { id: "log-attachment-rollback-fail" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockDecrementOrganizationStorageUsage).not.toHaveBeenCalled();
  });

  it("does not release attachment storage after the attachment row already exists", async () => {
    mockCreateAttachment.mockResolvedValueOnce({
      id: "att-uuid-1",
      encryptionMode: "none",
      wrappedDek: null,
      kekKeyId: null,
    });
    mockCreateAttachmentLink.mockRejectedValueOnce(new Error("link insert failed"));
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 99 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Attachment link failure",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "report.pdf",
              contentType: "application/pdf",
              sizeBytes: 12,
              sha256: "pdf-hash",
              content: Buffer.from("pdf-bytes"),
            },
          ],
          rawSizeBytes: 12,
        },
        deliveryLog: { id: "log-attachment-link-fail" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockDeleteFile).not.toHaveBeenCalled();
    expect(mockDecrementOrganizationStorageUsage).not.toHaveBeenCalled();
  });

  it("persists attachment encryption metadata returned by storage", async () => {
    mockWriteAttachment.mockResolvedValueOnce({
      encryptionMode: "local-v1",
      wrappedDek: "wrapped-dek",
      kekKeyId: "test-key",
      encryptedAt: new Date("2026-04-07T12:30:00.000Z"),
    });
    mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 99 });

    await deliverQueuedEmail(
      fakeDb() as Parameters<typeof processInboundEmail>[0],
      {} as Parameters<typeof processInboundEmail>[1],
      {
        alias: activeAlias,
        parsed: {
          messageId: "<id@test>",
          subject: "Encrypted attachment",
          envelopeFrom: "sender@example.com",
          headerFrom: "Sender <sender@example.com>",
          headerFromDisplay: "Sender <sender@example.com>",
          headerFromEmail: "sender@example.com",
          headerFromDomain: "example.com",
          textBody: "hello",
          htmlBody: null,
          bodySha256: "hash",
          attachments: [
            {
              filename: "report.pdf",
              contentType: "application/pdf",
              sizeBytes: 12,
              sha256: "pdf-hash",
              content: Buffer.from("pdf-bytes"),
            },
          ],
          rawSizeBytes: 12,
        },
        deliveryLog: { id: "log-encrypted" } as never,
        envelopeFrom: "sender@example.com",
      },
      PIPELINE_CONFIG,
    );

    expect(mockCreateAttachment).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        encryptionMode: "local-v1",
        wrappedDek: "wrapped-dek",
        kekKeyId: "test-key",
        encryptedAt: new Date("2026-04-07T12:30:00.000Z"),
      }),
    );
  });

  describe("delivery metrics", () => {
    const latencyJob = (
      deliveryLog: object,
      attachments: Array<Record<string, unknown>> = [],
    ): Parameters<typeof deliverQueuedEmail>[2] => ({
      alias: activeAlias,
      parsed: {
        messageId: "<id@test>",
        subject: "Hi",
        envelopeFrom: "sender@example.com",
        headerFrom: "Sender <sender@example.com>",
        headerFromDisplay: "Sender <sender@example.com>",
        headerFromEmail: "sender@example.com",
        headerFromDomain: "example.com",
        textBody: "hello",
        htmlBody: null,
        bodySha256: "hash",
        attachments,
        rawSizeBytes: 10,
      },
      deliveryLog: deliveryLog as never,
      envelopeFrom: "sender@example.com",
    });

    const initialLatency = async (): Promise<{ count: number; sum: number }> => {
      const text = await metricsRegistry.getSingleMetricAsString(
        "email_to_telegram_delivery_latency_seconds",
      );
      return {
        count: Number(/_count\{[^}]*path="initial"[^}]*\} ([\d.]+)/.exec(text)?.[1]),
        sum: Number(/_sum\{[^}]*path="initial"[^}]*\} ([\d.]+)/.exec(text)?.[1]),
      };
    };

    beforeEach(() => {
      resetMetricsForTests();
    });

    it("still delivers when received_at is missing", async () => {
      mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 77 });

      const result = await deliverQueuedEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as Parameters<typeof processInboundEmail>[1],
        latencyJob({ id: "log-latency-no-received-at" }),
        PIPELINE_CONFIG,
      );

      expect(result).toEqual({ ok: true });
      expect((await initialLatency()).count).toBe(0);
    });

    /** Sum of the series of `name` whose labels include `labels`. */
    const metricValue = async (
      name: string,
      labels: Record<string, string> = {},
    ): Promise<number> => {
      const metric = await metricsRegistry.getSingleMetric(name)?.get();
      return (metric?.values ?? [])
        .filter((v) => Object.entries(labels).every(([k, value]) => v.labels[k] === value))
        .reduce((sum, v) => sum + v.value, 0);
    };

    // The first-attempt wiring of the shared attempt module: its path label
    // and its afterCommit counters.
    it("observes received_at → Telegram accepted on the initial path", async () => {
      mockSettleLog.mockResolvedValue(undefined);
      mockSendTelegram.mockResolvedValue({ ok: true, telegramMessageId: 77 });

      const result = await deliverQueuedEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as Parameters<typeof processInboundEmail>[1],
        latencyJob({ id: "log-latency", receivedAt: new Date(Date.now() - 90_000) }),
        PIPELINE_CONFIG,
      );

      expect(result).toEqual({ ok: true });
      const latency = await initialLatency();
      expect(latency.count).toBe(1);
      expect(latency.sum).toBeGreaterThanOrEqual(90);
      expect(latency.sum).toBeLessThan(120);
      expect(
        await metricValue("email_to_telegram_delivery_attempts_total", { result: "succeeded" }),
      ).toBe(1);
      expect(await metricValue("email_to_telegram_telegram_send_failures_total")).toBe(0);
    });

    it("counts a first attempt to a blocked chat as lost (stage initial)", async () => {
      mockSettleLog.mockResolvedValue(undefined);
      mockSendTelegram.mockResolvedValue({
        ok: false,
        error: "Call to 'sendMessage' failed! (403: Forbidden: bot was blocked by the user)",
      });

      const result = await deliverQueuedEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as Parameters<typeof processInboundEmail>[1],
        latencyJob({ id: "log-lost-blocked", receivedAt: new Date() }),
        PIPELINE_CONFIG,
      );

      expect(result).toEqual({ ok: false, reason: "send_failed" });
      expect(mockSettleLog).toHaveBeenCalledWith(
        expect.anything(),
        "log-lost-blocked",
        "permanently_failed",
      );
      expect(
        await metricValue("email_to_telegram_deliveries_lost_total", { stage: "initial" }),
      ).toBe(1);
      expect(
        await metricValue("email_to_telegram_delivery_attempts_total", { result: "failed" }),
      ).toBe(1);
      expect(await metricValue("email_to_telegram_telegram_send_failures_total")).toBe(1);
    });

    // A counted failure only spends retry budget, which the retry worker
    // enforces; the first attempt never closes the log on it.
    it.each([
      ["bad_request", "Call to 'sendMessage' failed! (400: Bad Request: message is too long)"],
      ["other", "something odd happened"],
    ])("leaves a first attempt's %s failure failed, not lost or refunded", async (_, error) => {
      mockSettleLog.mockResolvedValue(undefined);
      mockDecrementUserUsageMonth.mockResolvedValue(undefined);
      mockSendTelegram.mockResolvedValue({ ok: false, error });

      const result = await deliverQueuedEmail(
        fakeDb() as Parameters<typeof processInboundEmail>[0],
        {} as Parameters<typeof processInboundEmail>[1],
        latencyJob({ id: "log-counted", userId: 1n, receivedAt: new Date() }),
        PIPELINE_CONFIG,
      );

      expect(result).toEqual({ ok: false, reason: "send_failed" });
      expect(mockSettleLog).toHaveBeenCalledWith(expect.anything(), "log-counted", "failed");
      expect(await metricValue("email_to_telegram_deliveries_lost_total")).toBe(0);
      expect(mockDecrementUserUsageMonth).not.toHaveBeenCalled();
    });
  });
});
