import { describe, it, expect, vi, beforeEach } from "vitest";
import { markBotHealthy, markBotUnhealthy } from "../../../src/telegram/health.js";
import { WaitBudget } from "../../../src/telegram/waitBudget.js";
import { metricsRegistry, resetMetricsForTests } from "../../../src/observability/metrics.js";

const mockFindFailedLogs = vi.fn();
const mockClaimLog = vi.fn();
const mockSettleLog = vi.fn();
const mockCloseLog = vi.fn();
const mockReopenLog = vi.fn();
const mockResetLog = vi.fn();
const mockFindAliasById = vi.fn();
const mockCountAttempts = vi.fn();
const mockCountCountedFailed = vi.fn();
const mockInsertAttempt = vi.fn();
const mockReadRawEmail = vi.fn();
const mockSendTelegramMessage = vi.fn();
const mockSendTelegramPhotos = vi.fn();
const mockListAttachments = vi.fn();
const mockCreateAttachmentLink = vi.fn();
const mockCreateDeliveryViewLink = vi.fn();
const mockFindDeliveryLogByRawEmailPath = vi.fn();
const mockListPendingRawEmails = vi.fn();
const mockDeletePendingRawEmailMeta = vi.fn();
const mockDeleteFile = vi.fn();
const mockDiscardPendingRawEmail = vi.fn();
const mockSetCrashCount = vi.fn();
const mockDeleteDir = vi.fn();
const mockDecrementStorage = vi.fn();
// The real predicate: the retry worker's ENOENT-vs-transient split is the behaviour under test.
const { isMissingFileError: actualIsMissingFileError } = await vi.importActual<
  typeof import("../../../src/storage/disk.js")
>("../../../src/storage/disk.js");
const mockReadPreparation = vi.fn();
const mockClearReservation = vi.fn();
const mockMarkPrepared = vi.fn();
const mockMarkProcessing = vi.fn();
const mockCreateAttachment = vi.fn();
const mockWriteAttachment = vi.fn();
const mockQueueInboundEmail = vi.fn();
const mockDeliverQueuedEmail = vi.fn();
const mockPipelineTrackerIsActive = vi.fn();
const mockPipelineTrackerRunFor = vi.fn();

vi.mock("../../../src/db/repos/deliveryLogs.js", () => ({
  findLogsNeedingRetry: (...args: unknown[]): unknown => mockFindFailedLogs(...args),
  claimDeliveryLogForRetry: (...args: unknown[]): unknown => mockClaimLog(...args),
  findDeliveryLogByRawEmailPath: (...args: unknown[]): unknown =>
    mockFindDeliveryLogByRawEmailPath(...args),
  // Always a promise: the code chains .catch() on these, and a reset mock returns undefined.
  // The owed photos are left out: tests/db/latePhotos.pg.test.ts covers them.
  settleDeliveryLogAfterSend: (db: unknown, id: unknown, outcome: unknown): Promise<unknown> =>
    Promise.resolve(mockSettleLog(db, id, outcome)),
  setPendingPhotos: (): Promise<boolean> => Promise.resolve(true),
  findLogsWithDuePhotos: (): Promise<unknown[]> => Promise.resolve([]),
  clearAttachmentReservation: (...args: unknown[]): unknown => mockClearReservation(...args),
  closeDeliveryLogPermanentlyFailed: (...args: unknown[]): Promise<unknown> =>
    Promise.resolve(mockCloseLog(...args)),
  reopenDeliveryLogAfterMigration: (...args: unknown[]): Promise<unknown> =>
    Promise.resolve(mockReopenLog(...args)),
  resetDeliveryLogAfterError: (...args: unknown[]): Promise<unknown> =>
    Promise.resolve(mockResetLog(...args)),
  readDeliveryLogPreparation: (...args: unknown[]): unknown => mockReadPreparation(...args),
  markDeliveryLogPrepared: (...args: unknown[]): unknown => mockMarkPrepared(...args),
  markDeliveryLogProcessing: (...args: unknown[]): unknown => mockMarkProcessing(...args),
}));
vi.mock("../../../src/db/repos/aliases.js", () => ({
  findAliasById: (...args: unknown[]): unknown => mockFindAliasById(...args),
}));
vi.mock("../../../src/db/repos/attachments.js", () => ({
  listAttachmentsByDeliveryLogId: (...args: unknown[]): unknown => mockListAttachments(...args),
  createAttachment: (...args: unknown[]): unknown => mockCreateAttachment(...args),
}));
vi.mock("../../../src/db/repos/storageUsage.js", () => ({
  getUserStorageUsage: (): Promise<unknown> => Promise.resolve({}),
  decrementUserStorageUsage: (...args: unknown[]): unknown => mockDecrementStorage(...args),
}));
vi.mock("../../../src/db/repos/attachmentLinks.js", () => ({
  createAttachmentLink: (...args: unknown[]): unknown => mockCreateAttachmentLink(...args),
}));
vi.mock("../../../src/db/repos/deliveryViewLinks.js", () => ({
  createDeliveryViewLink: (...args: unknown[]): unknown => mockCreateDeliveryViewLink(...args),
}));
vi.mock("../../../src/db/repos/deliveryAttempts.js", () => ({
  countAttemptsByLog: (...args: unknown[]): unknown => mockCountAttempts(...args),
  countCountedFailedAttemptsByLog: (...args: unknown[]): unknown => mockCountCountedFailed(...args),
  insertDeliveryAttempt: (...args: unknown[]): unknown => mockInsertAttempt(...args),
}));
const mockMarkAliasFirstDelivered = vi.fn();
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  markAliasFirstDelivered: (...args: unknown[]): unknown => mockMarkAliasFirstDelivered(...args),
  isFirstMailWindowOpen: vi.fn().mockResolvedValue(false),
  closeFirstMailWindow: vi.fn().mockResolvedValue(undefined),
  findFirstMailOffer: vi.fn().mockResolvedValue(null),
}));
vi.mock("../../../src/storage/disk.js", () => ({
  readRawEmail: (...args: unknown[]): unknown => mockReadRawEmail(...args),
  listPendingRawEmails: (...args: unknown[]): unknown => mockListPendingRawEmails(...args),
  deletePendingRawEmailMeta: (...args: unknown[]): unknown =>
    mockDeletePendingRawEmailMeta(...args),
  deleteFile: (...args: unknown[]): unknown => mockDeleteFile(...args),
  discardPendingRawEmail: (...args: unknown[]): unknown => mockDiscardPendingRawEmail(...args),
  setPendingRawEmailCrashCount: (...args: unknown[]): unknown => mockSetCrashCount(...args),
  writeAttachment: (...args: unknown[]): unknown => mockWriteAttachment(...args),
  deleteDir: (...args: unknown[]): unknown => mockDeleteDir(...args),
  isMissingFileError: (err: unknown): boolean => actualIsMissingFileError(err),
}));
vi.mock("../../../src/telegram/sender.js", () => ({
  sendTelegramMessage: (...args: unknown[]): unknown => mockSendTelegramMessage(...args),
  sendTelegramPhotos: (...args: unknown[]): unknown => mockSendTelegramPhotos(...args),
}));
const mockRepairChatMigration = vi.fn();
vi.mock("../../../src/telegram/chatMigration.js", () => ({
  repairChatMigration: (...args: unknown[]): unknown => mockRepairChatMigration(...args),
}));
vi.mock("../../../src/email/inboundAdmission/queue.js", () => ({
  queueInboundEmail: (...args: unknown[]): unknown => mockQueueInboundEmail(...args),
}));
vi.mock("../../../src/email/pipeline.js", () => ({
  deliverQueuedEmail: (...args: unknown[]): unknown => mockDeliverQueuedEmail(...args),
}));
const mockRefundAcceptedEmail = vi.fn();
vi.mock("../../../src/billing/usageRefund.js", () => ({
  refundAcceptedEmail: (...args: unknown[]): unknown => mockRefundAcceptedEmail(...args),
}));
const mockNotifyApproachingMonthlyLimit = vi.fn();
vi.mock("../../../src/billing/quotaNotifier.js", () => ({
  notifyApproachingMonthlyLimit: (...args: unknown[]): unknown =>
    mockNotifyApproachingMonthlyLimit(...args),
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => mockLogger,
}));
vi.mock("../../../src/utils/inFlight.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/utils/inFlight.js")>()),
  pipelineTracker: {
    isActive: (...args: unknown[]): unknown => mockPipelineTrackerIsActive(...args),
    runFor: (...args: unknown[]): unknown => mockPipelineTrackerRunFor(...args),
  },
}));

