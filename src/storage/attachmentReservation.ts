/**
 * The attachment bytes the queue stage charges to a user's storage before the
 * attachments are stored (`delivery_logs.reserved_attachment_bytes`).
 *
 * Preparation (email/deliveryAttachments.ts) hands them over to the attachment
 * rows: each row then gives its bytes back when cleanup deletes it. A log that
 * is closed without ever being prepared has no rows, so its close must give
 * them back here, in its own transaction.
 */
import { join } from "path";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import { clearAttachmentReservation } from "../db/repos/deliveryLogs.js";
import { decrementUserStorageUsage, getUserStorageUsage } from "../db/repos/storageUsage.js";
import { getLogger } from "../utils/logger.js";
import { deleteDir } from "./disk.js";

type Db = NodePgDatabase<typeof schema>;

/**
 * Call in the transaction that closed the log, right after the close: its row
 * lock keeps a preparation out until the commit, and the closed status after
 * it. Does nothing for a prepared log. Also removes the directory a
 * rolled-back preparation may have left: no attachment row names its files.
 */
export async function releaseUnpreparedAttachments(
  tx: Db,
  deliveryLogId: string,
  attachmentDir: string,
): Promise<void> {
  const reservation = await clearAttachmentReservation(tx, deliveryLogId);
  if (!reservation) return;
  // Best effort: a directory that cannot be removed must not keep the log open.
  await deleteDir(join(attachmentDir, deliveryLogId)).catch((err: unknown) => {
    getLogger().warn({ err, deliveryLogId }, "failed to delete leftover attachment files");
  });
  const { userId, bytes } = reservation;
  if (userId === null || bytes <= 0n) return;
  // No usage row: nothing is charged, so there is nothing to give back.
  if (!(await getUserStorageUsage(tx, userId))) return;
  await decrementUserStorageUsage(tx, userId, { attachmentBytes: bytes });
}
