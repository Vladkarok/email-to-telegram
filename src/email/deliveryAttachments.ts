/**
 * Attachment preparation for a delivery, shared by the first attempt
 * (pipeline/deliver.ts) and the retry worker (retry.ts).
 *
 * Preparation stores the email's attachments once per delivery log: files on
 * disk, `attachments` rows, and the storage the queue stage reserved for
 * them. It is idempotent. The log's preparation stamp (processing_started_at)
 * commits in the same transaction as the rows, under the owner's advisory
 * lock, so a delivery the first attempt never reached (deferred over the
 * in-flight cap, or a crash after the 202) is prepared by its retry, and a
 * prepared one is never stored twice: its retries reuse the rows.
 *
 * Either way the result is the attempt's photos (inline images, sent by
 * deliveryAttempt.ts) and fresh download links for the other attachments.
 */
import { randomUUID } from "crypto";
import { join } from "path";
import { sql } from "drizzle-orm";
import type { Logger } from "pino";
import type { AttachmentLink } from "./renderer.js";
import type { ParsedEmailAttachment } from "./types.js";
import type { DeliverySettings } from "./deliverySettings.js";
import { isInlinePhoto } from "./imageTypes.js";
import type { PhotoItem } from "../telegram/sender.js";
import type { Attachment, EmailAddress } from "../db/schema.js";
import type { DeliveryPath } from "../observability/metrics.js";
import { findAliasById } from "../db/repos/aliases.js";
import {
  closeDeliveryLogPermanentlyFailed,
  markDeliveryLogPrepared,
  markDeliveryLogProcessing,
  readDeliveryLogPreparation,
} from "../db/repos/deliveryLogs.js";
import { createAttachment, listAttachmentsByDeliveryLogId } from "../db/repos/attachments.js";
import { createAttachmentLink } from "../db/repos/attachmentLinks.js";
import { decrementUserStorageUsage } from "../db/repos/storageUsage.js";
import { writeAttachment, deleteFile, deleteDir } from "../storage/disk.js";
import { generateDownloadToken } from "../utils/tokens.js";
import type { Db } from "./pipeline/types.js";

/** A stored inline image, sent as a photo; its size feeds the download-link fallback. */
export interface DeliveryPhoto extends PhotoItem {
  sizeBytes: number;
}

export interface PreparedAttachments {
  /**
   * Inline images. Email order on the attempt that stores them; a retry
   * reuses the stored rows, whose order the database does not keep.
   */
  photos: DeliveryPhoto[];
  /** Download links for the other attachments; none in privacy mode. */
  attachmentLinks: AttachmentLink[];
}

export type AttachmentPreparationResult =
  | ({ ok: true } & PreparedAttachments)
  /** The alias is gone, paused or no longer the owner's (`/delete_me`). */
  | { ok: false; reason: "user_deleted"; closed?: boolean }
  /**
   * First attempt only: the log left `received` before this attempt reached
   * it (the retry worker claimed or delivered it). The attempt must not send.
   */
  | { ok: false; reason: "already_claimed" };

export interface AttachmentPreparationInput {
  /**
   * `initial` marks the log `processing`; `retry` only stamps it, keeping the
   * retry worker's `retrying` claim.
   */
  path: DeliveryPath;
  log: Logger;
  deliveryLogId: string;
  aliasId: string;
  /** The user the queue stage charged; the lock key and the storage account. */
  ownerId: bigint;
  privacyMode: boolean;
  /** The parsed email's attachments; stored only if the log is not yet prepared. */
  attachments: readonly ParsedEmailAttachment[];
  settings: Pick<DeliverySettings, "publicBaseUrl" | "attachmentDir" | "attachmentTtlHours">;
}

type LockedPreparation =
  | { kind: "aborted"; reason: "user_deleted"; closed?: boolean }
  | { kind: "aborted"; reason: "already_claimed" }
  | { kind: "ready"; rows: Attachment[]; described?: PreparedAttachments };

