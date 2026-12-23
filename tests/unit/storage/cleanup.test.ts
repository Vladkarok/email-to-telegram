/**
 * Fault-injection and error-isolation tests for `runCleanup` (paths that
 * require injecting file-delete, DB, or pass-level errors), plus the pure
 * `broadRetentionCandidateCutoff` helper.
 *
 * Happy-path SQL, real disk deletion, plan retention, raw-expiry close/refund,
 * marker reconciliation, and sweeps run against Postgres in
 * `tests/db/cleanup.pg.test.ts`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { attachments } from "../../../src/db/schema.js";

const mockLogger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
vi.mock("../../../src/utils/logger.js", () => ({ getLogger: () => mockLogger }));

const mockDeleteFile = vi.fn();
const mockDecrementStorage = vi.fn();
const mockRefundAcceptedEmail = vi.fn();
const mockDeleteExpiredDeliveryViewLinks = vi.fn().mockResolvedValue(0);
const mockDeleteExpiredAttachmentLinks = vi.fn().mockResolvedValue(0);
const mockDeleteExpiredAliasTombstones = vi.fn().mockResolvedValue(0);
const mockDeleteOldQuotaNotifications = vi.fn().mockResolvedValue(0);
const mockReconcileFirstDeliveredMarkers = vi.fn().mockResolvedValue(0);
const mockClearExpiredActivationTokens = vi.fn().mockResolvedValue(0);
const mockClearExpiredFirstMailSenders = vi.fn().mockResolvedValue(0);
const mockDeleteOldSenderRejectionNotices = vi.fn().mockResolvedValue(0);

vi.mock("fs/promises", () => ({
  readdir: vi.fn().mockResolvedValue([]),
  stat: vi.fn().mockResolvedValue({ mtime: new Date(0) }),
}));
vi.mock("../../../src/storage/disk.js", () => ({
  deleteFile: (...args: unknown[]): unknown => mockDeleteFile(...args),
  deleteDir: vi.fn().mockResolvedValue(undefined),
}));
// Runs against Postgres in tests/db/latePhotos.pg.test.ts.
vi.mock("../../../src/db/repos/deliveryLogs.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/db/repos/deliveryLogs.js")>()),
  findLogsWithDuePhotos: vi.fn().mockResolvedValue([]),
}));
// Runs against Postgres in tests/db/attachmentReservation.pg.test.ts.
vi.mock("../../../src/storage/attachmentReservation.js", () => ({
  releaseUnpreparedAttachments: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/billing/usageRefund.js", () => ({
  refundAcceptedEmail: (...args: unknown[]): unknown => mockRefundAcceptedEmail(...args),
}));
vi.mock("../../../src/db/repos/storageUsage.js", () => ({
  decrementUserStorageUsage: (...args: unknown[]): unknown => mockDecrementStorage(...args),
}));
vi.mock("../../../src/db/repos/deliveryViewLinks.js", () => ({
  deleteExpiredDeliveryViewLinks: (...args: unknown[]): unknown =>
    mockDeleteExpiredDeliveryViewLinks(...args),
}));
vi.mock("../../../src/db/repos/attachmentLinks.js", () => ({
  deleteExpiredAttachmentLinks: (...args: unknown[]): unknown =>
    mockDeleteExpiredAttachmentLinks(...args),
}));
vi.mock("../../../src/db/repos/aliases.js", () => ({
  deleteExpiredAliasTombstones: (...args: unknown[]): unknown =>
    mockDeleteExpiredAliasTombstones(...args),
}));
vi.mock("../../../src/db/repos/quotaNotifications.js", () => ({
  deleteOldQuotaNotifications: (...args: unknown[]): unknown =>
    mockDeleteOldQuotaNotifications(...args),
}));
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  reconcileFirstDeliveredMarkers: (...args: unknown[]): unknown =>
    mockReconcileFirstDeliveredMarkers(...args),
  clearExpiredActivationTokens: (...args: unknown[]): unknown =>
    mockClearExpiredActivationTokens(...args),
  clearExpiredFirstMailSenders: (...args: unknown[]): unknown =>
    mockClearExpiredFirstMailSenders(...args),
  deleteOldSenderRejectionNotices: (...args: unknown[]): unknown =>
    mockDeleteOldSenderRejectionNotices(...args),
}));

const { runCleanup, broadRetentionCandidateCutoff } =
  await import("../../../src/storage/cleanup.js");
const { applyPlanLimitOverrides } = await import("../../../src/billing/plans.js");
const { metricsRegistry, resetMetricsForTests } =
  await import("../../../src/observability/metrics.js");

const OLD_DATE = new Date("2025-01-01T00:00:00.000Z");

function makeDb(
  expiredAttachments: Record<string, unknown>[] = [],
  expiredRawLogs: Record<string, unknown>[] = [],
  deliveryLogCandidates: Record<string, unknown>[] = [],
) {
  const attRows = expiredAttachments.map((r) => ({ createdAt: OLD_DATE, ...r }));
  const rawRows = expiredRawLogs.map((r) => ({ receivedAt: OLD_DATE, ...r }));
  const logRows = deliveryLogCandidates.map((r) => ({
    createdAt: OLD_DATE,
    rawEmailPath: null,
    ...r,
  }));
  const attachmentDeleteWhere = vi.fn().mockResolvedValue({ rowCount: 1 });
  const deliveryLogDeleteWhere = vi.fn().mockResolvedValue({ rowCount: 0 });
  const updateWhere = vi.fn().mockResolvedValue({ rowCount: 1 });

  let selectCall = 0;
  const select = vi.fn().mockImplementation(() => {
    const idx = (selectCall++ % 3) + 1;
    if (idx === 1) {
      return {
        from: () => ({
          innerJoin: () => ({ leftJoin: () => ({ where: () => Promise.resolve(attRows) }) }),
        }),
      };
    }
    return {
      from: () => ({
        leftJoin: () => ({ where: () => Promise.resolve(idx === 2 ? rawRows : logRows) }),
      }),
    };
  });

  const txHandle = {
    delete: vi.fn((table: unknown) => ({
      where: table === attachments ? attachmentDeleteWhere : deliveryLogDeleteWhere,
    })),
    update: vi.fn(() => ({ set: () => ({ where: updateWhere }) })),
  };

  return {
    select,
    transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(txHandle),
    delete: txHandle.delete,
    update: txHandle.update,
    _mocks: { attachmentDeleteWhere, deliveryLogDeleteWhere, updateWhere },
  } as unknown as Parameters<typeof runCleanup>[0] & {
    _mocks: {
      attachmentDeleteWhere: ReturnType<typeof vi.fn>;
      deliveryLogDeleteWhere: ReturnType<typeof vi.fn>;
      updateWhere: ReturnType<typeof vi.fn>;
    };
  };
}

const config = {
  attachmentDir: "/data/attachments",
  rawEmailDir: "/data/rawemails",
  attachmentTtlHours: 336,
  rawEmailTtlHours: 336,
  deliveryLogRetentionDays: 30,
};

describe("runCleanup fault injection and error isolation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMetricsForTests();
    mockDeleteFile.mockResolvedValue(undefined);
    mockDecrementStorage.mockResolvedValue(undefined);
    mockRefundAcceptedEmail.mockResolvedValue(undefined);
    mockDeleteExpiredDeliveryViewLinks.mockResolvedValue(0);
    mockDeleteExpiredAttachmentLinks.mockResolvedValue(0);
    mockDeleteExpiredAliasTombstones.mockResolvedValue(0);
    mockDeleteOldQuotaNotifications.mockResolvedValue(0);
    mockReconcileFirstDeliveredMarkers.mockResolvedValue(0);
    mockClearExpiredActivationTokens.mockResolvedValue(0);
    mockClearExpiredFirstMailSenders.mockResolvedValue(0);
    mockDeleteOldSenderRejectionNotices.mockResolvedValue(0);
  });

  it("keeps attachment row and storage unchanged when file deletion fails", async () => {
    const db = makeDb([
      { id: "att-1", storagePath: "/data/attachments/log/f.bin", sizeBytes: 10, userId: 1n },
    ]);
    mockDeleteFile.mockRejectedValueOnce(new Error("busy"));

    await runCleanup(db, config);

    expect(db._mocks.attachmentDeleteWhere).not.toHaveBeenCalled();
    expect(mockDecrementStorage).not.toHaveBeenCalled();
  });

  it("keeps raw-email row and storage unchanged when file deletion fails", async () => {
    const db = makeDb(
      [],
      [{ id: "log-1", rawEmailPath: "/data/raw/1.eml", rawSizeBytes: 42, userId: 1n }],
    );
    mockDeleteFile.mockRejectedValueOnce(new Error("busy"));

    await runCleanup(db, config);

    expect(db._mocks.updateWhere).not.toHaveBeenCalled();
    expect(mockDecrementStorage).not.toHaveBeenCalled();
  });

  it("does not count loss or refund when raw-expiry transaction rolls back", async () => {
    const db = makeDb(
      [],
      [{ id: "log-1", rawEmailPath: "/data/raw/1.eml", rawSizeBytes: 42, userId: 1n }],
    );
    // closeDeliveryLogOnRawExpiry returns true (rowCount: 1), then storage decrement throws.
    db._mocks.updateWhere.mockResolvedValueOnce({ rowCount: 1 });
    mockDecrementStorage.mockRejectedValueOnce(new Error("tx rolled back"));

    await runCleanup(db, config);

    expect(db._mocks.updateWhere).toHaveBeenCalledTimes(1);
    const metric = await metricsRegistry
      .getSingleMetric("email_to_telegram_deliveries_lost_total")
      ?.get();
    const lost = (metric?.values ?? []).reduce((s, v) => s + v.value, 0);
    expect(lost).toBe(0);
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
  });

  it("leaves storage, loss metric, and refund untouched when a retry claimed the log after selection", async () => {
    const db = makeDb(
      [],
      [{ id: "log-1", rawEmailPath: "/data/raw/1.eml", rawSizeBytes: 42, userId: 1n }],
    );
    // Both guarded updates (closeDeliveryLogOnRawExpiry and clearRawColumnsOfFinalLog) match 0 rows.
    db._mocks.updateWhere.mockResolvedValueOnce({ rowCount: 0 }).mockResolvedValueOnce({
      rowCount: 0,
    });

    await runCleanup(db, config);

    expect(mockDeleteFile).toHaveBeenCalledWith("/data/raw/1.eml");
    expect(db._mocks.updateWhere).toHaveBeenCalledTimes(2);
    expect(mockDecrementStorage).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();
    const metric = await metricsRegistry
      .getSingleMetric("email_to_telegram_deliveries_lost_total")
      ?.get();
    const lost = (metric?.values ?? []).reduce((s, v) => s + v.value, 0);
    expect(lost).toBe(0);
  });

  it("retries attachment row deletion and decrements storage only once after a DB delete failure", async () => {
    const db = makeDb([
      { id: "att-1", storagePath: "/data/attachments/log/f.bin", sizeBytes: 10, userId: 1n },
    ]);
    db._mocks.attachmentDeleteWhere
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce({ rowCount: 1 });

    await runCleanup(db, config);
    expect(mockDecrementStorage).not.toHaveBeenCalled();

    await runCleanup(db, config);
    expect(mockDecrementStorage).toHaveBeenCalledTimes(1);
    expect(mockDecrementStorage).toHaveBeenCalledWith(expect.anything(), 1n, {
      attachmentBytes: 10n,
    });
  });

  it("retries raw-email clear and decrements storage only once after a DB update failure", async () => {
    const db = makeDb(
      [],
      [{ id: "log-1", rawEmailPath: "/data/raw/1.eml", rawSizeBytes: 42, userId: 1n }],
    );
    db._mocks.updateWhere
      .mockRejectedValueOnce(new Error("db down"))
      .mockResolvedValueOnce({ rowCount: 1 });

    await runCleanup(db, config);
    expect(mockDecrementStorage).not.toHaveBeenCalled();
    expect(mockRefundAcceptedEmail).not.toHaveBeenCalled();

    await runCleanup(db, config);
    expect(mockDecrementStorage).toHaveBeenCalledTimes(1);
    expect(mockDecrementStorage).toHaveBeenCalledWith(expect.anything(), 1n, {
      rawEmailBytes: 42n,
    });
    expect(mockRefundAcceptedEmail).toHaveBeenCalledTimes(1);
  });

  it("retries attachment and raw storage decrements on a later run after transactional failure", async () => {
    const db = makeDb(
      [{ id: "att-1", storagePath: "/data/attachments/log/f.bin", sizeBytes: 10, userId: 1n }],
      [{ id: "log-1", rawEmailPath: "/data/raw/1.eml", rawSizeBytes: 42, userId: 1n }],
    );
    mockDecrementStorage
      .mockRejectedValueOnce(new Error("transient att"))
      .mockRejectedValueOnce(new Error("transient raw"))
      .mockResolvedValue(undefined);

    await runCleanup(db, config);
    await runCleanup(db, config);

    expect(mockDecrementStorage).toHaveBeenCalledTimes(4);
    expect(db._mocks.attachmentDeleteWhere).toHaveBeenCalledTimes(2);
  });

  it("skips delivery log purge when marker reconciliation fails, then purges once it recovers", async () => {
    const db = makeDb([], [], [{ id: "log-old" }]);
    db._mocks.deliveryLogDeleteWhere.mockResolvedValue({ rowCount: 1 });
    mockReconcileFirstDeliveredMarkers.mockRejectedValueOnce(new Error("db down"));

    await expect(runCleanup(db, config)).resolves.toBeUndefined();

    expect(db._mocks.deliveryLogDeleteWhere).not.toHaveBeenCalled();
    expect(mockDeleteExpiredAliasTombstones).toHaveBeenCalledTimes(1);
    expect(mockClearExpiredActivationTokens).toHaveBeenCalledTimes(1);
    expect(mockClearExpiredFirstMailSenders).toHaveBeenCalledTimes(1);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      "cleanup: delivery log purge skipped until first-delivered markers reconcile",
    );

    const nextRun = makeDb([], [], [{ id: "log-old" }]);
    nextRun._mocks.deliveryLogDeleteWhere.mockResolvedValue({ rowCount: 1 });
    await runCleanup(nextRun, config);
    expect(nextRun._mocks.deliveryLogDeleteWhere).toHaveBeenCalledTimes(1);
  });

  it("isolates failures in link, tombstone, token, and rejection-notice cleanup passes", async () => {
    mockDeleteExpiredDeliveryViewLinks.mockRejectedValueOnce(new Error("links down"));
    mockDeleteExpiredAliasTombstones.mockRejectedValueOnce(new Error("tombstones down"));
    mockClearExpiredActivationTokens.mockRejectedValueOnce(new Error("tokens down"));
    mockDeleteOldSenderRejectionNotices.mockRejectedValueOnce(new Error("notices down"));

    await expect(runCleanup(makeDb(), config)).resolves.toBeUndefined();

    const errors = mockLogger.error.mock.calls.map((c: unknown[]) => c[1]);
    expect(errors).toEqual(
      expect.arrayContaining([
        "cleanup: expired link cleanup failed",
        "cleanup: alias tombstone purge failed",
        "cleanup: bounce-notice token cleanup failed",
        "cleanup: rejected-sender notice purge failed",
      ]),
    );
  });
});

describe("broadRetentionCandidateCutoff", () => {
  const now = Date.UTC(2026, 9, 6);
  const day = 24 * 3600 * 1000;

  afterEach(() => {
    applyPlanLimitOverrides({});
  });

  it("follows the shortest plan retention, including operator overrides", () => {
    expect(broadRetentionCandidateCutoff(now, 30 * 24).getTime()).toBe(now - 7 * day);

    applyPlanLimitOverrides({ free: { retentionDays: 3 } });
    expect(broadRetentionCandidateCutoff(now, 30 * 24).getTime()).toBe(now - 3 * day);
  });
});
