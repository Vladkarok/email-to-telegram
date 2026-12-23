import { readdir, stat } from "fs/promises";
import { join } from "path";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { and, eq, isNotNull, isNull, lt, ne, notExists, or, sql } from "drizzle-orm";
import { deliveryLogs, attachments, users } from "../db/schema.js";
import type * as schema from "../db/schema.js";
import { deleteFile, deleteDir } from "./disk.js";
import { releaseUnpreparedAttachments } from "./attachmentReservation.js";
import { getLogger } from "../utils/logger.js";
import { decrementUserStorageUsage } from "../db/repos/storageUsage.js";
import { deleteExpiredDeliveryViewLinks } from "../db/repos/deliveryViewLinks.js";
import { deleteExpiredAttachmentLinks } from "../db/repos/attachmentLinks.js";
import { deleteExpiredAliasTombstones } from "../db/repos/aliases.js";
import { deleteOldQuotaNotifications } from "../db/repos/quotaNotifications.js";
import {
  clearExpiredActivationTokens,
  deleteOldSenderRejectionNotices,
  reconcileFirstDeliveredMarkers,
} from "../db/repos/aliasActivation.js";
import {
  claimDuePhotos,
  closeDeliveryLogOnRawExpiry,
  findLogsWithDuePhotos,
  type ClearedRawEmailColumns,
} from "../db/repos/deliveryLogs.js";
import { recordAttachmentsLost, recordDeliveryLost } from "../observability/metrics.js";
import { refundAcceptedEmail } from "../billing/usageRefund.js";
import { getEffectivePlan } from "../billing/limits.js";
import { listPlanDefinitions } from "../billing/plans.js";

type Db = NodePgDatabase<typeof schema>;
type RetentionUser = Parameters<typeof getEffectivePlan>[0] | null;

export interface CleanupConfig {
  attachmentDir: string;
  rawEmailDir: string;
  attachmentTtlHours: number;
  rawEmailTtlHours: number;
  deliveryLogRetentionDays: number;
}

/**
 * Minimum tombstone age before hard deletion. Must comfortably exceed the
 * 24h name-reuse cooldown in newemail.ts; delivery-log references are
 * checked separately, so history is never cut short by this value.
 */
const TOMBSTONE_MIN_AGE_DAYS = 7;

/**
 * Quota-notice claim rows only need to survive their own month (the PK guards
 * one notice per month); 3 months keeps a short audit tail before purge.
 */
const QUOTA_NOTIFICATION_RETENTION_DAYS = 92;

export async function runCleanup(db: Db, config: CleanupConfig): Promise<void> {
  const log = getLogger();
  const now = Date.now();

  // Before any purge: succeeded attempts are the fallback evidence that an
  // alias is working, and the delivery-log purge below removes them (the
  // attempts go with their log). When the markers could not be reconciled,
  // this run keeps the logs; the next run tries again.
  const markersReconciled = await reconcileActivationMarkers(db, log);
  await cleanAttachments(db, config.attachmentDir, config.attachmentTtlHours, now, log);
  await cleanRawEmails(
    db,
    config.rawEmailDir,
    config.attachmentDir,
    config.rawEmailTtlHours,
    now,
    log,
  );
  await expireOwedPhotos(db, now, log);
  if (markersReconciled) {
    await cleanDeliveryLogs(db, config.deliveryLogRetentionDays, now, log);
  } else {
    log.warn("cleanup: delivery log purge skipped until first-delivered markers reconcile");
  }
  await cleanExpiredLinks(db, now, log);
  await cleanAliasTombstones(db, now, log);
  await cleanQuotaNotifications(db, now, log);
  await cleanExpiredActivationTokens(db, log);
  await cleanSenderRejectionNotices(db, log);
}

/**
 * Writes the working-alias marker for every alias with a surviving succeeded
 * delivery attempt but no marker. Also run once at startup. Returns false on
 * failure, which is logged and otherwise isolated: the notice path still
 * treats a succeeded attempt as working, as long as the attempt survives.
 */
export async function reconcileActivationMarkers(
  db: Db,
  log: ReturnType<typeof getLogger> = getLogger(),
): Promise<boolean> {
  try {
    const rows = await reconcileFirstDeliveredMarkers(db);
    if (rows > 0) {
      log.info({ rows }, "cleanup: reconciled first-delivered markers");
    }
    return true;
  } catch (err: unknown) {
    log.error({ err }, "cleanup: first-delivered marker reconciliation failed");
    return false;
  }
}

/**
 * Nulls the one-tap token and the stored sender domain of every claim past
 * its expiry, whatever the send outcome or the alias status. Failure is
 * isolated.
 */
