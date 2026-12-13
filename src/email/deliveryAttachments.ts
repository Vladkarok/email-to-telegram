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
  markDeliveryLogPrepared,
  markDeliveryLogProcessing,
  readDeliveryLogPreparation,
} from "../db/repos/deliveryLogs.js";
import { createAttachment, listAttachmentsByDeliveryLogId } from "../db/repos/attachments.js";
import { createAttachmentLink } from "../db/repos/attachmentLinks.js";
import { decrementUserStorageUsage } from "../db/repos/storageUsage.js";
import { writeAttachment, deleteFile } from "../storage/disk.js";
import { generateDownloadToken } from "../utils/tokens.js";
import type { Db } from "./pipeline/types.js";

/** A stored inline image, sent as a photo; its size feeds the download-link fallback. */
export interface DeliveryPhoto extends PhotoItem {
  sizeBytes: number;
}

export interface PreparedAttachments {
  /** Inline images, in email order. */
  photos: DeliveryPhoto[];
  /** Download links for the other attachments; none in privacy mode. */
  attachmentLinks: AttachmentLink[];
}

export type AttachmentPreparationResult =
  | ({ ok: true } & PreparedAttachments)
  /** The alias is gone, paused or no longer the owner's (`/delete_me`). */
  | { ok: false };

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

export async function prepareDeliveryAttachments(
  db: Db,
  input: AttachmentPreparationInput,
): Promise<AttachmentPreparationResult> {
  const { log, deliveryLogId, aliasId, ownerId } = input;

  return db.transaction(async (tx) => {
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
      return { ok: false as const };
    }

    if (input.path === "initial") {
      await markDeliveryLogProcessing(workDb, deliveryLogId);
    } else if (!preparation.prepared) {
      await markDeliveryLogPrepared(workDb, deliveryLogId);
    }

    const stored = preparation.prepared
      ? await listAttachmentsByDeliveryLogId(workDb, deliveryLogId)
      : await storeAttachments(workDb, input);

    return { ok: true as const, ...(await describeStoredAttachments(workDb, input, stored)) };
  });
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
 * own link tokens (in savepoints: a failed link drops that link only), and
 * privacy mode mints none: its alert links to the one-time view instead.
 */
async function describeStoredAttachments(
  tx: Db,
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
    try {
      const { token, expiresAt } = generateDownloadToken(row.id, settings.attachmentTtlHours);
      await tx.transaction((savepoint) =>
        createAttachmentLink(savepoint as Db, row.id, token, expiresAt),
      );
      attachmentLinks.push({ filename, sizeBytes, url: `${settings.publicBaseUrl}/dl/${token}` });
    } catch (err: unknown) {
      log.error({ err, filename, deliveryLogId }, "failed to create attachment download link");
    }
  }

  return { photos, attachmentLinks };
}