// Use real parser/cleaner/renderer (they don't need DB)
const RAW_EMAIL = Buffer.from(
  "From: sender@example.com\r\nTo: alias@example.com\r\nSubject: Test\r\n\r\nHello world",
);

const PDF_CONTENT = Buffer.from("%PDF-1.4 retry release test");
const MAIL_WITH_PDF = Buffer.from(
  [
    "From: sender@example.com",
    "To: alias@example.com",
    "Subject: With report",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b"',
    "",
    "--b",
    "Content-Type: text/plain",
    "",
    "Hello world",
    "--b",
    'Content-Type: application/pdf; name="report.pdf"',
    'Content-Disposition: attachment; filename="report.pdf"',
    "Content-Transfer-Encoding: base64",
    "",
    PDF_CONTENT.toString("base64"),
    "--b--",
    "",
  ].join("\r\n"),
);

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const fakeAlias = {
  id: "alias-uuid",
  localPart: "alerts",
  fullAddress: "alerts@example.com",
  chatId: -100n,
  messageThreadId: null,
  status: "active",
  renderMode: "plaintext",
  privacyModeEnabled: false,
  bodyDedupEnabled: false,
  createdBy: 7n,
};

const fakeLog = {
  id: "log-uuid",
  emailAddressId: "alias-uuid",
  rawEmailPath: "/data/rawemails/2026-01-01/test.eml",
  receivedAt: new Date("2026-04-07T12:00:00.000Z"),
  rawEmailEncryptionMode: "none",
  rawEmailWrappedDek: null,
  rawEmailKekKeyId: null,
};

const { runRetryWorker, createRetryRunner } = await import("../../../src/email/retry.js");
const { createShutdown } = await import("../../../src/startup/shutdown.js");

const fakeDb = {
  // retryDelivery prepares attachments and persists the attempt + final
  // status inside transactions. Pass fakeDb itself as the tx handle so repo
  // calls keep the same first arg.
  transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn(fakeDb),
  // The preparation's advisory lock.
  execute: (): Promise<void> => Promise.resolve(),
} as unknown as Parameters<typeof runRetryWorker>[0];
const settings = {
  publicBaseUrl: "https://mail.example.com",
  attachmentDir: "/data/attachments",
  attachmentTtlHours: 24,
  rawEmailTtlHours: 24,
  telegramRichMessagesEnabled: true,
};
const fakeApi = { sendMessage: vi.fn() } as unknown as Parameters<typeof runRetryWorker>[1];