export async function prepareDeliveryAttachments(
  db: Db,
  input: AttachmentPreparationInput,
): Promise<AttachmentPreparationResult> {
  const { log, deliveryLogId, aliasId, ownerId } = input;

  const locked = await db.transaction(async (tx): Promise<LockedPreparation> => {
    const workDb = tx as Db;
    // Serializes with /delete_me (and with a concurrent preparation of this
    // same log), which takes the same per-user lock.
    await tx.execute(sql`select pg_advisory_xact_lock(${ownerId})`);

    const currentAlias = await findAliasById(workDb, aliasId);
    const preparation = await readDeliveryLogPreparation(workDb, deliveryLogId);
    if (!isOwnersActiveAlias(currentAlias, ownerId) || !preparation) {
      log.info(
        { deliveryLogId, aliasId, userId: ownerId.toString() },
        "delivery.aborted_after_user_deletion",
      );
      // Atomically close the log, remove any rolled-back files, stamp it
      // prepared, and return reserved storage in one transaction so a crash
      // can never leave a non-final log stamped prepared. A first attempt
      // leaves the log queued for the retry worker, which stores attachments
      // if the alias comes back and releases them when it closes the log.
      if (input.path === "retry" && preparation && !preparation.prepared) {
        const closed = await closeAndReleaseUnprepared(workDb, {
          ...input,
          attachmentDir: input.settings.attachmentDir,
        });
        return { kind: "aborted", reason: "user_deleted", closed };
      }
      return { kind: "aborted", reason: "user_deleted" };
    }

    if (input.path === "initial") {
      const claimed = await markDeliveryLogProcessing(workDb, deliveryLogId);
      if (!claimed) return { kind: "aborted", reason: "already_claimed" };
    } else if (!preparation.prepared) {
      await markDeliveryLogPrepared(workDb, deliveryLogId);
    }

    let rows: Attachment[];
    if (preparation.prepared) {
      rows = await listAttachmentsByDeliveryLogId(workDb, deliveryLogId);
    } else {
      // No committed rows exist for this log, so any file in its directory
      // was left by an earlier preparation that rolled back: remove it
      // rather than orphan it.
      await deleteDir(join(input.settings.attachmentDir, deliveryLogId));
      rows = await storeAttachments(workDb, input);
    }

    // The first attempt mints its links inside the transaction: a failed link
    // drops that link only and the message still goes out. A retry mints them
    // after the commit (below), so a failure there keeps the stored rows and
    // leaves the log retryable.
    if (input.path === "initial") {
      return {
        kind: "ready",
        rows,
        described: await describeStoredAttachments(workDb, input, rows),
      };
    }
    return { kind: "ready", rows };
  });

  if (locked.kind === "aborted") {
    return locked.reason === "user_deleted"
      ? { ok: false, reason: "user_deleted", closed: locked.closed }
      : { ok: false, reason: "already_claimed" };
  }
  const described = locked.described ?? (await describeStoredAttachments(db, input, locked.rows));
  return { ok: true, ...described };
}

/**
 * Atomically closes an unprepared delivery log as `permanently_failed`,
 * removes any leftover directory from a rolled-back preparation, stamps the
 * log prepared, and returns its reserved attachment bytes — all in one
 * transaction under the owner's advisory lock.
 *
 * Returns `{ handled: false, closed: false }` when the log is missing or
 * already prepared (its rows own their bytes), so the caller closes it
 * normally.
 */
export async function closeUnpreparedDeliveryLog(
  db: Db,
  input: Pick<AttachmentPreparationInput, "log" | "deliveryLogId" | "ownerId" | "attachments"> & {
    attachmentDir: string;
  },
): Promise<{ handled: boolean; closed: boolean }> {
  return db.transaction(async (tx) => {
    const workDb = tx as Db;
    await tx.execute(sql`select pg_advisory_xact_lock(${input.ownerId})`);
    const preparation = await readDeliveryLogPreparation(workDb, input.deliveryLogId);
    if (!preparation || preparation.prepared) return { handled: false, closed: false };
    const closed = await closeAndReleaseUnprepared(workDb, input);
    return { handled: true, closed };
  });
}

async function closeAndReleaseUnprepared(
  tx: Db,
  input: Pick<AttachmentPreparationInput, "log" | "deliveryLogId" | "ownerId" | "attachments"> & {
    attachmentDir: string;
  },
): Promise<boolean> {
  const { log, deliveryLogId, ownerId, attachmentDir } = input;
  const closed = await closeDeliveryLogPermanentlyFailed(tx, deliveryLogId);
  if (!closed) return false;
  await markDeliveryLogPrepared(tx, deliveryLogId);
  await deleteDir(join(attachmentDir, deliveryLogId)).catch((err: unknown) => {
    log.warn({ err, deliveryLogId }, "failed to remove leftover attachment directory");
  });
  const attachmentBytes = input.attachments.reduce(
    (sum, att) => (att.sizeBytes > 0 ? sum + BigInt(att.sizeBytes) : sum),
    0n,
  );
  if (attachmentBytes === 0n) return true;
  try {
    await decrementUserStorageUsage(tx, ownerId, { attachmentBytes });
  } catch (err: unknown) {
    // Missing usage row means the user is already gone (`/delete_me`); any
    // other DB error propagates so the transaction rolls back and retries.
    if (err instanceof Error && err.message === "decrementUserStorageUsage: no row returned") {
      log.warn({ deliveryLogId }, "no storage usage row when releasing reserved attachments");
    } else {
      throw err;
    }
  }
  return true;
}

