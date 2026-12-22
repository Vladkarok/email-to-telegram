import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq, gt, isNull, and, lt, or, sql } from "drizzle-orm";
import { attachmentLinks, attachments, deliveryLogs } from "../schema.js";
import type * as schema from "../schema.js";
import { hashStoredToken } from "../../utils/tokens.js";

type Db = NodePgDatabase<typeof schema>;

/**
 * How long a download or view link keeps working after its first use. Counted
 * from the first use only: a repeat never extends it.
 */
export const LINK_REPEAT_WINDOW_MS = 10 * 60 * 1000;

/** True once a link's repeat window is over; an unused link has none yet. */
export function isLinkUsedUp(firstUsedAt: Date | null, now: Date): boolean {
  return firstUsedAt !== null && firstUsedAt.getTime() + LINK_REPEAT_WINDOW_MS <= now.getTime();
}

export interface AttachmentLinkWithAttachment {
  id: string;
  expiresAt: Date;
  downloadedAt: Date | null;
  attachmentId: string;
  attachment: {
    id: string;
    userId: bigint | null;
    storagePath: string;
    originalFilename: string | null;
    contentType: string | null;
    sizeBytes: number | null;
    encryptionMode: string | null;
    wrappedDek: string | null;
    kekKeyId: string | null;
  };
}

export async function findAttachmentLinkByToken(
  db: Db,
  token: string,
): Promise<AttachmentLinkWithAttachment | null> {
  const [row] = await db
    .select({
      id: attachmentLinks.id,
      expiresAt: attachmentLinks.expiresAt,
      downloadedAt: attachmentLinks.downloadedAt,
      attachmentId: attachmentLinks.attachmentId,
      attachedId: attachments.id,
      userId: deliveryLogs.userId,
      storagePath: attachments.storagePath,
      originalFilename: attachments.originalFilename,
      contentType: attachments.contentType,
      sizeBytes: attachments.sizeBytes,
      encryptionMode: attachments.encryptionMode,
      wrappedDek: attachments.wrappedDek,
      kekKeyId: attachments.kekKeyId,
    })
    .from(attachmentLinks)
    .innerJoin(attachments, eq(attachmentLinks.attachmentId, attachments.id))
    .innerJoin(deliveryLogs, eq(attachments.deliveryLogId, deliveryLogs.id))
    .where(eq(attachmentLinks.tokenHash, hashStoredToken(token)));

  if (!row) return null;

  return {
    id: row.id,
    expiresAt: row.expiresAt,
    downloadedAt: row.downloadedAt,
    attachmentId: row.attachmentId,
    attachment: {
      id: row.attachedId,
      userId: row.userId,
      storagePath: row.storagePath,
      originalFilename: row.originalFilename,
      contentType: row.contentType,
      sizeBytes: row.sizeBytes,
      encryptionMode: row.encryptionMode,
      wrappedDek: row.wrappedDek,
      kekKeyId: row.kekKeyId,
    },
  };
}

/**
 * Atomically claims one download. The first claim stamps `downloaded_at`; a
 * repeat inside the window succeeds and leaves the stamp as it is. False when
 * the link has expired or its window is over.
 */
export async function markLinkDownloaded(
  db: Db,
  linkId: string,
  claimedAt: Date = new Date(),
): Promise<boolean> {
  const rows = await db
    .update(attachmentLinks)
    .set({
      downloadedAt: sql`coalesce(${attachmentLinks.downloadedAt}, ${sql.param(claimedAt, attachmentLinks.downloadedAt)})`,
    })
    .where(
      and(
        eq(attachmentLinks.id, linkId),
        gt(attachmentLinks.expiresAt, claimedAt),
        or(
          isNull(attachmentLinks.downloadedAt),
          gt(attachmentLinks.downloadedAt, new Date(claimedAt.getTime() - LINK_REPEAT_WINDOW_MS)),
        ),
      ),
    )
    .returning({ id: attachmentLinks.id });
  return rows.length > 0;
}

/**
 * Undoes the first claim made by markLinkDownloaded when the file could not be
 * served at all, so the repeat window does not start. Matches on the claim's
 * own timestamp: a repeat, or any other request, never releases the first
 * claim. Returns true if the claim was released.
 *
 * A repeat leaves no trace of its own, so if one was served while the first
 * request was still failing, the release makes the link count as unused again.
 * That takes a transient failure in the same moment, and `expires_at` still
 * ends the link.
 */
export async function releaseLinkDownload(
  db: Db,
  linkId: string,
  claimedAt: Date,
): Promise<boolean> {
  const rows = await db
    .update(attachmentLinks)
    .set({ downloadedAt: null })
    .where(and(eq(attachmentLinks.id, linkId), eq(attachmentLinks.downloadedAt, claimedAt)))
    .returning({ id: attachmentLinks.id });
  return rows.length > 0;
}

export async function createAttachmentLink(
  db: Db,
  attachmentId: string,
  token: string,
  expiresAt: Date,
): Promise<void> {
  // Only the SHA-256 of the bearer token is persisted; the raw token exists
  // solely in the generated /dl URL.
  const tokenHash = hashStoredToken(token);
  await db.insert(attachmentLinks).values({ attachmentId, tokenHash, expiresAt });
}

/**
 * Deletes attachment links whose `expires_at` is in the past. Expired links are
 * already non-functional (the /dl route rejects them); retried fallback links
 * also accumulate distinct rows that would otherwise linger until the parent
 * attachment is purged. Returns the row count.
 */
export async function deleteExpiredAttachmentLinks(db: Db, now: Date): Promise<number> {
  const result = await db.delete(attachmentLinks).where(lt(attachmentLinks.expiresAt, now));
  return (result as unknown as { rowCount?: number }).rowCount ?? 0;
}