describe("runRetryWorker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    markBotHealthy();
    mockFindAliasById.mockResolvedValue(fakeAlias);
    mockClaimLog.mockResolvedValue(true);
    mockCountAttempts.mockResolvedValue(0);
    mockCountCountedFailed.mockResolvedValue(0);
    mockInsertAttempt.mockResolvedValue(undefined);
    mockSettleLog.mockResolvedValue(undefined);
    mockCloseLog.mockResolvedValue(true);
    mockRefundAcceptedEmail.mockResolvedValue(undefined);
    mockReadRawEmail.mockResolvedValue(RAW_EMAIL);
    mockSendTelegramMessage.mockResolvedValue({ ok: true, telegramMessageId: 42 });
    mockSendTelegramPhotos.mockResolvedValue({ ok: true, failedPhotos: [] });
    mockListAttachments.mockResolvedValue([]);
    mockCreateAttachmentLink.mockResolvedValue(undefined);
    mockCreateDeliveryViewLink.mockResolvedValue(undefined);
    mockFindDeliveryLogByRawEmailPath.mockResolvedValue(null);
    mockListPendingRawEmails.mockResolvedValue([]);
    mockDeletePendingRawEmailMeta.mockResolvedValue(undefined);
    mockDeleteFile.mockResolvedValue(undefined);
    mockDiscardPendingRawEmail.mockResolvedValue(undefined);
    mockSetCrashCount.mockResolvedValue(true);
    // Default: the first attempt already prepared the attachments.
    mockReadPreparation.mockResolvedValue({ prepared: true });
    mockClearReservation.mockResolvedValue(null);
    mockMarkPrepared.mockResolvedValue(undefined);
    mockMarkProcessing.mockResolvedValue(true);
    mockDeleteDir.mockResolvedValue(undefined);
    mockDecrementStorage.mockResolvedValue(undefined);
    mockQueueInboundEmail.mockResolvedValue({
      queued: true,
      job: { deliveryLog: { id: "recovered-log" } },
    });
    mockDeliverQueuedEmail.mockResolvedValue({ ok: true });
    mockPipelineTrackerIsActive.mockReturnValue(false);
    mockPipelineTrackerRunFor.mockImplementation(async (_key: string, fn: () => Promise<unknown>) =>
      fn(),
    );
    process.env["HMAC_SECRET"] = "hmac-secret-test-32chars-abcdef";
  });

  it("does nothing when there are no failed logs", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    await runRetryWorker(fakeDb, fakeApi, { settings });
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("does nothing when api is null", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    await runRetryWorker(fakeDb, null, { settings });
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("successfully retries a failed log and marks it delivered", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockClaimLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockReadRawEmail).toHaveBeenCalledWith(
      fakeLog.rawEmailPath,
      expect.objectContaining({ rawEmailEncryptionMode: "none" }),
    );
    expect(mockSendTelegramMessage).toHaveBeenCalledOnce();
    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ status: "succeeded", attemptNo: 1 }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "delivered");
    expect(mockMarkAliasFirstDelivered).toHaveBeenCalledWith(fakeDb, fakeLog.emailAddressId);
  });

  it("runs a claimed retry through the tracker under its log id", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    // Not running the work shows the retry is started only through the tracker.
    mockPipelineTrackerRunFor.mockResolvedValue(undefined);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockPipelineTrackerRunFor).toHaveBeenCalledWith(fakeLog.id, expect.any(Function));
    expect(mockReadRawEmail).not.toHaveBeenCalled();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  describe("delivery metrics", () => {
    beforeEach(() => {
      resetMetricsForTests();
    });

    const lostAt = async (stage: string): Promise<number> => {
      const text = await metricsRegistry.getSingleMetricAsString(
        "email_to_telegram_deliveries_lost_total",
      );
      return Number(new RegExp(`\\{stage="${stage}"[^}]*\\} ([\\d.]+)`).exec(text)?.[1]);
    };

    const metricSum = async (
      name: string,
      labels: Record<string, string> = {},
    ): Promise<number> => {
      const metric = await metricsRegistry.getSingleMetric(name)?.get();
      return (metric?.values ?? [])
        .filter((v) => Object.entries(labels).every(([k, value]) => v.labels[k] === value))
        .reduce((sum, v) => sum + v.value, 0);
    };
    const retryResult = (result: string): Promise<number> =>
      metricSum("email_to_telegram_retry_attempts_total", { result });
    const sendFailures = (): Promise<number> =>
      metricSum("email_to_telegram_telegram_send_failures_total");

    it("counts a retry that runs out of budget as lost (stage retry)", async () => {
      mockFindFailedLogs.mockResolvedValue([fakeLog]);
      mockCountAttempts.mockResolvedValue(2);
      mockCountCountedFailed.mockResolvedValue(2);
      mockSendTelegramMessage.mockResolvedValue({ ok: false, error: "Telegram error" });

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "permanently_failed");
      expect(await lostAt("retry")).toBe(1);
      expect(await retryResult("permanently_failed")).toBe(1);
      expect(await sendFailures()).toBe(1);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryLogId: fakeLog.id }),
        "retry worker: permanently failed",
      );
    });

    // The retry worker's hooks on the shared attempt module: its counters and
    // events per outcome.
    it("counts and logs a delivered retry", async () => {
      mockFindFailedLogs.mockResolvedValue([fakeLog]);

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(await retryResult("succeeded")).toBe(1);
      expect(await sendFailures()).toBe(0);
      expect(mockLogger.info).toHaveBeenCalledWith(
        { deliveryLogId: fakeLog.id, attemptNo: 1 },
        "retry worker: delivered",
      );
    });

    it("counts and logs a retry that will run again", async () => {
      mockFindFailedLogs.mockResolvedValue([fakeLog]);
      mockSendTelegramMessage.mockResolvedValue({ ok: false, error: "Telegram error" });

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(await retryResult("failed")).toBe(1);
      expect(await retryResult("permanently_failed")).toBe(0);
      expect(await sendFailures()).toBe(1);
      expect(mockLogger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ deliveryLogId: fakeLog.id, attemptNo: 1 }),
        "retry worker: will retry again",
      );
    });

    it("counts a log closed before sending (raw email gone) as lost and refunds it", async () => {
      const log = { ...fakeLog, rawEmailPath: null, userId: 7n };
      mockFindFailedLogs.mockResolvedValue([log]);

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(await lostAt("retry")).toBe(1);
      expect(mockRefundAcceptedEmail).toHaveBeenCalledTimes(1);
      expect(mockRefundAcceptedEmail).toHaveBeenCalledWith(fakeDb, {
        deliveryLogId: log.id,
        userId: 7n,
        receivedAt: log.receivedAt,
      });
    });

    it("leaves the loss and the refund to cleanup when cleanup closed the log first", async () => {
      // Cleanup deleted the expired raw file and closed the log while this
      // retry held its claim; the retry then cannot read the file.
      mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
      mockReadRawEmail.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
      mockCloseLog.mockResolvedValue(false);

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
      expect(await lostAt("retry")).toBe(0);
      expect(await retryResult("permanently_failed")).toBe(0);
      expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    });

    it("does not count a loss when the permanently_failed write fails", async () => {
      mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, rawEmailPath: null }]);
      mockCloseLog.mockRejectedValue(new Error("db down"));

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(await lostAt("retry")).toBe(0);
    });
  });

  it("delivers the WHOLE email to the new chat when a move lands before the retry", async () => {
    // move-during-retry: the alias moved after the failed attempt; the retry
    // reads the route once at attempt start, so text, attachment fallback and
    // the attempt record all target the new chat.
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    // The attempt-start read sees the move; the locked liveness recheck before
    // the attachments are prepared must not re-route the attempt.
    mockFindAliasById.mockResolvedValueOnce({
      ...fakeAlias,
      chatId: -777n,
      messageThreadId: null,
    });
    mockListAttachments.mockResolvedValue([
      {
        id: "att-1",
        storagePath: "/data/att-1.bin",
        originalFilename: "photo.png",
        contentType: "image/png",
        sizeBytes: 10,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
    ]);
    mockSendTelegramPhotos.mockImplementation((_api: unknown, opts: { photos: unknown[] }) =>
      Promise.resolve({ ok: false, failedPhotos: opts.photos }),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    // One route read for the whole attempt, plus the preparation's liveness recheck.
    expect(mockFindAliasById).toHaveBeenCalledTimes(2);
    for (const call of mockSendTelegramMessage.mock.calls) {
      expect((call[1] as { chatId: bigint }).chatId).toBe(-777n);
    }
    expect(mockSendTelegramPhotos).toHaveBeenCalledWith(
      fakeApi,
      expect.objectContaining({ chatId: -777n }),
      expect.any(WaitBudget),
    );
    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ targetChatId: -777n }),
    );
  });

  it("retries to the route from the single fresh attempt-start read", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    // The alias moved to chat -200n / thread 9n since the original delivery.
    mockFindAliasById.mockResolvedValueOnce({ ...fakeAlias, chatId: -200n, messageThreadId: 9n });
    await runRetryWorker(fakeDb, fakeApi, { settings });

    // The route read, then the preparation's liveness recheck (which returns
    // the old chat here and must not re-route the attempt).
    expect(mockFindAliasById).toHaveBeenCalledTimes(2);
    expect(mockSendTelegramMessage).toHaveBeenCalledWith(
      fakeApi,
      expect.objectContaining({ chatId: -200n, threadId: 9n }),
      expect.any(WaitBudget),
    );
    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ targetChatId: -200n, targetThreadId: 9n }),
    );
  });

  it("keeps a migrate-failed retry retryable, repairs, and burns no budget", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockCountAttempts.mockResolvedValue(2);
    mockCountCountedFailed.mockResolvedValue(2); // one counted failure below the cap
    mockRepairChatMigration.mockResolvedValue({ aliasCount: 1 });
    mockSendTelegramMessage.mockResolvedValue({
      ok: false,
      error: "Bad Request: group chat was upgraded to a supergroup chat",
      failure: {
        code: 400,
        description: "Bad Request: group chat was upgraded to a supergroup chat",
        transient: false,
        migrateToChatId: -1002222333444n,
      },
    });
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ status: "failed", errorClass: "migrated" }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "failed");
    expect(mockSettleLog).not.toHaveBeenCalledWith(fakeDb, fakeLog.id, "permanently_failed");
    expect(mockCloseLog).not.toHaveBeenCalled();
    // The next worker cycle re-reads the alias and lands on the new chat id.
    expect(mockRepairChatMigration).toHaveBeenCalledWith(fakeDb, fakeApi, -100n, -1002222333444n);
  });

  it("marks permanently_failed when max retries reached", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockCountAttempts.mockResolvedValue(3);
    mockCountCountedFailed.mockResolvedValue(3); // counted failures already at MAX_RETRIES
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("marks permanently_failed when alias is deleted", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, status: "deleted" });
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("marks permanently_failed when raw email file is missing", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockReadRawEmail.mockRejectedValue(Object.assign(new Error("ENOENT"), { code: "ENOENT" }));
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("resets the log to failed on a transient raw read error, without closing or refunding", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockReadRawEmail.mockRejectedValue(
      Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" }),
    );
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockResetLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("does not read a code-less error (a failed decrypt) as a missing file", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockReadRawEmail.mockRejectedValue(new Error("ENOENT-looking message, no code"));
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    expect(mockResetLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("closes the log as permanently_failed only when the raw file is gone (ENOENT)", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockReadRawEmail.mockRejectedValue(
      Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }),
    );
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
    expect(mockResetLog).not.toHaveBeenCalled();
  });

  it.each([
    ["an active", "active"],
    ["a paused", "paused"],
  ])(
    "closes and refunds a log of %s alias whose raw email cannot be parsed",
    async (_n, status) => {
      mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
      mockFindAliasById.mockResolvedValue({ ...fakeAlias, status });
      mockReadRawEmail.mockResolvedValue(
        Buffer.concat([RAW_EMAIL, Buffer.from("\r\n".repeat(500_001))]),
      );

      await runRetryWorker(fakeDb, fakeApi, { settings });

      expect(mockCloseLog).toHaveBeenCalledExactlyOnceWith(fakeDb, fakeLog.id);
      expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
      expect(mockResetLog).not.toHaveBeenCalled();
      expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    },
  );

  it("stores the parsed attachments when the first attempt never prepared them", async () => {
    // Deferred over the in-flight cap: the log is still unprepared.
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockReadRawEmail.mockResolvedValue(
      Buffer.from(
        [
          "From: sender@example.com",
          "To: alias@example.com",
          "Subject: With photo",
          "MIME-Version: 1.0",
          'Content-Type: multipart/mixed; boundary="b"',
          "",
          "--b",
          "Content-Type: text/plain",
          "",
          "Hello world",
          "--b",
          'Content-Type: image/png; name="photo.png"',
          'Content-Disposition: attachment; filename="photo.png"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from("png-bytes").toString("base64"),
          "--b--",
          "",
        ].join("\r\n"),
      ),
    );
    mockWriteAttachment.mockResolvedValue({
      encryptionMode: "none",
      wrappedDek: null,
      kekKeyId: null,
      encryptedAt: null,
    });
    mockCreateAttachment.mockImplementation((_db: unknown, row: Record<string, unknown>) =>
      Promise.resolve({ ...row, createdAt: new Date() }),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    // The retry keeps its claim: it stamps the log, never marks it processing.
    expect(mockMarkPrepared).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockMarkProcessing).not.toHaveBeenCalled();
    expect(mockListAttachments).not.toHaveBeenCalled();
    expect(mockCreateAttachment).toHaveBeenCalledOnce();
    const [storagePath] = mockWriteAttachment.mock.calls[0] as [string];
    expect(storagePath.startsWith(`/data/attachments/${fakeLog.id}/`)).toBe(true);
    expect(mockSendTelegramPhotos).toHaveBeenCalledWith(
      fakeApi,
      expect.objectContaining({
        photos: [expect.objectContaining({ filename: "photo.png", storagePath })],
      }),
      expect.any(WaitBudget),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "delivered");
  });

  it("reuses the stored attachments of a prepared log without storing again", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockListAttachments).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockMarkPrepared).not.toHaveBeenCalled();
    expect(mockWriteAttachment).not.toHaveBeenCalled();
    expect(mockCreateAttachment).not.toHaveBeenCalled();
  });

  it("gives up when the alias is gone by the locked preparation recheck", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockFindAliasById
      .mockResolvedValueOnce(fakeAlias)
      .mockResolvedValueOnce({ ...fakeAlias, status: "deleted" });
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockListAttachments).not.toHaveBeenCalled();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("keeps a retry retryable when its download link cannot be minted", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockListAttachments.mockResolvedValue([
      {
        id: "att-pdf",
        storagePath: "/data/att-pdf.bin",
        originalFilename: "report.pdf",
        contentType: "application/pdf",
        sizeBytes: 2048,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
    ]);
    mockCreateAttachmentLink.mockRejectedValue(new Error("link insert failed"));

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockInsertAttempt).not.toHaveBeenCalled();
    expect(mockCloseLog).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    expect(mockResetLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("gives back reserved attachment storage and removes leftover dir atomically when the alias is gone before an unprepared retry", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, status: "paused" });
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockClearReservation.mockResolvedValue({ userId: 7n, bytes: 26n });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledOnce();
    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockCloseLog.mock.invocationCallOrder[0]).toBeLessThan(
      mockClearReservation.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockDeleteDir).toHaveBeenCalledWith(`/data/attachments/${fakeLog.id}`);
    expect(mockDecrementStorage).toHaveBeenCalledWith(fakeDb, 7n, {
      attachmentBytes: 26n,
    });
    expect(mockWriteAttachment).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("gives back nothing for a prepared log whose alias is gone: its rows own the bytes", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, status: "paused" });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockDecrementStorage).not.toHaveBeenCalled();
    expect(mockDeleteDir).not.toHaveBeenCalled();
    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("gives reserved storage back even when the raw email is missing (ENOENT)", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockClearReservation.mockResolvedValue({ userId: 7n, bytes: 26n });
    mockReadRawEmail.mockRejectedValue(
      Object.assign(new Error("ENOENT: no such file"), { code: "ENOENT" }),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockDecrementStorage).toHaveBeenCalledWith(fakeDb, 7n, { attachmentBytes: 26n });
    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockResetLog).not.toHaveBeenCalled();
  });

  it("keeps the log retryable instead of leaking bytes when a release fails transiently", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, status: "paused" });
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockClearReservation.mockResolvedValue({ userId: 7n, bytes: 26n });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);
    mockDecrementStorage.mockRejectedValueOnce(new Error("db connection lost"));

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    expect(mockResetLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("gives back reserved storage and removes leftover dir when the locked recheck aborts an unprepared retry", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockFindAliasById
      .mockResolvedValueOnce(fakeAlias)
      .mockResolvedValueOnce({ ...fakeAlias, status: "deleted" });
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockClearReservation.mockResolvedValue({ userId: 7n, bytes: 26n });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledOnce();
    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockCloseLog.mock.invocationCallOrder[0]).toBeLessThan(
      mockClearReservation.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockDeleteDir).toHaveBeenCalledWith(`/data/attachments/${fakeLog.id}`);
    expect(mockDecrementStorage).toHaveBeenCalledWith(fakeDb, 7n, {
      attachmentBytes: 26n,
    });
    expect(mockWriteAttachment).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
  });

  it("removes files a rolled-back preparation left before storing again", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);
    mockWriteAttachment.mockResolvedValue({
      encryptionMode: "none",
      wrappedDek: null,
      kekKeyId: null,
      encryptedAt: null,
    });
    mockCreateAttachment.mockImplementation((_db: unknown, row: Record<string, unknown>) =>
      Promise.resolve({ ...row, createdAt: new Date() }),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockDeleteDir).toHaveBeenCalledWith(`/data/attachments/${fakeLog.id}`);
    expect(mockDeleteDir.mock.invocationCallOrder[0]).toBeLessThan(
      mockWriteAttachment.mock.invocationCallOrder[0] ?? 0,
    );
    expect(mockCreateAttachment).toHaveBeenCalledOnce();
  });

  it("marks permanently_failed when rawEmailPath is null", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, rawEmailPath: null }]);
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockCloseLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("records failed attempt and resets status to failed when send fails but retries remain", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockCountAttempts.mockResolvedValue(0); // first attempt
    mockSendTelegramMessage.mockResolvedValue({ ok: false, error: "Telegram error" });
    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ status: "failed" }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "failed");
    expect(mockSettleLog).not.toHaveBeenCalledWith(fakeDb, fakeLog.id, "permanently_failed");
    expect(mockCloseLog).not.toHaveBeenCalled();
    expect(mockSettleLog).not.toHaveBeenCalledWith(fakeDb, fakeLog.id, "delivered");
  });

  it("skips the whole cycle while the bot is unhealthy", async () => {
    markBotUnhealthy();
    mockFindFailedLogs.mockResolvedValue([fakeLog]);

    await runRetryWorker(fakeDb, fakeApi, { settings, rawEmailDir: "/data/rawemails" });

    expect(mockListPendingRawEmails).not.toHaveBeenCalled();
    expect(mockFindFailedLogs).not.toHaveBeenCalled();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("does not consume retry budget for transient network failures", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockCountAttempts.mockResolvedValue(10); // many prior transient attempts
    mockCountCountedFailed.mockResolvedValue(0);
    mockSendTelegramMessage.mockResolvedValue({ ok: false, error: "fetch failed" });

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ attemptNo: 11, status: "failed", errorClass: "network" }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "failed");
    expect(mockSettleLog).not.toHaveBeenCalledWith(fakeDb, fakeLog.id, "permanently_failed");
    expect(mockCloseLog).not.toHaveBeenCalled();
  });

  it("fails permanently right away when the bot is blocked by the chat", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockSendTelegramMessage.mockResolvedValue({
      ok: false,
      error: "Call to 'sendMessage' failed! (403: Forbidden: bot was blocked by the user)",
    });

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockInsertAttempt).toHaveBeenCalledWith(
      fakeDb,
      expect.objectContaining({ status: "failed", errorClass: "forbidden" }),
    );
    expect(mockSettleLog).toHaveBeenCalledWith(fakeDb, fakeLog.id, "permanently_failed");
  });

  it("skips logs that another worker already claimed", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockClaimLog.mockResolvedValue(false);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockReadRawEmail).not.toHaveBeenCalled();
  });

  it("skips logs that are already active in the local pipeline tracker", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockPipelineTrackerIsActive.mockReturnValue(true);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockClaimLog).not.toHaveBeenCalled();
    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
  });

  it("resets the status to failed when retry crashes unexpectedly", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    // Crash before the send, in a path not covered by the post-send persist
    // retry, so the worker's catch-all safety net is what resets the status.
    mockListAttachments.mockRejectedValueOnce(new Error("db exploded"));

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockResetLog).toHaveBeenCalledWith(fakeDb, fakeLog.id);
  });

  it("passes the rich ineligibility reason to the send, and none for a rich body", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, renderMode: "html" });
    const raw = (body: string): Buffer =>
      Buffer.from(
        `From: sender@example.com\r\nTo: alias@example.com\r\nSubject: Big\r\nContent-Type: text/html\r\n\r\n${body}`,
      );
    const config = {
      attachmentTtlHours: 24,
      rawEmailTtlHours: 24,
      publicBaseUrl: "https://mail.example.com",
    };

    mockReadRawEmail.mockResolvedValue(raw("<p>x</p>".repeat(501)));
    await runRetryWorker(fakeDb, fakeApi, { settings: { ...settings, ...config } });
    mockReadRawEmail.mockResolvedValue(raw("<p>x</p>"));
    await runRetryWorker(fakeDb, fakeApi, { settings: { ...settings, ...config } });

    const [[, over], [, fits]] = mockSendTelegramMessage.mock.calls as [
      [unknown, { richHtml?: string; richIneligibleReason?: string }],
      [unknown, { richHtml?: string; richIneligibleReason?: string }],
    ];
    expect(over.richHtml).toBeUndefined();
    expect(over.richIneligibleReason).toBe("block_limit");
    expect(fits.richHtml).toBeDefined();
    expect(fits.richIneligibleReason).toBeUndefined();
  });

  it.each([
    ["closes privacy mail whose view link has expired", true, 25, 0],
    ["closes privacy mail whose view link is about to expire", true, 24 - 4 / 60, 0],
    ["sends privacy mail while its view link still opens", true, 24 - 6 / 60, 1],
    ["sends other mail whatever its age", false, 25, 1],
  ])("%s", async (_, privacyModeEnabled, ageHours, sends) => {
    const receivedAt = new Date(Date.now() - ageHours * 3_600_000);
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n, receivedAt }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, privacyModeEnabled });

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockSendTelegramMessage).toHaveBeenCalledTimes(sends);
    expect(mockCloseLog).toHaveBeenCalledTimes(1 - sends);
    expect(mockRefundAcceptedEmail).toHaveBeenCalledTimes(1 - sends);
    expect(mockCreateDeliveryViewLink).toHaveBeenCalledTimes(privacyModeEnabled ? sends : 0);
  });

  it("closes privacy mail whose view link ran out while the retry prepared it", async () => {
    const receivedAt = new Date(Date.now() - 23 * 3_600_000);
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n, receivedAt }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, privacyModeEnabled: true });
    const clock = vi.spyOn(Date, "now");
    mockCreateDeliveryViewLink.mockImplementationOnce(() => {
      clock.mockReturnValue(receivedAt.getTime() + 24 * 3_600_000 - 1000);
      return Promise.resolve();
    });

    try {
      await runRetryWorker(fakeDb, fakeApi, { settings });
    } finally {
      clock.mockRestore();
    }

    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockCloseLog).toHaveBeenCalledOnce();
    expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
  });

  it("gives reserved attachment storage back when the view link expired before preparation", async () => {
    mockFindFailedLogs.mockResolvedValue([{ ...fakeLog, userId: 7n }]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, privacyModeEnabled: true });
    mockReadPreparation.mockResolvedValue({ prepared: false });
    mockClearReservation.mockResolvedValue({ userId: 7n, bytes: 26n });
    mockReadRawEmail.mockResolvedValue(MAIL_WITH_PDF);

    await runRetryWorker(fakeDb, fakeApi, { settings });

    expect(mockSendTelegramMessage).not.toHaveBeenCalled();
    expect(mockDecrementStorage).toHaveBeenCalledWith(fakeDb, 7n, {
      attachmentBytes: 26n,
    });
    expect(mockRefundAcceptedEmail).toHaveBeenCalledOnce();
  });

  it("hides body and photos in privacy mode, creating a view link with rawEmailTtlHours and no attachment links", async () => {
    const recentLog = { ...fakeLog, receivedAt: new Date(Date.now() - 3_600_000) };
    mockFindFailedLogs.mockResolvedValue([recentLog]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, privacyModeEnabled: true });
    mockListAttachments.mockResolvedValue([
      {
        id: "att-pdf",
        storagePath: "/data/att-pdf.bin",
        originalFilename: "report.pdf",
        contentType: "application/pdf",
        sizeBytes: 2048,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
      {
        id: "att-img",
        storagePath: "/data/att-img.bin",
        originalFilename: "photo.png",
        contentType: "image/png",
        sizeBytes: 100,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
    ]);

    await runRetryWorker(fakeDb, fakeApi, {
      settings: { ...settings, attachmentTtlHours: 12, rawEmailTtlHours: 72 },
    });

    expect(mockCreateAttachmentLink).not.toHaveBeenCalled();
    expect(mockSendTelegramPhotos).not.toHaveBeenCalled();
    expect(mockCreateDeliveryViewLink).toHaveBeenCalledOnce();
    const [, viewLogId, , expiresAt] = mockCreateDeliveryViewLink.mock.calls[0] as [
      unknown,
      string,
      string,
      Date,
    ];
    expect(viewLogId).toBe(fakeLog.id);
    expect(expiresAt).toEqual(new Date(recentLog.receivedAt.getTime() + 72 * 3_600_000));

    const [, opts] = mockSendTelegramMessage.mock.calls[0] as [unknown, { text: string }];
    expect(opts.text).toContain("https://mail.example.com/view/");
    expect(opts.text).not.toContain("Hello world");
  });

  it("rebuilds links for non-photo attachments, sends inline photos separately, and falls back to /dl/ links on photo failure", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockListAttachments.mockResolvedValue([
      {
        id: "att-pdf",
        storagePath: "/data/att-pdf.bin",
        originalFilename: "report.pdf",
        contentType: "application/pdf",
        sizeBytes: 2048,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
      {
        id: "att-img",
        storagePath: "/data/att-img.bin",
        originalFilename: "photo.png",
        contentType: "image/png",
        sizeBytes: 100,
        encryptionMode: null,
        wrappedDek: null,
        kekKeyId: null,
      },
    ]);
    // sendTelegramPhotos hands back the caller's own items that failed.
    mockSendTelegramPhotos.mockImplementationOnce((_api: unknown, opts: { photos: unknown[] }) =>
      Promise.resolve({ ok: false, failedPhotos: opts.photos }),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    // 1st message includes only the non-photo PDF download link (inline PNG is filtered out).
    const [, firstMsg] = mockSendTelegramMessage.mock.calls[0] as [unknown, { text: string }];
    expect(firstMsg.text).toContain("report.pdf");
    expect(firstMsg.text).toContain("https://mail.example.com/dl/");
    expect(firstMsg.text).not.toContain("photo.png");

    // Inline photo upload receives only the image attachment.
    expect(mockSendTelegramPhotos).toHaveBeenCalledWith(
      fakeApi,
      expect.objectContaining({
        photos: [expect.objectContaining({ id: "att-img", filename: "photo.png" })],
      }),
      expect.any(WaitBudget),
    );

    // Failed inline photo triggers a fallback /dl/ link message.
    expect(mockCreateAttachmentLink).toHaveBeenCalledTimes(2);
    expect(mockCreateAttachmentLink.mock.calls[0]?.[1]).toBe("att-pdf");
    expect(mockCreateAttachmentLink.mock.calls[1]?.[1]).toBe("att-img");
    expect(mockSendTelegramMessage).toHaveBeenCalledTimes(2);
    const [, fallbackMsg] = mockSendTelegramMessage.mock.calls[1] as [unknown, { text: string }];
    expect(fallbackMsg.text).toContain("photo.png");
    expect(fallbackMsg.text).toContain("https://mail.example.com/dl/");
  });

  it("uses HTML parse mode for html-rendered retries", async () => {
    mockFindFailedLogs.mockResolvedValue([fakeLog]);
    mockFindAliasById.mockResolvedValue({ ...fakeAlias, renderMode: "html" });
    mockReadRawEmail.mockResolvedValue(
      Buffer.from(
        "From: sender@example.com\r\nTo: alias@example.com\r\nSubject: Html\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<h1>Heading</h1><p><b>Bold</b></p>",
      ),
    );

    await runRetryWorker(fakeDb, fakeApi, { settings });

    const [, opts] = mockSendTelegramMessage.mock.calls[0] as [
      unknown,
      { parseMode?: string; text: string; richHtml?: string; richMessagesEnabled?: boolean },
    ];
    expect(opts.parseMode).toBe("HTML");
    expect(opts.text).toContain("<b>Heading</b>");
    expect(opts.text).toContain("<b>Bold</b>");
    expect(opts.richHtml).toContain("<h1>Heading</h1>");
    expect(opts.richMessagesEnabled).toBe(true);
  });

  it("recovers pending raw emails by queueing and delivering them", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "sender@example.com",
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        correlationId: "req-1",
        createdAt: minutesAgo(10),
      },
    ]);

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    const [, queuedInput] = mockQueueInboundEmail.mock.calls[0] as [
      unknown,
      {
        rawEmail: Buffer;
        rawEmailPath: string;
        localPart: string;
        recipientDomain: string;
        envelopeFrom: string;
        rawEmailEncryption: { encryptionMode: string };
      },
    ];
    expect(queuedInput.rawEmail).toEqual(RAW_EMAIL);
    expect(queuedInput.rawEmailPath).toBe(fakeLog.rawEmailPath);
    expect(queuedInput.localPart).toBe("alerts");
    expect(queuedInput.recipientDomain).toBe("mail.example.com");
    expect(queuedInput.envelopeFrom).toBe("sender@example.com");
    expect(queuedInput.rawEmailEncryption).toMatchObject({ encryptionMode: "none" });
    expect(mockDeletePendingRawEmailMeta).toHaveBeenCalledWith(fakeLog.rawEmailPath);
    expect(mockDeliverQueuedEmail).toHaveBeenCalledOnce();
  });

  it("hands a recovered mail to the tracker under its log id and warns with the queue's usage", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "sender@example.com",
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        correlationId: "req-1",
        createdAt: minutesAgo(10),
      },
    ]);
    mockQueueInboundEmail.mockResolvedValue({
      queued: true,
      job: { deliveryLog: { id: "recovered-log", userId: 7n } },
      usage: { month: "2026-04", deliveredCount: 42 },
    });
    // Not running the work shows the delivery is started only through the tracker.
    mockPipelineTrackerRunFor.mockResolvedValue(undefined);

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockPipelineTrackerRunFor).toHaveBeenCalledWith("recovered-log", expect.any(Function));
    expect(mockDeliverQueuedEmail).not.toHaveBeenCalled();
    // The post-increment count from the queue, not a re-read.
    expect(mockNotifyApproachingMonthlyLimit).toHaveBeenCalledWith(
      fakeDb,
      fakeApi,
      7n,
      "2026-04",
      42,
    );
  });

  it("leaves pending raw emails younger than two minutes to their live request", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
        createdAt: new Date(Date.now() - 30_000).toISOString(),
      },
    ]);

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockFindDeliveryLogByRawEmailPath).not.toHaveBeenCalled();
    expect(mockQueueInboundEmail).not.toHaveBeenCalled();
    expect(mockDeletePendingRawEmailMeta).not.toHaveBeenCalled();
  });

  it("recovers a pending raw email whose timestamp cannot be read", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
        createdAt: "not a date",
      },
    ]);

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockQueueInboundEmail).toHaveBeenCalledOnce();
  });

  it("drops pending raw metadata once the raw email already has a delivery log", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        envelopeFrom: "sender@example.com",
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        createdAt: minutesAgo(10),
      },
    ]);
    mockFindDeliveryLogByRawEmailPath.mockResolvedValue({ id: "existing-log" });

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockDeletePendingRawEmailMeta).toHaveBeenCalledWith(fakeLog.rawEmailPath);
    expect(mockQueueInboundEmail).not.toHaveBeenCalled();
  });

  it("drops pending raw metadata for terminal recovery rejections", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        envelopeFrom: "blocked@example.com",
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        createdAt: minutesAgo(10),
      },
    ]);
    mockQueueInboundEmail.mockResolvedValue({
      queued: false,
      result: { ok: false, reason: "sender_not_allowed" },
    });

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockDiscardPendingRawEmail).toHaveBeenCalledWith(fakeLog.rawEmailPath);
    expect(mockDeletePendingRawEmailMeta).not.toHaveBeenCalled();
    expect(mockDeliverQueuedEmail).not.toHaveBeenCalled();
  });

  it("only retries the discard of a discard-only pending raw email, never re-admitting it", async () => {
    mockFindFailedLogs.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([
      {
        rawEmailPath: fakeLog.rawEmailPath,
        localPart: "alerts",
        envelopeFrom: "blocked@example.com",
        // Young on purpose: a discard-only record needs no age gate.
        createdAt: new Date().toISOString(),
        discardOnly: true,
      },
    ]);
    mockDiscardPendingRawEmail.mockRejectedValue(
      Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" }),
    );

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
    });

    expect(mockDiscardPendingRawEmail).toHaveBeenCalledWith(fakeLog.rawEmailPath);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ rawEmailPath: fakeLog.rawEmailPath }),
      "retry worker: failed to delete rejected raw email",
    );
    expect(mockFindDeliveryLogByRawEmailPath).not.toHaveBeenCalled();
    expect(mockReadRawEmail).not.toHaveBeenCalled();
    expect(mockQueueInboundEmail).not.toHaveBeenCalled();
    expect(mockDeliverQueuedEmail).not.toHaveBeenCalled();
  });

  // sender_auth_temperror is the one reason live ingress deletes but recovery keeps
  // (owner decision b), so it pins which policy column recovery reads.
  it.each(["rate_limited", "sender_auth_temperror"])(
    "keeps a pending raw email refused with %s for a later recovery attempt",
    async (reason) => {
      mockFindFailedLogs.mockResolvedValue([]);
      mockListPendingRawEmails.mockResolvedValue([
        {
          rawEmailPath: fakeLog.rawEmailPath,
          localPart: "alerts",
          envelopeFrom: "sender@example.com",
          rawEmailEncryptionMode: "none",
          rawEmailWrappedDek: null,
          rawEmailKekKeyId: null,
          createdAt: minutesAgo(10),
        },
      ]);
      mockQueueInboundEmail.mockResolvedValue({
        queued: false,
        result: { ok: false, reason },
      });

      await runRetryWorker(fakeDb, fakeApi, {
        settings,
        rawEmailDir: "/data/rawemails",
      });

      expect(mockDeletePendingRawEmailMeta).not.toHaveBeenCalled();
      expect(mockDiscardPendingRawEmail).not.toHaveBeenCalled();
      expect(mockDeliverQueuedEmail).not.toHaveBeenCalled();
    },
  );

  describe("protection against a crash loop and stale mail", () => {
    const pendingMeta = (overrides: Record<string, unknown> = {}) => ({
      rawEmailPath: fakeLog.rawEmailPath,
      localPart: "alerts",
      recipientDomain: "mail.example.com",
      envelopeFrom: "sender@example.com",
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
      correlationId: "req-1",
      createdAt: minutesAgo(10),
      ...overrides,
    });

    async function recover(meta: Record<string, unknown>): Promise<void> {
      mockFindFailedLogs.mockResolvedValue([]);
      mockListPendingRawEmails.mockResolvedValue([meta]);
      await runRetryWorker(fakeDb, fakeApi, { settings, rawEmailDir: "/data/rawemails" });
    }

    async function lost(stage: string): Promise<number> {
      const metric = await metricsRegistry
        .getSingleMetric("email_to_telegram_deliveries_lost_total")
        ?.get();
      return metric?.values.find((v) => v.labels["stage"] === stage)?.value ?? NaN;
    }

    beforeEach(() => {
      resetMetricsForTests();
    });

    it("stores the raised count before the mail is parsed", async () => {
      await recover(pendingMeta({ crashCount: 1 }));

      expect(mockSetCrashCount.mock.calls).toEqual([[fakeLog.rawEmailPath, 2]]);
      expect(mockSetCrashCount.mock.invocationCallOrder[0]).toBeLessThan(
        mockQueueInboundEmail.mock.invocationCallOrder[0],
      );
      // Queued: the count leaves with the metadata.
      expect(mockDeletePendingRawEmailMeta).toHaveBeenCalledWith(fakeLog.rawEmailPath);
    });

    it("still tries a mail that crashed twice", async () => {
      await recover(pendingMeta({ crashCount: 2 }));
      expect(mockQueueInboundEmail).toHaveBeenCalledOnce();
      expect(await lost("recovery_crash")).toBe(0);
    });

    it("discards a mail that crashed three times, unread, and counts it as lost", async () => {
      await recover(pendingMeta({ crashCount: 3 }));

      expect(mockReadRawEmail).not.toHaveBeenCalled();
      expect(mockQueueInboundEmail).not.toHaveBeenCalled();
      expect(mockDiscardPendingRawEmail).toHaveBeenCalledExactlyOnceWith(fakeLog.rawEmailPath);
      expect(await lost("recovery_crash")).toBe(1);
      expect(await lost("recovery_expired")).toBe(0);
      expect(mockLogger.error).toHaveBeenCalledWith(
        expect.objectContaining({ rawEmailPath: fakeLog.rawEmailPath, stage: "recovery_crash" }),
        "retry worker: giving up on pending raw email",
      );
    });

    it("gives up on a mail whose processing kills the process three runs in a row", async () => {
      // The sidecar as it survives each restart; a run that never returns
      // stands for the crash.
      let crashCount = 0;
      mockSetCrashCount.mockImplementation((_path: string, count: number) => {
        crashCount = count;
        return Promise.resolve(true);
      });
      mockQueueInboundEmail.mockImplementation(() => new Promise(() => {}));

      for (let run = 1; run <= 3; run++) {
        void recover(pendingMeta({ crashCount }));
        await vi.waitFor(() => expect(mockQueueInboundEmail).toHaveBeenCalledTimes(run));
        expect(crashCount).toBe(run);
      }
      await recover(pendingMeta({ crashCount }));

      expect(mockQueueInboundEmail).toHaveBeenCalledTimes(3);
      expect(mockDiscardPendingRawEmail).toHaveBeenCalledOnce();
      expect(await lost("recovery_crash")).toBe(1);
    });

    it("resets the count when the mail is kept for later", async () => {
      mockQueueInboundEmail.mockResolvedValue({
        queued: false,
        result: { ok: false, reason: "rate_limited" },
      });
      await recover(pendingMeta({ crashCount: 2 }));
      expect(mockSetCrashCount.mock.calls.map((call) => call[1] as number)).toEqual([3, 0]);
    });

    it("resets the count when queueing throws: that is not a crash", async () => {
      mockQueueInboundEmail.mockRejectedValue(new Error("db down"));
      await recover(pendingMeta());
      expect(mockSetCrashCount.mock.calls.map((call) => call[1] as number)).toEqual([1, 0]);
      expect(mockDiscardPendingRawEmail).not.toHaveBeenCalled();
    });

    it("leaves a mail alone whose metadata went away since the scan", async () => {
      mockSetCrashCount.mockResolvedValue(false);
      await recover(pendingMeta());
      expect(mockQueueInboundEmail).not.toHaveBeenCalled();
      expect(mockDeletePendingRawEmailMeta).not.toHaveBeenCalled();
    });

    it("discards a mail older than rawEmailTtlHours and counts it as lost", async () => {
      await recover(pendingMeta({ createdAt: minutesAgo(24 * 60 + 1) }));

      expect(mockReadRawEmail).not.toHaveBeenCalled();
      expect(mockQueueInboundEmail).not.toHaveBeenCalled();
      expect(mockDiscardPendingRawEmail).toHaveBeenCalledExactlyOnceWith(fakeLog.rawEmailPath);
      expect(await lost("recovery_expired")).toBe(1);
      expect(await lost("recovery_crash")).toBe(0);
    });

    it("still recovers a mail just inside rawEmailTtlHours", async () => {
      await recover(pendingMeta({ createdAt: minutesAgo(24 * 60 - 1) }));
      expect(mockQueueInboundEmail).toHaveBeenCalledOnce();
      expect(await lost("recovery_expired")).toBe(0);
    });

    it.each([
      ["unreadable", "not a date"],
      ["empty", ""],
      ["missing", undefined],
    ])("does not treat a mail with an %s timestamp as expired", async (_name, createdAt) => {
      await recover(pendingMeta({ createdAt }));
      expect(mockQueueInboundEmail).toHaveBeenCalledOnce();
      expect(mockDiscardPendingRawEmail).not.toHaveBeenCalled();
      expect(await lost("recovery_expired")).toBe(0);
    });

    it.each([
      ["crashed too often", { crashCount: 3 }],
      ["expired", { createdAt: minutesAgo(48 * 60) }],
    ])("keeps the file of a %s mail that a delivery log owns", async (_name, overrides) => {
      mockFindDeliveryLogByRawEmailPath.mockResolvedValue({ id: "existing-log" });
      await recover(pendingMeta(overrides));
      expect(mockDeletePendingRawEmailMeta).toHaveBeenCalledWith(fakeLog.rawEmailPath);
      expect(mockDiscardPendingRawEmail).not.toHaveBeenCalled();
      expect(await lost("recovery_crash")).toBe(0);
      expect(await lost("recovery_expired")).toBe(0);
    });

    it("goes on with the next mail when a given-up file cannot be deleted", async () => {
      mockFindFailedLogs.mockResolvedValue([]);
      mockListPendingRawEmails.mockResolvedValue([
        pendingMeta({ rawEmailPath: "/raw/a.eml", crashCount: 3 }),
        pendingMeta({ rawEmailPath: "/raw/b.eml" }),
      ]);
      mockDiscardPendingRawEmail.mockRejectedValue(new Error("EBUSY"));

      await runRetryWorker(fakeDb, fakeApi, { settings, rawEmailDir: "/data/rawemails" });

      expect(mockQueueInboundEmail).toHaveBeenCalledExactlyOnceWith(
        fakeDb,
        expect.objectContaining({ rawEmailPath: "/raw/b.eml" }),
      );
    });

    it("discards a mail the parser refuses", async () => {
      mockQueueInboundEmail.mockResolvedValue({
        queued: false,
        result: { ok: false, reason: "message_unparseable" },
      });
      await recover(pendingMeta());
      expect(mockDiscardPendingRawEmail).toHaveBeenCalledExactlyOnceWith(fakeLog.rawEmailPath);
      expect(mockSetCrashCount).toHaveBeenCalledOnce();
    });
  });
});