function isOwnersActiveAlias(alias: EmailAddress | null, ownerId: bigint): boolean {
  return alias != null && alias.status === "active" && alias.createdBy === ownerId;
}

/**
 * Writes each attachment and inserts its row, each insert in its own
 * savepoint: a failed statement would otherwise abort the whole transaction,
 * and the remaining attachments could not get through. A failure before the
 * row exists deletes the file and gives the reserved storage back; once the
 * row exists, cleanup owns the file and its bytes, so nothing is compensated.
 */
async function storeAttachments(tx: Db, input: AttachmentPreparationInput): Promise<Attachment[]> {
  const { log, deliveryLogId, ownerId, settings } = input;
  const stored: Attachment[] = [];

  for (const att of input.attachments) {
    let storagePath: string | null = null;
    try {
      const attachmentId = randomUUID();
      const path = join(settings.attachmentDir, deliveryLogId, `${randomUUID()}.bin`);
      storagePath = path;
      const storageMetadata = await writeAttachment(path, attachmentId, att.content);
      const row = await tx.transaction((savepoint) =>
        createAttachment(savepoint as Db, {
          id: attachmentId,
          deliveryLogId,
          originalFilename: att.filename,
          contentType: att.contentType,
          sizeBytes: att.sizeBytes,
          sha256: att.sha256,
          storagePath: path,
          encryptionMode: storageMetadata.encryptionMode,
          wrappedDek: storageMetadata.wrappedDek,
          kekKeyId: storageMetadata.kekKeyId,
          encryptedAt: storageMetadata.encryptedAt,
        }),
      );
      stored.push(row);
    } catch (err: unknown) {
      let deletedCompensatingFile = false;
      if (storagePath) {
        try {
          await deleteFile(storagePath);
          deletedCompensatingFile = true;
        } catch (deleteErr: unknown) {
          log.error(
            { err: deleteErr, filename: att.filename, deliveryLogId },
            "failed to delete attachment after persistence error",
          );
        }
      }
      // A file that could not be deleted keeps its bytes counted.
      if (deletedCompensatingFile && att.sizeBytes > 0) {
        await decrementUserStorageUsage(tx, ownerId, {
          attachmentBytes: BigInt(att.sizeBytes),
        }).catch((storageErr: unknown) => {
          log.error(
            { err: storageErr, filename: att.filename, deliveryLogId },
            "failed to release reserved attachment storage",
          );
        });
      }
      log.error({ err, filename: att.filename }, "failed to store attachment");
    }
  }

  return stored;
}

/**
 * Splits stored rows into photos and download links. Each attempt mints its
 * own link tokens, and privacy mode mints none: its alert links to the
 * one-time view instead. The first attempt mints inside its transaction, each
 * link in a savepoint, and a failed link drops that link only; a retry mints
 * after its commit and lets a failure propagate, so the retry stays retryable.
 */
async function describeStoredAttachments(
  db: Db,
  input: AttachmentPreparationInput,
  rows: readonly Attachment[],
): Promise<PreparedAttachments> {
  const { log, deliveryLogId, settings } = input;
  const photos: DeliveryPhoto[] = [];
  const attachmentLinks: AttachmentLink[] = [];

  for (const row of rows) {
    const filename = row.originalFilename ?? "attachment";
    const sizeBytes = row.sizeBytes ?? 0;
    if (isInlinePhoto(row.contentType ?? "", row.sizeBytes)) {
      photos.push({
        id: row.id,
        storagePath: row.storagePath,
        filename,
        encryptionMode: row.encryptionMode,
        wrappedDek: row.wrappedDek,
        kekKeyId: row.kekKeyId,
        sizeBytes,
      });
      continue;
    }
    if (input.privacyMode) continue;
    let token: string;
    if (input.path === "retry") {
      token = await mintDownloadLink(db, row.id, settings.attachmentTtlHours);
    } else {
      try {
        token = await db.transaction((savepoint) =>
          mintDownloadLink(savepoint as Db, row.id, settings.attachmentTtlHours),
        );
      } catch (err: unknown) {
        log.error({ err, filename, deliveryLogId }, "failed to create attachment download link");
        continue;
      }
    }
    attachmentLinks.push({ filename, sizeBytes, url: `${settings.publicBaseUrl}/dl/${token}` });
  }

  return { photos, attachmentLinks };
}

async function mintDownloadLink(db: Db, attachmentId: string, ttlHours: number): Promise<string> {
  const { token, expiresAt } = generateDownloadToken(attachmentId, ttlHours);
  await createAttachmentLink(db, attachmentId, token, expiresAt);
  return token;
}
