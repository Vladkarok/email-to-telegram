/**
 * The delivery-log status lifecycle against a real Postgres (TEST_DATABASE_URL,
 * see tests/helpers/pgTestDb.ts): each named transition in
 * src/db/repos/deliveryLogs.ts, the retry claim, and cleanup's raw-expiry
 * close. The guards live in WHERE clauses, so only real SQL shows which rows
 * a statement touches.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { count } from "drizzle-orm";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import {
  DELIVERY_RAW_PATH as RAW_PATH,
  readDeliveryLog,
  seedDeliveryLog,
  seedOwnerAndAlias,
} from "../helpers/deliveryFixtures.js";
import {
  NON_FINAL_DELIVERY_STATUSES,
  RAW_EXPIRY_CLOSABLE_STATUSES,
  claimDeliveryLogForRetry,
  clearRawColumnsOfFinalLog,
  closeDeliveryLogOnRawExpiry,
  closeDeliveryLogPermanentlyFailed,
  countRecentlyLostDeliveries,
  createDeliveryLog,
  findLogsNeedingRetry,
  markDeliveryLogProcessing,
  reopenDeliveryLogAfterMigration,
  resetDeliveryLogAfterError,
  setPendingPhotos,
  settleDeliveryLogAfterSend,
  type ClearedRawEmailColumns,
  type DeliveryLogStatus,
  type FinalDeliveryStatus,
} from "../../src/db/repos/deliveryLogs.js";

const OWNER = 7101n;
const FINAL_STATUSES: FinalDeliveryStatus[] = ["delivered", "permanently_failed"];
const CLEARED_RAW: ClearedRawEmailColumns = {
  rawEmailPath: null,
  rawEmailEncryptionMode: "none",
  rawEmailWrappedDek: null,
  rawEmailKekKeyId: null,
  rawEmailEncryptedAt: null,
};

describe.skipIf(!hasTestDatabase)("delivery-log lifecycle on real Postgres", () => {
  let t: PgTestDatabase;
  let alias: schema.EmailAddress;

  beforeAll(async () => {
    t = await createPgTestDatabase();
    await t.migrate();
  });

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(async () => {
    alias = await seedOwnerAndAlias(t.db, { owner: OWNER });
  });

  async function seedLog(finalStatus: DeliveryLogStatus): Promise<string> {
    return (await seedDeliveryLog(t.db, alias, { finalStatus })).id;
  }

  function readLog(id: string): Promise<schema.DeliveryLog> {
    return readDeliveryLog(t.db, id);
  }

  it("inserts a new log as received", async () => {
    const log = await createDeliveryLog(t.db, {
      emailAddressId: alias.id,
      userId: OWNER,
      finalStatus: "received",
    });
    expect((await readLog(log!.id)).finalStatus).toBe("received");
  });

  it.each([
    ["Message-ID", { messageIdHeader: "<dup@example.com>" }],
    ["body hash", { bodySha256: "a".repeat(64), bodyDedupApplied: true }],
  ])("returns null when the %s is already logged for the alias", async (_name, key) => {
    const row = {
      emailAddressId: alias.id,
      userId: OWNER,
      finalStatus: "received",
      ...key,
    } as const;
    expect(await createDeliveryLog(t.db, row)).not.toBeNull();
    expect(await createDeliveryLog(t.db, row)).toBeNull();

    // As the queue does it: the duplicate ends the transaction it aborted.
    const inTransaction = t.db.transaction(
      async (tx) => (await createDeliveryLog(tx, row)) === null,
    );
    expect(await inTransaction).toBe(true);
    const [rows] = await t.db.select({ n: count() }).from(schema.deliveryLogs);
    expect(rows.n).toBe(1);
  });

  it("rethrows a violation that is not a duplicate", async () => {
    await expect(
      createDeliveryLog(t.db, {
        emailAddressId: "00000000-0000-4000-8000-000000000000",
        userId: OWNER,
        finalStatus: "received",
      }),
    ).rejects.toThrow();
  });

  describe("countRecentlyLostDeliveries", () => {
    const HOUR_MS = 60 * 60 * 1000;
    const ago = (hours: number): Date => new Date(Date.now() - hours * HOUR_MS);

    async function seedLoss(
      receivedHoursAgo: number,
      attempts: Array<{
        hoursAgo: number;
        errorClass: string | null;
        errorText?: string | null;
      }> = [],
      finalStatus: DeliveryLogStatus = "permanently_failed",
    ): Promise<void> {
      const log = await seedDeliveryLog(t.db, alias, {
        finalStatus,
        receivedAt: ago(receivedHoursAgo),
      });
      for (const [i, { hoursAgo, errorClass, errorText }] of attempts.entries()) {
        await t.db.insert(schema.deliveryAttempts).values({
          deliveryLogId: log.id,
          attemptNo: i + 1,
          targetChatId: OWNER,
          status: "failed",
          errorClass,
          errorText,
          createdAt: ago(hoursAgo),
        });
      }
    }

    it("counts only permanently failed logs that arrived or were attempted since", async () => {
      for (const status of [...NON_FINAL_DELIVERY_STATUSES, "delivered"] as const) {
        await seedLoss(0.5, [{ hoursAgo: 0.5, errorClass: "server" }], status);
      }
      await seedLoss(5);
      await seedLoss(5, [{ hoursAgo: 4, errorClass: "bad_request" }]);
      expect(await countRecentlyLostDeliveries(t.db, ago(1))).toBe(0);

      await seedLoss(0.5);
      // Two recent attempts of one old log are one loss.
      await seedLoss(5, [
        { hoursAgo: 0.6, errorClass: "server" },
        { hoursAgo: 0.5, errorClass: null },
      ]);
      expect(await countRecentlyLostDeliveries(t.db, ago(1))).toBe(2);
    });

    it("leaves out logs that failed in an ignored way", async () => {
      const recent = (errorClass: string | null, errorText: string | null) =>
        seedLoss(0.5, [{ hoursAgo: 0.5, errorClass, errorText }]);
      await recent("forbidden", "Forbidden: bot was blocked by the user");
      await recent("bad_request", "Bad Request: TOPIC_CLOSED");
      await recent("bad_request", "Bad Request: can't parse entities");
      await recent(null, null);
      await seedLoss(0.5);
      expect(await countRecentlyLostDeliveries(t.db, ago(1))).toBe(5);
      const ignored = { errorClasses: ["forbidden"], errorTextPattern: "nothing|topic_closed" };
      expect(await countRecentlyLostDeliveries(t.db, ago(1), ignored)).toBe(3);
    });
  });

  it("marks a log processing and stamps processing_started_at", async () => {
    const id = await seedLog("received");
    expect(await markDeliveryLogProcessing(t.db, id)).toBe(true);
    const log = await readLog(id);
    expect(log.finalStatus).toBe("processing");
    expect(log.processingStartedAt).toBeInstanceOf(Date);
  });

  it.each(["retrying", "delivered", "failed"] as const)(
    "does not take a %s log back for a first attempt",
    async (status) => {
      const id = await seedLog(status);
      expect(await markDeliveryLogProcessing(t.db, id)).toBe(false);
      const log = await readLog(id);
      expect(log.finalStatus).toBe(status);
      expect(log.processingStartedAt).toBeNull();
    },
  );

  describe("claimDeliveryLogForRetry", () => {
    it.each(NON_FINAL_DELIVERY_STATUSES)("claims a %s log as retrying", async (status) => {
      const id = await seedLog(status);
      expect(await claimDeliveryLogForRetry(t.db, id)).toBe(true);
      expect((await readLog(id)).finalStatus).toBe("retrying");
    });

    it.each(FINAL_STATUSES)("leaves a %s log alone", async (status) => {
      const id = await seedLog(status);
      expect(await claimDeliveryLogForRetry(t.db, id)).toBe(false);
      expect((await readLog(id)).finalStatus).toBe(status);
    });

    it("returns false for an unknown log", async () => {
      expect(await claimDeliveryLogForRetry(t.db, "00000000-0000-0000-0000-000000000000")).toBe(
        false,
      );
    });
  });

  it("finds exactly the retryable logs: non-final, old enough, raw kept, processing only when stale", async () => {
    const receivedBefore = new Date("2026-11-20T12:00:00.000Z");
    const staleBefore = new Date("2026-11-20T11:00:00.000Z");
    const minute = 60_000;
    const old = new Date(receivedBefore.getTime() - minute);
    const recent = new Date(receivedBefore.getTime() + minute);
    const stale = new Date(staleBefore.getTime() - minute);
    const fresh = new Date(staleBefore.getTime() + minute);
    const seed = async (values: Partial<schema.NewDeliveryLog>): Promise<string> =>
      (await seedDeliveryLog(t.db, alias, { processingStartedAt: null, ...values })).id;

    const expected = [
      await seed({ finalStatus: "received", receivedAt: old }),
      await seed({ finalStatus: "failed", receivedAt: old }),
      await seed({ finalStatus: "retrying", receivedAt: old }),
      await seed({ finalStatus: "processing", receivedAt: old }),
      await seed({ finalStatus: "processing", receivedAt: old, processingStartedAt: stale }),
    ];
    await seed({ finalStatus: "received", receivedAt: recent });
    await seed({ finalStatus: "failed", receivedAt: recent });
    await seed({ finalStatus: "retrying", receivedAt: recent });
    await seed({ finalStatus: "processing", receivedAt: recent });
    await seed({ finalStatus: "processing", receivedAt: recent, processingStartedAt: stale });
    await seed({ finalStatus: "processing", receivedAt: old, processingStartedAt: fresh });
    await seed({ finalStatus: "delivered", receivedAt: old });
    await seed({ finalStatus: "permanently_failed", receivedAt: old });
    await seed({ finalStatus: "failed", receivedAt: old, ...CLEARED_RAW });
    // Exactly at the cutoffs: both comparisons are strict.
    await seed({ finalStatus: "failed", receivedAt: receivedBefore });
    await seed({ finalStatus: "processing", receivedAt: old, processingStartedAt: staleBefore });

    const found = await findLogsNeedingRetry(t.db, receivedBefore, staleBefore);

    expect(found.map((log) => log.id).sort()).toEqual([...expected].sort());
  });

  describe("settleDeliveryLogAfterSend", () => {
    it.each(["delivered", "failed", "permanently_failed"] as const)(
      "records a %s send outcome",
      async (outcome) => {
        const id = await seedLog("retrying");
        await settleDeliveryLogAfterSend(t.db, id, outcome);
        expect((await readLog(id)).finalStatus).toBe(outcome);
      },
    );

    it("writes by id without a status guard", async () => {
      const id = await seedLog("permanently_failed");
      await settleDeliveryLogAfterSend(t.db, id, "delivered");
      expect((await readLog(id)).finalStatus).toBe("delivered");
    });

    it("rolls back with the transaction it runs in", async () => {
      const id = await seedLog("processing");
      await expect(
        t.db.transaction(async (tx) => {
          await settleDeliveryLogAfterSend(tx, id, "delivered");
          throw new Error("attempt insert failed");
        }),
      ).rejects.toThrow("attempt insert failed");
      expect((await readLog(id)).finalStatus).toBe("processing");
    });
  });

  it("closes a log permanently failed before a send", async () => {
    const id = await seedLog("retrying");
    expect(await closeDeliveryLogPermanentlyFailed(t.db, id)).toBe(true);
    expect((await readLog(id)).finalStatus).toBe("permanently_failed");
  });

  it.each(["permanently_failed", "delivered"] as const)(
    "does not close a log another writer already made %s",
    async (status) => {
      const id = await seedLog(status);
      expect(await closeDeliveryLogPermanentlyFailed(t.db, id)).toBe(false);
      expect((await readLog(id)).finalStatus).toBe(status);
    },
  );

  it("reopens a delivered log after a migration, and the retry worker can claim it", async () => {
    const id = await seedLog("delivered");
    await reopenDeliveryLogAfterMigration(t.db, id);
    expect((await readLog(id)).finalStatus).toBe("failed");
    expect(await claimDeliveryLogForRetry(t.db, id)).toBe(true);
  });

  it("keeps a log without a raw email delivered after a migration, still owing its photos", async () => {
    const id = await seedLog("delivered");
    const owed = { ids: ["00000000-0000-4000-8000-000000000001"], dueAt: new Date() };
    await setPendingPhotos(t.db, id, owed);
    await clearRawColumnsOfFinalLog(t.db, id, CLEARED_RAW);
    await reopenDeliveryLogAfterMigration(t.db, id);
    expect(await readLog(id)).toMatchObject({
      finalStatus: "delivered",
      pendingPhotoIds: owed.ids,
      photosDueAt: owed.dueAt,
    });
  });

  it.each([
    ["retrying", "failed"],
    ["processing", "failed"],
    ["delivered", "delivered"],
    ["permanently_failed", "permanently_failed"],
  ] as const)("leaves a %s log %s after an unexpected error", async (status, after) => {
    const id = await seedLog(status);
    await resetDeliveryLogAfterError(t.db, id);
    expect((await readLog(id)).finalStatus).toBe(after);
  });

  describe("clearRawColumnsOfFinalLog", () => {
    it.each(FINAL_STATUSES)("clears a %s log once", async (status) => {
      const id = await seedLog(status);
      expect(await clearRawColumnsOfFinalLog(t.db, id, CLEARED_RAW)).toBe(true);
      expect(await readLog(id)).toMatchObject({ ...CLEARED_RAW, finalStatus: status });
      expect(await clearRawColumnsOfFinalLog(t.db, id, CLEARED_RAW)).toBe(false);
    });

    it.each(NON_FINAL_DELIVERY_STATUSES)("leaves a %s log to its close", async (status) => {
      const id = await seedLog(status);
      expect(await clearRawColumnsOfFinalLog(t.db, id, CLEARED_RAW)).toBe(false);
      expect((await readLog(id)).rawEmailPath).toBe(RAW_PATH);
    });
  });

  describe("closeDeliveryLogOnRawExpiry", () => {
    it("leaves a log whose raw columns another run cleared", async () => {
      const { id } = await seedDeliveryLog(t.db, alias, {
        finalStatus: "failed",
        rawEmailPath: null,
      });
      expect(await closeDeliveryLogOnRawExpiry(t.db, id, CLEARED_RAW)).toBe(false);
      expect((await readLog(id)).finalStatus).toBe("failed");
    });

    it.each(RAW_EXPIRY_CLOSABLE_STATUSES)(
      "closes a %s log and clears its raw columns",
      async (status) => {
        const id = await seedLog(status);
        const closed = await t.db.transaction((tx) =>
          closeDeliveryLogOnRawExpiry(tx, id, CLEARED_RAW),
        );
        expect(closed).toBe(true);
        const log = await readLog(id);
        expect(log.finalStatus).toBe("permanently_failed");
        expect(log.rawEmailPath).toBeNull();
        expect(log.rawEmailEncryptionMode).toBe("none");
        expect(log.rawEmailWrappedDek).toBeNull();
        expect(log.rawEmailKekKeyId).toBeNull();
        expect(log.rawEmailEncryptedAt).toBeNull();
      },
    );

    it.each([...FINAL_STATUSES, "retrying"] as const)("does not touch a %s log", async (status) => {
      const id = await seedLog(status);
      const closed = await t.db.transaction((tx) =>
        closeDeliveryLogOnRawExpiry(tx, id, CLEARED_RAW),
      );
      expect(closed).toBe(false);
      const log = await readLog(id);
      expect(log.finalStatus).toBe(status);
      expect(log.rawEmailPath).toBe(RAW_PATH);
      expect(log.rawEmailKekKeyId).toBe("kek-1");
    });

    it("only touches the log it is given", async () => {
      const id = await seedLog("failed");
      const other = await seedLog("failed");
      await t.db.transaction((tx) => closeDeliveryLogOnRawExpiry(tx, id, CLEARED_RAW));
      const untouched = await readLog(other);
      expect(untouched.finalStatus).toBe("failed");
      expect(untouched.rawEmailPath).toBe(RAW_PATH);
    });

    it("rolls back with the caller's transaction", async () => {
      const id = await seedLog("failed");
      await expect(
        t.db.transaction(async (tx) => {
          expect(await closeDeliveryLogOnRawExpiry(tx, id, CLEARED_RAW)).toBe(true);
          throw new Error("storage decrement failed");
        }),
      ).rejects.toThrow("storage decrement failed");
      const log = await readLog(id);
      expect(log.finalStatus).toBe("failed");
      expect(log.rawEmailPath).toBe(RAW_PATH);
    });
  });
});
