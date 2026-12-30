import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import {
  eq,
  and,
  or,
  isNull,
  isNotNull,
  inArray,
  notInArray,
  lt,
  lte,
  asc,
  count,
  exists,
  gte,
  min,
  not,
  sql,
  type SQL,
} from "drizzle-orm";
import {
  deliveryAttempts,
  deliveryLogs,
  emailAddresses,
  type DeliveryLog,
  type NewDeliveryLog,
} from "../schema.js";
import type * as schema from "../schema.js";
import { isPgErrorCode, PG_UNIQUE_VIOLATION } from "../pgError.js";

type Db = NodePgDatabase<typeof schema>;

/**
 * Every `final_status` a delivery log can hold. The column is a varchar; this
 * module is the only writer, through the named transitions below.
 */
export type DeliveryLogStatus =
  | "received"
  | "processing"
  | "retrying"
  | "failed"
  | "delivered"
  | "permanently_failed";

/**
 * `final_status` values a delivery log can still leave: queued (`received`),
 * mid-delivery (`processing`), claimed by the retry worker (`retrying`), or
 * waiting for it (`failed`). `delivered` and `permanently_failed` are final.
 */
export const NON_FINAL_DELIVERY_STATUSES = [
  "received",
  "processing",
  "retrying",
  "failed",
] as const satisfies readonly DeliveryLogStatus[];
export type NonFinalDeliveryStatus = (typeof NON_FINAL_DELIVERY_STATUSES)[number];
export type FinalDeliveryStatus = Exclude<DeliveryLogStatus, NonFinalDeliveryStatus>;

/** What a send attempt leaves the log as, on the first attempt and on retry. */
export type DeliverySendOutcome = Extract<
  DeliveryLogStatus,
  "delivered" | "failed" | "permanently_failed"
>;

export interface DeliveryBacklogSummary {
  counts: Partial<Record<NonFinalDeliveryStatus, number>>;
  /** received_at of the oldest non-final log; null when there is none. */
  oldestReceivedAt: Date | null;
}

/**
 * Returns the first day of `month` (UTC) as a Date.
 * `month` must be in YYYY-MM format.
 */
export function monthStart(month: string): Date {
  if (!/^\d{4}-\d{2}$/.test(month)) {
    throw new Error(`monthStart: invalid month '${month}', expected YYYY-MM`);
  }
  const m = parseInt(month.slice(5, 7), 10);
  if (m < 1 || m > 12) {
    throw new Error(`monthStart: month value out of range in '${month}' (expected 01–12)`);
  }
  return new Date(`${month}-01T00:00:00.000Z`);
}

/**
 * Returns the first day of the month AFTER `month` (UTC) as a Date,
 * giving an exclusive upper bound for `received_at < end`.
 */