async function cleanExpiredActivationTokens(
  db: Db,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  try {
    const rows = await clearExpiredActivationTokens(db);
    if (rows > 0) {
      log.info({ rows }, "cleanup: cleared expired bounce-notice tokens");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: bounce-notice token cleanup failed");
  }
}

/**
 * Deletes rejected-sender notice claims older than their 7-day dedupe
 * window (they hold a hash of the sender domain). Failure is isolated.
 */
async function cleanSenderRejectionNotices(
  db: Db,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  try {
    const rows = await deleteOldSenderRejectionNotices(db);
    if (rows > 0) {
      log.info({ rows }, "cleanup: purged rejected-sender notice claims");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: rejected-sender notice purge failed");
  }
}

/** Purges quota-notice claim rows past retention. Failure is isolated. */
async function cleanQuotaNotifications(
  db: Db,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoff = new Date(now - QUOTA_NOTIFICATION_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  try {
    const rows = await deleteOldQuotaNotifications(db, cutoff);
    if (rows > 0) {
      log.info({ rows }, "cleanup: purged quota notification claims");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: quota notification purge failed");
  }
}

/**
 * Hard-deletes alias tombstones that are past the min age and no longer
 * referenced by any delivery log. Failure is logged and isolated from the
 * other passes.
 */
async function cleanAliasTombstones(
  db: Db,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoff = new Date(now - TOMBSTONE_MIN_AGE_DAYS * 24 * 60 * 60 * 1000);
  try {
    const rows = await deleteExpiredAliasTombstones(db, cutoff);
    if (rows > 0) {
      log.info({ rows }, "cleanup: purged alias tombstones");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: alias tombstone purge failed");
  }
}

async function cleanAttachments(
  db: Db,
  attachmentDir: string,
  ttlHours: number,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const candidateCutoff = broadRetentionCandidateCutoff(now, ttlHours);
  try {
    const candidates = await db
      .select({
        id: attachments.id,
        storagePath: attachments.storagePath,
        sizeBytes: attachments.sizeBytes,
        createdAt: attachments.createdAt,
        userId: deliveryLogs.userId,
        userPlanCode: users.planCode,
        userSubscriptionStatus: users.subscriptionStatus,
        userCurrentPeriodEnd: users.currentPeriodEnd,
        userPaidThroughAt: users.paidThroughAt,
      })
      .from(attachments)
      .innerJoin(deliveryLogs, eq(deliveryLogs.id, attachments.deliveryLogId))
      .leftJoin(users, eq(users.id, deliveryLogs.userId))
      .where(lt(attachments.createdAt, candidateCutoff));

    let deletedFiles = 0;
    let deletedRows = 0;
    for (const row of candidates) {
      if (!isExpiredByRetention(row.createdAt, now, ttlHours, rowUser(row))) {
        continue;
      }
      // Unlink the file first, then delete the row and decrement usage. This
      // ordering is self-healing: deleteFile tolerates ENOENT, so if the
      // transaction fails the next cleanup run re-lists the row, no-ops the
      // already-gone file, and retries the transaction. The reverse order
      // could permanently strand the file if the unlink later fails.
      try {
        await deleteFile(row.storagePath);
      } catch {
        continue;
      }
      const rows = await db.transaction(async (tx) => {
        const result = await tx.delete(attachments).where(eq(attachments.id, row.id));
        const rowCount = (result as unknown as { rowCount?: number }).rowCount ?? 0;
        if (rowCount > 0 && row.userId && row.sizeBytes != null && row.sizeBytes > 0) {
          await decrementUserStorageUsage(tx, row.userId, {
            attachmentBytes: BigInt(row.sizeBytes),
          });
        }
        return rowCount;
      });
      deletedFiles++;
      deletedRows += rows;
    }
    if (deletedRows > 0) {
      log.info({ files: deletedFiles, rows: deletedRows }, "cleanup: removed expired attachments");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: attachment cleanup failed");
  }

  await cleanOrphanedDirs(attachmentDir, ttlHours, now, log);
}

async function cleanOrphanedDirs(
  baseDir: string,
  ttlHours: number,
  now: number,
  _log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoffMs = now - ttlHours * 3600 * 1000;
  try {
    const entries = await readdir(baseDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const dirPath = join(baseDir, entry.name);
      try {
        const s = await stat(dirPath);
        if (s.mtime.getTime() < cutoffMs) {
          const children = await readdir(dirPath);
          if (children.length === 0) {
            await deleteDir(dirPath);
          }
        }
      } catch {
        // skip
      }
    }
  } catch {
    // dir may not exist yet
  }
}

async function cleanRawEmails(
  db: Db,
  rawEmailDir: string,
  attachmentDir: string,
  ttlHours: number,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoffMs = broadRetentionCandidateCutoff(now, ttlHours).getTime();
  const cutoff = new Date(cutoffMs);
  try {
    const rawLogCandidates = await db
      .select({
        id: deliveryLogs.id,
        userId: deliveryLogs.userId,
        userPlanCode: users.planCode,
        userSubscriptionStatus: users.subscriptionStatus,
        userCurrentPeriodEnd: users.currentPeriodEnd,
        userPaidThroughAt: users.paidThroughAt,
        receivedAt: deliveryLogs.receivedAt,
        rawSizeBytes: deliveryLogs.rawSizeBytes,
        rawEmailPath: deliveryLogs.rawEmailPath,
      })
      .from(deliveryLogs)
      .leftJoin(users, eq(users.id, deliveryLogs.userId))
      .where(
        and(
          isNotNull(deliveryLogs.rawEmailPath),
          lt(deliveryLogs.receivedAt, cutoff),
          // A retry holding its claim may be sending from this raw email;
          // its log is left for a later run (see RAW_EXPIRY_CLOSABLE_STATUSES).
          ne(deliveryLogs.finalStatus, "retrying"),
        ),
      );
    let cleared = 0;
    for (const row of rawLogCandidates) {
      if (!row.rawEmailPath) {
        continue;
      }
      if (!isExpiredByRetention(row.receivedAt, now, ttlHours, rowUser(row))) {
        continue;
      }
      try {
        await deleteFile(row.rawEmailPath);
      } catch {
        continue;
      }
      const clearedRaw: ClearedRawEmailColumns = {
        rawEmailPath: null,
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        rawEmailEncryptedAt: null,
      };
      const outcome = await db
        .transaction(async (tx) => {
          // The raw file is the only retry source; once it expires an
          // undelivered log can never deliver, so close it out.
          const closed = await closeDeliveryLogOnRawExpiry(tx, row.id, clearedRaw);
          if (closed) await releaseUnpreparedAttachments(tx, row.id, attachmentDir);
          // A retry that claimed the log after the selection above keeps its
          // raw columns: it closes the log itself when the file is gone, and a
          // later run clears them and gives the storage back.
          const rowCount = closed
            ? 1
            : affectedRows(
                await tx
                  .update(deliveryLogs)
                  .set(clearedRaw)
                  .where(
                    and(eq(deliveryLogs.id, row.id), ne(deliveryLogs.finalStatus, "retrying")),
                  ),
              );
          if (rowCount > 0 && row.userId && row.rawSizeBytes != null && row.rawSizeBytes > 0) {
            await decrementUserStorageUsage(tx, row.userId, {
              rawEmailBytes: BigInt(row.rawSizeBytes),
            });
          }
          return { rowCount, closed };
        })
        .catch((err: unknown) => {
          // The next run takes this row again (its file is gone, which is fine);
          // it must not keep the others waiting.
          log.error({ err, deliveryLogId: row.id }, "cleanup: raw email close failed");
          return null;
        });
      if (!outcome) continue;
      // Counted and refunded after commit: a rolled-back close lost nothing.
      // The user never received this mail, so its monthly charge goes back,
      // as when the retry worker gives up.
      if (outcome.closed) {
        recordDeliveryLost("cleanup");
        await refundAcceptedEmail(db, {
          deliveryLogId: row.id,
          userId: row.userId,
          receivedAt: row.receivedAt,
        });
      }
      cleared += outcome.rowCount;
    }
    if (cleared > 0) {
      log.info({ rows: cleared }, "cleanup: cleared expired raw email references");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: raw email reference cleanup failed");
  }

  await cleanOrphanedDirs(rawEmailDir, ttlHours, now, log);
}

function affectedRows(result: unknown): number {
  return (result as { rowCount?: number | null }).rowCount ?? 0;
}

/**
 * Gives up on photos the retry worker should have sent or given up on a day
 * ago: it does not run while Telegram is unreachable. A due time is never later
 * than a day after the text, so these are past their limit.
 */
async function expireOwedPhotos(
  db: Db,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoff = new Date(now - 24 * 60 * 60 * 1000);
  try {
    for (const { id, pendingPhotoIds } of await findLogsWithDuePhotos(db, cutoff)) {
      if (!(await claimDuePhotos(db, id, cutoff, null))) continue;
      recordAttachmentsLost("retry", id, pendingPhotoIds.length, false);
      log.warn(
        { deliveryLogId: id, missingPhotos: pendingPhotoIds.length },
        "cleanup: gave up on pending photos",
      );
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: expiring pending photos failed");
  }
}

/**
 * Purge guard: only delete logs with no attachment rows. The raw subquery is
 * parenthesized explicitly — drizzle's notExists() does not wrap raw SQL, and
 * `not exists select 1 …` is a Postgres syntax error.
 */
export function deliveryLogHasNoAttachments(): ReturnType<typeof notExists> {
  return notExists(
    sql`(select 1 from ${attachments} where ${attachments.deliveryLogId} = ${deliveryLogs.id})`,
  );
}

async function cleanDeliveryLogs(
  db: Db,
  retentionDays: number,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const candidateCutoff = broadRetentionCandidateCutoff(now, retentionDays * 24);
  try {
    const candidates = await db
      .select({
        id: deliveryLogs.id,
        createdAt: deliveryLogs.createdAt,
        rawEmailPath: deliveryLogs.rawEmailPath,
        userPlanCode: users.planCode,
        userSubscriptionStatus: users.subscriptionStatus,
        userCurrentPeriodEnd: users.currentPeriodEnd,
        userPaidThroughAt: users.paidThroughAt,
      })
      .from(deliveryLogs)
      .leftJoin(users, eq(users.id, deliveryLogs.userId))
      .where(lt(deliveryLogs.createdAt, candidateCutoff));

    let rows = 0;
    for (const row of candidates) {
      if (
        row.rawEmailPath ||
        !isExpiredByDeliveryLogRetention(row.createdAt, now, retentionDays, rowUser(row))
      ) {
        continue;
      }

      const result = await db.delete(deliveryLogs).where(
        and(
          eq(deliveryLogs.id, row.id),
          isNull(deliveryLogs.rawEmailPath),
          deliveryLogHasNoAttachments(),
          // Photos still owed: the retry worker finds them gone and counts
          // the loss first.
          or(isNull(deliveryLogs.photosDueAt), ne(deliveryLogs.finalStatus, "delivered")),
        ),
      );
      rows += (result as unknown as { rowCount?: number }).rowCount ?? 0;
    }
    if (rows > 0) {
      log.info({ rows, retentionDays }, "cleanup: purged old delivery logs");
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: delivery log purge failed");
  }
}

/**
 * Deletes download/view link rows whose `expires_at` has passed. These rows are
 * cascade-deleted when their parent attachment / delivery log is eventually
 * purged, but link TTLs are far shorter than retention, so expired-dead rows
 * would otherwise linger. Failure here is logged and isolated from other passes.
 */
async function cleanExpiredLinks(
  db: Db,
  now: number,
  log: ReturnType<typeof getLogger>,
): Promise<void> {
  const cutoff = new Date(now);
  try {
    const viewLinks = await deleteExpiredDeliveryViewLinks(db, cutoff);
    const downloadLinks = await deleteExpiredAttachmentLinks(db, cutoff);
    if (viewLinks > 0 || downloadLinks > 0) {
      log.info(
        { deliveryViewLinks: viewLinks, attachmentLinks: downloadLinks },
        "cleanup: removed expired download links",
      );
    }
  } catch (err: unknown) {
    log.error({ err }, "cleanup: expired link cleanup failed");
  }
}

export function broadRetentionCandidateCutoff(now: number, globalTtlHours: number): Date {
  return new Date(Math.max(now - globalTtlHours * 3600 * 1000, now - minimumPlanRetentionMs()));
}

function minimumPlanRetentionMs(): number {
  const retentionDays = listPlanDefinitions().map((plan) => plan.limits.retentionDays);
  return Math.min(...retentionDays) * 24 * 3600 * 1000;
}

function isExpiredByRetention(
  timestamp: Date,
  now: number,
  globalTtlHours: number,
  user: RetentionUser,
): boolean {
  const retentionMs = user
    ? getEffectivePlan(user).limits.retentionDays * 24 * 3600 * 1000
    : globalTtlHours * 3600 * 1000;
  return timestamp.getTime() < now - retentionMs;
}

function isExpiredByDeliveryLogRetention(
  timestamp: Date,
  now: number,
  globalRetentionDays: number,
  user: RetentionUser,
): boolean {
  const retentionDays = user ? getEffectivePlan(user).limits.retentionDays : globalRetentionDays;
  return timestamp.getTime() < now - retentionDays * 24 * 3600 * 1000;
}

function rowUser(row: {
  userPlanCode: string | null;
  userSubscriptionStatus: string | null;
  userCurrentPeriodEnd: Date | null;
  userPaidThroughAt: Date | null;
}): RetentionUser {
  if (!row.userPlanCode || !row.userSubscriptionStatus) {
    return null;
  }

  return {
    planCode: row.userPlanCode,
    subscriptionStatus: row.userSubscriptionStatus,
    currentPeriodEnd: row.userCurrentPeriodEnd,
    paidThroughAt: row.userPaidThroughAt,
  };
}