describe("retry runs at shutdown", () => {
  const dueLogs = [1, 2, 3].map((n) => ({ ...fakeLog, id: `log-${n}` }));

  function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => {
      resolve = r;
    });
    return { promise, resolve };
  }

  const pending = (path: string) => ({
    rawEmailPath: path,
    localPart: "alerts",
    recipientDomain: "mail.example.com",
    envelopeFrom: "sender@example.com",
    rawEmailEncryptionMode: "none",
    rawEmailWrappedDek: null,
    rawEmailKekKeyId: null,
    correlationId: "req-1",
    createdAt: minutesAgo(10),
  });

  /** The shutdown wired as src/index.ts wires it, around a retry runner. */
  function processWith(runner: ReturnType<typeof createRetryRunner>, events: string[]) {
    return createShutdown(
      {
        begin: () => runner.stop(),
        stopNotices: () => Promise.resolve(),
        closeHttp: () => Promise.resolve(),
        stopBot: () => Promise.resolve(),
        pollingRun: () => Promise.resolve(),
        retryRun: () => runner.activeRun(),
        // Between two retry deliveries the pipeline tracker reads zero.
        pipelines: { inFlight: 0, drain: () => Promise.resolve() },
        destroySessionStore: () => {},
        closeDb: () => {
          events.push("db_closed");
          return Promise.resolve();
        },
      },
      { logger: mockLogger, exit: (code) => events.push(`exit:${code}`) },
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    markBotHealthy();
    mockFindAliasById.mockResolvedValue(fakeAlias);
    mockCountAttempts.mockResolvedValue(0);
    mockCountCountedFailed.mockResolvedValue(0);
    mockSettleLog.mockResolvedValue(undefined);
    mockCloseLog.mockResolvedValue(true);
    mockRefundAcceptedEmail.mockResolvedValue(undefined);
    mockReadRawEmail.mockResolvedValue(RAW_EMAIL);
    mockListAttachments.mockResolvedValue([]);
    mockListPendingRawEmails.mockResolvedValue([]);
    mockSetCrashCount.mockResolvedValue(true);
    mockPipelineTrackerIsActive.mockReturnValue(false);
    mockPipelineTrackerRunFor.mockImplementation(async (_key: string, fn: () => Promise<unknown>) =>
      fn(),
    );
    mockFindFailedLogs.mockResolvedValue(dueLogs);
    process.env["HMAC_SECRET"] = "hmac-secret-test-32chars-abcdef";
  });

  it("claims nothing after shutdown begins, and closes the DB after the run", async () => {
    const events: string[] = [];
    const runner = createRetryRunner((shouldStop) =>
      runRetryWorker(fakeDb, fakeApi, { settings, shouldStop }),
    );
    const shutdown = processWith(runner, events);
    let shutdownDone: Promise<void> | undefined;
    mockClaimLog.mockImplementation((_db: unknown, id: string) => {
      events.push(`claim:${id}`);
      shutdownDone ??= shutdown("SIGTERM");
      return Promise.resolve(true);
    });
    mockSendTelegramMessage.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      events.push("sent");
      return { ok: true, telegramMessageId: 42 };
    });

    runner.tick();
    await vi.waitFor(() => expect(shutdownDone).toBeDefined());
    await shutdownDone;

    expect(events).toEqual(["claim:log-1", "sent", "db_closed", "exit:0"]);
    expect(mockClaimLog).toHaveBeenCalledOnce();
  });

  it("stops pending raw email recovery before the next file", async () => {
    let stop = false;
    mockListPendingRawEmails.mockResolvedValue([pending("/raw/a.eml"), pending("/raw/b.eml")]);
    mockQueueInboundEmail.mockImplementation(() => {
      stop = true;
      return Promise.resolve({ queued: true, job: { deliveryLog: { id: "recovered-log" } } });
    });
    mockDeliverQueuedEmail.mockResolvedValue({ ok: true });

    await runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
      shouldStop: () => stop,
    });

    expect(mockQueueInboundEmail).toHaveBeenCalledOnce();
    expect(mockDeliverQueuedEmail).toHaveBeenCalledOnce();
    expect(mockClaimLog).not.toHaveBeenCalled();
  });

  it.each([
    ["the delivery-log lookup", () => mockFindDeliveryLogByRawEmailPath],
    ["the raw email read", () => mockReadRawEmail],
  ])("queues nothing when shutdown begins during %s", async (_step, stalledMock) => {
    let stop = false;
    const gate = deferred();
    mockListPendingRawEmails.mockResolvedValue([pending("/raw/a.eml")]);
    mockFindDeliveryLogByRawEmailPath.mockResolvedValue(null);
    stalledMock().mockImplementation(async () => {
      await gate.promise;
      return stalledMock() === mockReadRawEmail ? RAW_EMAIL : null;
    });
    mockQueueInboundEmail.mockResolvedValue({
      queued: true,
      job: { deliveryLog: { id: "recovered-log" } },
    });

    const run = runRetryWorker(fakeDb, fakeApi, {
      settings,
      rawEmailDir: "/data/rawemails",
      shouldStop: () => stop,
    });
    await vi.waitFor(() => expect(stalledMock()).toHaveBeenCalledOnce());
    stop = true;
    gate.resolve();
    await run;

    expect(mockQueueInboundEmail).not.toHaveBeenCalled();
    expect(mockDeliverQueuedEmail).not.toHaveBeenCalled();
    expect(mockDeletePendingRawEmailMeta).not.toHaveBeenCalled();
    expect(mockClaimLog).not.toHaveBeenCalled();
  });

  it("skips a tick while a run is active, runs on the next one, and awaits the run at shutdown", async () => {
    const events: string[] = [];
    const run = vi.fn((shouldStop: () => boolean) =>
      runRetryWorker(fakeDb, fakeApi, { settings, shouldStop }),
    );
    const runner = createRetryRunner(run);
    mockFindFailedLogs.mockResolvedValue([dueLogs[0]]);
    mockClaimLog.mockResolvedValue(true);
    let sendGate = deferred();
    mockSendTelegramMessage.mockImplementation(async () => {
      await sendGate.promise;
      events.push("sent");
      return { ok: true, telegramMessageId: 42 };
    });

    runner.tick();
    await vi.waitFor(() => expect(mockSendTelegramMessage).toHaveBeenCalledOnce());
    runner.tick();
    expect(run).toHaveBeenCalledOnce();
    expect(mockLogger.info).toHaveBeenCalledWith("retry.run.overlap_skipped");

    sendGate.resolve();
    await runner.activeRun();
    expect(runner.isActive()).toBe(false);

    sendGate = deferred();
    runner.tick();
    expect(run).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(mockSendTelegramMessage).toHaveBeenCalledTimes(2));

    const shutdownDone = processWith(runner, events)("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(events).toEqual(["sent"]);
    sendGate.resolve();
    await shutdownDone;

    expect(events).toEqual(["sent", "sent", "db_closed", "exit:0"]);
    runner.tick();
    expect(run).toHaveBeenCalledTimes(2);
  });
});