export function nextMonthStart(month: string): Date {
  const start = monthStart(month);
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

/**
 * Returns null when the INSERT violates the dedup unique indexes
 * (PG error 23505), so the pipeline can treat the race as a duplicate. Inside
 * a transaction the violation has aborted it: the caller must return without
 * another query, and nothing it wrote before is kept.
 */
export async function createDeliveryLog(
  db: Db,
  data: Omit<NewDeliveryLog, "createdAt" | "receivedAt" | "finalStatus"> & {
    finalStatus: Extract<DeliveryLogStatus, "received">;
  },
): Promise<DeliveryLog | null> {
  try {
    const [log] = await db.insert(deliveryLogs).values(data).returning();
    if (!log) throw new Error("createDeliveryLog: no row returned");
    return log;
  } catch (err: unknown) {
    // Another pipeline inserted the same email concurrently; treat this as a
    // duplicate, not an error.
    if (isPgErrorCode(err, PG_UNIQUE_VIOLATION)) return null;
    throw err;
  }
}

export async function findDeliveryLogByMessageId(
  db: Db,
  messageId: string,
  aliasId: string,
): Promise<DeliveryLog | null> {
  const [log] = await db
    .select()
    .from(deliveryLogs)
    .where(
      and(eq(deliveryLogs.messageIdHeader, messageId), eq(deliveryLogs.emailAddressId, aliasId)),
    );
  return log ?? null;
}

export async function findDeliveryLogByBodyHash(
  db: Db,
  bodySha256: string,
  aliasId: string,
): Promise<DeliveryLog | null> {
  const [log] = await db
    .select()
    .from(deliveryLogs)
    .where(
      and(
        eq(deliveryLogs.bodySha256, bodySha256),
        eq(deliveryLogs.emailAddressId, aliasId),
        eq(deliveryLogs.bodyDedupApplied, true),
      ),
    );
  return log ?? null;
}

export async function findDeliveryLogByRawEmailPath(
  db: Db,
  rawEmailPath: string,
): Promise<DeliveryLog | null> {
  const [log] = await db
    .select()
    .from(deliveryLogs)
    .where(eq(deliveryLogs.rawEmailPath, rawEmailPath));
  return log ?? null;
}

/** Photos the text's chat still lacks, and when they may be sent. */
export interface PendingPhotos {
  ids: string[];
  dueAt: Date;
  retryPhotoIds?: string[];
  photoRetryStage?: number;
}

const NO_PENDING_PHOTOS = {
  pendingPhotoIds: null,
  photosDueAt: null,
  retryPhotoIds: null,
  photoRetryStage: 0,
} as const;

/**
 * Records the outcome of a send, inside the transaction that inserts its
 * attempt row: `delivered`, `failed` (left for the retry worker) or
 * `permanently_failed`. `pendingPhotos`: the photos a delivered text is still
 * to be followed by, so a crash before they are sent does not lose them.
 */
export async function settleDeliveryLogAfterSend(
  db: Db,
  id: string,
  outcome: DeliverySendOutcome,
  pendingPhotos: PendingPhotos | null = null,
): Promise<void> {
  await db
    .update(deliveryLogs)
    .set({
      finalStatus: outcome,
      ...(pendingPhotos
        ? {
            pendingPhotoIds: pendingPhotos.ids,
            photosDueAt: pendingPhotos.dueAt,
            retryPhotoIds: null,
            photoRetryStage: 0,
          }
        : NO_PENDING_PHOTOS),
    })
    .where(eq(deliveryLogs.id, id));
}

/** Replaces what a delivered log still owes; null once nothing is. False when the log is gone. */
export async function setPendingPhotos(
  db: Db,
  id: string,
  pendingPhotos: PendingPhotos | null,
): Promise<boolean> {
  const result = await db
    .update(deliveryLogs)
    .set(
      pendingPhotos
        ? {
            pendingPhotoIds: pendingPhotos.ids,
            photosDueAt: pendingPhotos.dueAt,
            retryPhotoIds: pendingPhotos.retryPhotoIds?.length ? pendingPhotos.retryPhotoIds : null,
            photoRetryStage: pendingPhotos.retryPhotoIds?.length
              ? (pendingPhotos.photoRetryStage ?? 0)
              : 0,
          }
        : NO_PENDING_PHOTOS,
    )
    .where(eq(deliveryLogs.id, id));
  return (result.rowCount ?? 0) > 0;
}

export type LogWithDuePhotos = Pick<
  DeliveryLog,
  "id" | "emailAddressId" | "receivedAt" | "photoRetryStage"
> & {
  pendingPhotoIds: string[];
  retryPhotoIds: string[] | null;
  chatHint: bigint;
};

/** Delivered logs whose photos are due, the longest waiting first. */
export async function findLogsWithDuePhotos(db: Db, now: Date): Promise<LogWithDuePhotos[]> {
  const rows = await db
    .select({
      id: deliveryLogs.id,
      emailAddressId: deliveryLogs.emailAddressId,
      pendingPhotoIds: deliveryLogs.pendingPhotoIds,
      retryPhotoIds: deliveryLogs.retryPhotoIds,
      photoRetryStage: deliveryLogs.photoRetryStage,
      receivedAt: deliveryLogs.receivedAt,
      chatHint: emailAddresses.chatId,
    })
    .from(deliveryLogs)
    .innerJoin(emailAddresses, eq(emailAddresses.id, deliveryLogs.emailAddressId))
    .where(
      and(
        eq(deliveryLogs.finalStatus, "delivered" satisfies FinalDeliveryStatus),
        lte(deliveryLogs.photosDueAt, now),
      ),
    )
    .orderBy(asc(deliveryLogs.photosDueAt));
  return rows.map((row) => ({ ...row, pendingPhotoIds: row.pendingPhotoIds ?? [] }));
}

// A stale scan must not replay an already consumed batch.
function stillDue(log: LogWithDuePhotos, now: Date) {
  return and(
    eq(deliveryLogs.id, log.id),
    eq(deliveryLogs.pendingPhotoIds, log.pendingPhotoIds),
    eq(deliveryLogs.photoRetryStage, log.photoRetryStage),
    log.retryPhotoIds === null
      ? isNull(deliveryLogs.retryPhotoIds)
      : eq(deliveryLogs.retryPhotoIds, log.retryPhotoIds),
    eq(deliveryLogs.finalStatus, "delivered" satisfies FinalDeliveryStatus),
    lte(deliveryLogs.photosDueAt, now),
  );
}

/**
 * A chat's flood wait can span several worker runs. Include pending albums
 * due after this scan, keep their upload eligibility and never advance a
 * later due time or extend a mail beyond its lifetime.
 */
export async function postponeChatPhotos(
  db: Db,
  chatId: bigint,
  until: Date,
  lifetimeMs: number,
): Promise<void> {
  const cutoff = sql`(
    SELECT ${deliveryAttempts.createdAt} + ${lifetimeMs} * interval '1 millisecond'
    FROM ${deliveryAttempts}
    WHERE ${deliveryAttempts.deliveryLogId} = ${deliveryLogs.id}
      AND ${deliveryAttempts.status} = 'succeeded'
    ORDER BY ${deliveryAttempts.attemptNo} DESC LIMIT 1
  )`;
  await db
    .update(deliveryLogs)
    .set({
      photosDueAt: sql`greatest(${deliveryLogs.photosDueAt}, least(${until.toISOString()}::timestamptz, ${cutoff}))`,
    })
    .where(
      and(
        eq(deliveryLogs.finalStatus, "delivered"),
        lt(deliveryLogs.photosDueAt, until),
        inArray(
          deliveryLogs.emailAddressId,
          db
            .select({ id: emailAddresses.id })
            .from(emailAddresses)
            .where(eq(emailAddresses.chatId, chatId)),
        ),
      ),
    );
}

/**
 * Takes a log's due photos by moving their due time to `nextDueAt`; null drops
 * them for good. False when they are no longer due: sent, taken or rescheduled
 * since the selection. Consume upload eligibility before any Telegram I/O.
 */
export async function claimDuePhotos(
  db: Db,
  log: LogWithDuePhotos,
  now: Date,
  nextDueAt: Date | null,
): Promise<boolean> {
  const result = await db
    .update(deliveryLogs)
    .set(
      nextDueAt
        ? { photosDueAt: nextDueAt, retryPhotoIds: null, photoRetryStage: 0 }
        : NO_PENDING_PHOTOS,
    )
    .where(stillDue(log, now));
  return (result.rowCount ?? 0) > 0;
}

/**
 * Closes a log the retry worker gave up on before sending (no route, budget
 * spent, raw unreadable). True when this statement closed the log; false when
 * another writer closed it first (cleanup's raw-expiry close deletes the raw
 * file the retry then fails to read), and then nothing was written, so the
 * loss and its refund are counted once.
 */
export async function closeDeliveryLogPermanentlyFailed(db: Db, id: string): Promise<boolean> {
  const result = await db
    .update(deliveryLogs)
    .set({ finalStatus: "permanently_failed" })
    .where(
      and(
        eq(deliveryLogs.id, id),
        inArray(deliveryLogs.finalStatus, [...NON_FINAL_DELIVERY_STATUSES]),
      ),
    );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Puts a log back to `failed` after a chat migration aborted the attachment
 * phase. The text may already have gone out and the log may read `delivered`;
 * the retry resends to the new chat.
 */
export async function reopenDeliveryLogAfterMigration(db: Db, id: string): Promise<void> {
  // The resend carries every photo again. It needs the raw email: a log whose
  // raw email expired meanwhile stays delivered and owes its photos, which then
  // reach the new chat as links.
  await db
    .update(deliveryLogs)
    .set({ finalStatus: "failed" satisfies DeliveryLogStatus, ...NO_PENDING_PHOTOS })
    .where(and(eq(deliveryLogs.id, id), isNotNull(deliveryLogs.rawEmailPath)));
}

/**
 * Leaves a log retryable after an unexpected error in a delivery attempt. A
 * final log stays final: the error may be a lost answer to the very commit
 * that settled or closed it, and its storage reservation and refund are then
 * already given back.
 */
export async function resetDeliveryLogAfterError(db: Db, id: string): Promise<void> {
  await db
    .update(deliveryLogs)
    .set({ finalStatus: "failed" satisfies DeliveryLogStatus })
    .where(
      and(
        eq(deliveryLogs.id, id),
        inArray(deliveryLogs.finalStatus, [...NON_FINAL_DELIVERY_STATUSES]),
      ),
    );
}

/**
 * Marks a queued (`received`) delivery log as "processing" and stamps
 * processing_started_at, so the retry worker can tell an in-progress delivery
 * from a stranded one. The stamp also records that the attachments were
 * prepared (see `readDeliveryLogPreparation`). False when the log is no
 * longer `received`: the retry worker claimed it (or already delivered it),
 * and the first attempt must not take it back.
 */
export async function markDeliveryLogProcessing(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .update(deliveryLogs)
    .set({ finalStatus: "processing", processingStartedAt: new Date() })
    .where(and(eq(deliveryLogs.id, id), eq(deliveryLogs.finalStatus, "received")))
    .returning({ id: deliveryLogs.id });
  return rows.length > 0;
}

/**
 * Stamps processing_started_at without touching the status: the retry
 * worker's first preparation of a log the first attempt never prepared keeps
 * its `retrying` claim (cleanup's raw-expiry close skips claimed logs).
 */
export async function markDeliveryLogPrepared(db: Db, id: string): Promise<void> {
  await db
    .update(deliveryLogs)
    .set({ processingStartedAt: new Date() })
    .where(eq(deliveryLogs.id, id));
}

/**
 * Whether a delivery's attachments were already prepared. Both preparation
 * stamps (`markDeliveryLogProcessing`, `markDeliveryLogPrepared`) commit in
 * the transaction that stores the attachments, and nothing clears the
 * column, so a set processing_started_at means the attachment rows are
 * final. Null when the log is gone (user erasure).
 */
export async function readDeliveryLogPreparation(
  db: Db,
  id: string,
): Promise<{ prepared: boolean } | null> {
  const [row] = await db
    .select({ processingStartedAt: deliveryLogs.processingStartedAt })
    .from(deliveryLogs)
    .where(eq(deliveryLogs.id, id));
  return row ? { prepared: row.processingStartedAt != null } : null;
}

/**
 * Zeroes what the queue stage reserved for a log's attachments and returns it.
 * Null when the attachments were prepared (their rows own the bytes) or the
 * log is gone. For the transaction that closed the log, which holds its row
 * lock: the two statements see one state.
 */
export async function clearAttachmentReservation(
  tx: Db,
  id: string,
): Promise<{ userId: bigint | null; bytes: bigint } | null> {
  const [row] = await tx
    .select({
      userId: deliveryLogs.userId,
      bytes: deliveryLogs.reservedAttachmentBytes,
      processingStartedAt: deliveryLogs.processingStartedAt,
    })
    .from(deliveryLogs)
    .where(eq(deliveryLogs.id, id));
  if (!row || row.processingStartedAt !== null) return null;
  await tx.update(deliveryLogs).set({ reservedAttachmentBytes: 0n }).where(eq(deliveryLogs.id, id));
  return { userId: row.userId, bytes: row.bytes };
}

/**
 * Finds delivery logs the retry worker should re-attempt. `failed`/`received`/
 * `retrying` rows qualify once older than `receivedBefore`. A `processing` row
 * additionally must have a stale (or absent) `processingStartedAt` — otherwise
 * it is assumed to be an in-progress delivery owned by a live process.
 */
export async function findLogsNeedingRetry(
  db: Db,
  receivedBefore: Date,
  processingStaleBefore: Date,
): Promise<DeliveryLog[]> {
  return db
    .select()
    .from(deliveryLogs)
    .where(
      and(
        isNotNull(deliveryLogs.rawEmailPath),
        lt(deliveryLogs.receivedAt, receivedBefore),
        or(
          inArray(deliveryLogs.finalStatus, [
            "failed",
            "received",
            "retrying",
          ] satisfies NonFinalDeliveryStatus[]),
          and(
            eq(deliveryLogs.finalStatus, "processing" satisfies NonFinalDeliveryStatus),
            or(
              isNull(deliveryLogs.processingStartedAt),
              lt(deliveryLogs.processingStartedAt, processingStaleBefore),
            ),
          ),
        ),
      ),
    );
}

/** Statuses the retry worker may claim: every non-final one, `retrying` included. */
const RETRY_CLAIMABLE_STATUSES: readonly NonFinalDeliveryStatus[] = [
  "failed",
  "received",
  "processing",
  "retrying",
];

/**
 * Moves a non-final log to `retrying`; false when another writer closed it
 * first. The selection's age predicates are not rechecked here.
 */
export async function claimDeliveryLogForRetry(db: Db, id: string): Promise<boolean> {
  const rows = await db
    .update(deliveryLogs)
    .set({ finalStatus: "retrying" })
    .where(
      and(
        eq(deliveryLogs.id, id),
        inArray(deliveryLogs.finalStatus, [...RETRY_CLAIMABLE_STATUSES]),
      ),
    )
    .returning({ id: deliveryLogs.id });
  return rows.length > 0;
}

/** The raw-email columns cleanup nulls once the raw file is deleted. */
export type ClearedRawEmailColumns = Pick<
  NewDeliveryLog,
  | "rawEmailPath"
  | "rawEmailEncryptionMode"
  | "rawEmailWrappedDek"
  | "rawEmailKekKeyId"
  | "rawEmailEncryptedAt"
>;

/**
 * The statuses cleanup's raw-expiry close may end: every non-final one except
 * `retrying`. A retry holding its claim may be mid-send with the raw email
 * already read; it settles the log itself (and refunds a loss once), so
 * cleanup leaves it and its raw columns for a later run.
 */
export const RAW_EXPIRY_CLOSABLE_STATUSES = [
  "received",
  "processing",
  "failed",
] as const satisfies readonly NonFinalDeliveryStatus[];

/**
 * Cleanup's close once the raw file expired: the raw file is the only retry
 * source, so a non-final log can never deliver. Takes the caller's transaction
 * so the close commits with the storage decrement. True when this statement
 * closed the log (a lost mail); false when it was already final, claimed by a
 * retry, cleared by another run or gone, and then nothing was written.
 */
export async function closeDeliveryLogOnRawExpiry(
  tx: Db,
  id: string,
  clearedRaw: ClearedRawEmailColumns,
): Promise<boolean> {
  // The status guard sits in the WHERE so the row count says whether this
  // statement closed the log.
  const result = await tx
    .update(deliveryLogs)
    .set({ ...clearedRaw, finalStatus: "permanently_failed" })
    .where(
      and(
        eq(deliveryLogs.id, id),
        isNotNull(deliveryLogs.rawEmailPath),
        inArray(deliveryLogs.finalStatus, [...RAW_EXPIRY_CLOSABLE_STATUSES]),
      ),
    );
  return (result.rowCount ?? 0) > 0;
}

/**
 * Clears the raw columns of a log that was already final when its raw file
 * expired. False for a log that is not final, whatever happened to it since
 * cleanup selected it: its close must release more than the raw bytes. False as
 * well when another run cleared the columns, so the bytes are given back once.
 */
export async function clearRawColumnsOfFinalLog(
  tx: Db,
  id: string,
  clearedRaw: ClearedRawEmailColumns,
): Promise<boolean> {
  const result = await tx
    .update(deliveryLogs)
    .set(clearedRaw)
    .where(
      and(
        eq(deliveryLogs.id, id),
        isNotNull(deliveryLogs.rawEmailPath),
        notInArray(deliveryLogs.finalStatus, [...NON_FINAL_DELIVERY_STATUSES]),
      ),
    );
  return (result.rowCount ?? 0) > 0;
}

/**
 * The delivery backlog for /metrics: non-final logs per status and the oldest
 * one's received_at, in one grouped query. The partial index
 * idx_log_backlog_received covers exactly these rows, which stay few (cleanup
 * closes them once the raw email expires), so no full scan per scrape.
 */
export async function summarizeDeliveryBacklog(db: Db): Promise<DeliveryBacklogSummary> {
  const rows = await db
    .select({
      status: deliveryLogs.finalStatus,
      count: count(),
      oldest: min(deliveryLogs.receivedAt),
    })
    .from(deliveryLogs)
    .where(inArray(deliveryLogs.finalStatus, [...NON_FINAL_DELIVERY_STATUSES]))
    .groupBy(deliveryLogs.finalStatus);

  const counts: DeliveryBacklogSummary["counts"] = {};
  let oldestReceivedAt: Date | null = null;
  for (const row of rows) {
    counts[row.status as NonFinalDeliveryStatus] = Number(row.count);
    if (row.oldest && (oldestReceivedAt === null || row.oldest < oldestReceivedAt)) {
      oldestReceivedAt = row.oldest;
    }
  }
  return { counts, oldestReceivedAt };
}

/**
 * Mail lost since `since`: logs closed as `permanently_failed` that arrived or
 * had their last send attempt after it (the table has no closing time, so a
 * log closed later than that, with no attempt near the close, is not seen).
 * Mail refused before it was queued has no log and is never counted. Logs with
 * an attempt that failed in an ignored way are left out: its error class is
 * listed, or its error text matches the case-insensitive POSIX pattern.
 */
export async function countRecentlyLostDeliveries(
  db: Db,
  since: Date,
  ignored: { errorClasses: readonly string[]; errorTextPattern: string } | null = null,
): Promise<number> {
  const attemptOfLog = eq(deliveryAttempts.deliveryLogId, deliveryLogs.id);
  const attemptsWhere = (condition: SQL): ReturnType<typeof exists> =>
    exists(
      db
        .select({ id: deliveryAttempts.id })
        .from(deliveryAttempts)
        .where(and(attemptOfLog, condition)),
    );
  const [row] = await db
    .select({ n: count() })
    .from(deliveryLogs)
    .where(
      and(
        eq(deliveryLogs.finalStatus, "permanently_failed" satisfies FinalDeliveryStatus),
        or(
          gte(deliveryLogs.receivedAt, since),
          attemptsWhere(gte(deliveryAttempts.createdAt, since)),
        ),
        ignored === null
          ? undefined
          : not(
              attemptsWhere(
                sql`(${inArray(deliveryAttempts.errorClass, [...ignored.errorClasses])} or ${deliveryAttempts.errorText} ~* ${ignored.errorTextPattern})`,
              ),
            ),
      ),
    );
  return Number(row?.n ?? 0);
}

export async function countRecentDeliveriesByAlias(
  db: Db,
  aliasId: string,
  receivedSince: Date,
): Promise<number> {
  const [row] = await db
    .select({ n: count() })
    .from(deliveryLogs)
    .where(
      and(eq(deliveryLogs.emailAddressId, aliasId), gte(deliveryLogs.receivedAt, receivedSince)),
    );
  return Number(row?.n ?? 0);
}

/**
 * Counts delivery_logs rows for a user in a given calendar month (UTC),
 * filtered by finalStatus values. Used to expose Telegram delivery success/failure
 * counts in /usage independently from the billable accepted/rejected counters in
 * `user_usage_months`.
 */
export async function countDeliveryLogsByUserInMonth(
  db: Db,
  userId: bigint,
  month: string,
  statuses: readonly DeliveryLogStatus[],
): Promise<number> {
  if (statuses.length === 0) return 0;
  const start = monthStart(month);
  const end = nextMonthStart(month);
  const [row] = await db
    .select({ n: count() })
    .from(deliveryLogs)
    .where(
      and(
        eq(deliveryLogs.userId, userId),
        gte(deliveryLogs.receivedAt, start),
        lt(deliveryLogs.receivedAt, end),
        inArray(deliveryLogs.finalStatus, [...statuses]),
      ),
    );
  return Number(row?.n ?? 0);
}
