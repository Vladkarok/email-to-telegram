import { resolve } from "node:path";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { and, eq, sql } from "drizzle-orm";
import {
  aliasMoveEvents,
  attachments,
  chats,
  deliveryLogs,
  emailAddresses,
  users,
} from "../db/schema.js";
import type * as schema from "../db/schema.js";
import { getConfig } from "../config.js";
import { isHostedMode } from "../hostedMode.js";
import { findAliasForInboundAt } from "../email/inboundRouting.js";
import {
  deleteFile,
  discardPendingRawEmail,
  scanPendingRawEmails,
  type PendingRawEmailMeta,
  type PendingRawEmailScan,
} from "../storage/disk.js";
import { getLogger } from "../utils/logger.js";

type Db = NodePgDatabase<typeof schema>;

export interface DeleteUserResult {
  deleted: boolean;
  rawEmailFiles: number;
  attachmentFiles: number;
  /** Files that could not be deleted, and pending metadata that could not be checked. */
  failedFileDeletes: string[];
}

export async function deleteHostedUser(
  db: Db,
  userId: bigint,
  rawEmailDir: string = getConfig().rawEmailDir,
): Promise<DeleteUserResult> {
  const failedFileDeletes = new Set<string>();
  // Metadata that cannot be read, or does not say whose mail it is about, may
  // be about this user's mail or another's: it is reported and kept.
  const listPending = async (): Promise<PendingRawEmailScan["pending"]> => {
    try {
      const { pending, unreadable } = await scanPendingRawEmails(rawEmailDir);
      for (const metaPath of unreadable) failedFileDeletes.add(metaPath);
      return pending.filter(({ metaPath, emlPath, meta }) => {
        const isUsable = namesFile(meta, emlPath) && identifiesOwner(meta);
        if (!isUsable) failedFileDeletes.add(metaPath);
        return isUsable;
      });
    } catch {
      failedFileDeletes.add(rawEmailDir);
      return [];
    }
  };

  // Metadata written up to v1.19.0 names no owner. Its address tells the owner
  // only as long as the alias rows exist. What stays unclear is left to
  // recovery, which refuses it once the alias is gone.
  const pendingPaths = new Set<string>();
  for (const { metaPath, emlPath, meta } of await listPending()) {
    if (meta.aliasId != null || meta.ownerId != null) continue;
    try {
      const alias = await findAliasForInboundAt(db, meta, new Date(meta.createdAt));
      if (alias?.createdBy === userId) pendingPaths.add(emlPath);
    } catch (err: unknown) {
      getLogger().warn({ err, metaPath }, "erasure: failed to look up a pending raw email");
      failedFileDeletes.add(metaPath);
    }
  }

  const result = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${userId})`);

    const [user] = await tx
      .select({ id: users.id })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      return {
        deleted: false,
        rawEmailPaths: [],
        attachmentPaths: [],
      };
    }

    const [rawEmailPaths, attachmentPaths] = await Promise.all([
      listRawEmailPaths(tx as Db, userId),
      listAttachmentPaths(tx as Db, userId),
    ]);

    // Delete in dependency order. cascade rules clean up chats/membership-equivalent rows
    // through the foreign keys defined in schema; this file deletes the rows the cascade
    // doesn't reach when the user row is dropped (email_addresses lacks ON DELETE CASCADE
    // on created_by).
    await tx.delete(deliveryLogs).where(eq(deliveryLogs.userId, userId));
    // alias_move_events has no foreign keys by design (the audit outlives the
    // alias), so erasure must reach it explicitly — twice, for two distinct
    // roles the user can appear in:
    //   1. as the alias OWNER: their rows are personal data — delete them.
    //   2. as the ACTOR on someone else's alias: that row belongs to another
    //      user's audit trail and must survive, so only the actor id is
    //      anonymized. Deleting it would erase a third party's record.
    await tx.delete(aliasMoveEvents).where(eq(aliasMoveEvents.aliasOwnerId, userId));
    await tx
      .update(aliasMoveEvents)
      .set({ actorId: null })
      .where(eq(aliasMoveEvents.actorId, userId));
    await tx.delete(emailAddresses).where(eq(emailAddresses.createdBy, userId));
    // Telegram DM chat rows share the user's id; their title embeds the user's
    // name (e.g. "<first> <last> (DM)"), so it must be wiped too. Group
    // chats are shared and intentionally left in place.
    await tx.delete(chats).where(and(eq(chats.id, userId), eq(chats.type, "private")));
    await tx.delete(users).where(eq(users.id, userId));

    return {
      deleted: true,
      rawEmailPaths,
      attachmentPaths,
    };
  });

  // Scanned after the commit. A live request or a recovery run that is still
  // working on the owner's mail, in this process or another, no longer finds
  // the alias and discards its files itself, so deleting them here is safe and
  // a file written after this scan does not stay.
  const ownerId = userId.toString();
  for (const { emlPath, meta } of await listPending()) {
    if (meta.ownerId === ownerId) pendingPaths.add(emlPath);
  }

  const rawEmailPaths = uniquePaths([...result.rawEmailPaths, ...pendingPaths]);
  for (const filePath of [...rawEmailPaths, ...result.attachmentPaths]) {
    try {
      await (pendingPaths.has(filePath) ? discardPendingRawEmail(filePath) : deleteFile(filePath));
    } catch {
      failedFileDeletes.add(filePath);
    }
  }

  if (failedFileDeletes.size > 0) {
    getLogger().warn(
      { userId: ownerId, failedFileDeletes: [...failedFileDeletes] },
      "erasure: files not deleted or not checked",
    );
  }

  return {
    deleted: result.deleted,
    rawEmailFiles: rawEmailPaths.length,
    attachmentFiles: result.attachmentPaths.length,
    failedFileDeletes: [...failedFileDeletes],
  };
}

/** Metadata that names another file than the one next to it may be about someone else's mail. */
function namesFile(meta: Partial<PendingRawEmailMeta> | null, emlPath: string): boolean {
  return typeof meta?.rawEmailPath === "string" && resolve(meta.rawEmailPath) === resolve(emlPath);
}

/** Whether metadata names an owner or, as up to v1.19.0, an address and a time to find one by. */
function identifiesOwner(meta: Partial<PendingRawEmailMeta>): boolean {
  if (meta.aliasId != null || meta.ownerId != null) {
    return (
      isFilledString(meta.aliasId) &&
      typeof meta.ownerId === "string" &&
      /^[1-9]\d*$/.test(meta.ownerId)
    );
  }
  return (
    isFilledString(meta.localPart) &&
    (!isHostedMode() || isFilledString(meta.recipientDomain)) &&
    isStoredTimestamp(meta.createdAt)
  );
}

/** Only as `toISOString()` writes it: `Date` turns an impossible date into another day. */
function isStoredTimestamp(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const date = new Date(value);
  return !Number.isNaN(date.getTime()) && date.toISOString() === value;
}

function isFilledString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

async function listRawEmailPaths(db: Db, userId: bigint): Promise<string[]> {
  const rows = await db
    .select({ rawEmailPath: deliveryLogs.rawEmailPath })
    .from(deliveryLogs)
    .where(eq(deliveryLogs.userId, userId));

  return uniquePaths(rows.map((row) => row.rawEmailPath));
}

async function listAttachmentPaths(db: Db, userId: bigint): Promise<string[]> {
  const rows = await db
    .select({ storagePath: attachments.storagePath })
    .from(attachments)
    .innerJoin(deliveryLogs, eq(deliveryLogs.id, attachments.deliveryLogId))
    .where(eq(deliveryLogs.userId, userId));

  return uniquePaths(rows.map((row) => row.storagePath));
}

function uniquePaths(paths: Array<string | null>): string[] {
  return [...new Set(paths.filter((path): path is string => Boolean(path)))];
}
