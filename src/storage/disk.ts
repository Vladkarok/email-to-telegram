import { once } from "events";
import { createReadStream, createWriteStream, type ReadStream } from "fs";
import {
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  unlink,
  rm,
  stat,
  readdir,
  rename,
} from "fs/promises";
import { tmpdir } from "os";
import { basename, dirname, join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { getLogger } from "../utils/logger.js";
import {
  decryptStreamFromStorage,
  decryptBufferFromStorage,
  encryptBufferForStorage,
  parseStorageEncryptionMode,
  type StorageEncryptionMetadata,
} from "../security/encryption.js";

const STORAGE_FILE_MAGIC = Buffer.from("ETG1", "ascii");
const PENDING_META_SUFFIX = ".pending.json";

export interface PendingRawEmailMeta {
  rawEmailPath: string;
  localPart: string;
  recipientDomain?: string | null;
  envelopeFrom: string | null;
  rawEmailEncryptionMode?: string | null;
  rawEmailWrappedDek?: string | null;
  rawEmailKekKeyId?: string | null;
  correlationId?: string;
  createdAt: string;
  /**
   * The alias and its owner (a decimal string) the mail was accepted for.
   * Records written up to v1.19.0 have neither.
   */
  aliasId?: string;
  ownerId?: string;
  /**
   * Set when a discard deleted nothing because the `.eml` unlink failed: the
   * mail was already rejected, so recovery only retries the discard and never
   * admits (or charges) it again.
   */
  discardOnly?: true;
  /**
   * How many times in a row recovery started on this mail and never got to an
   * outcome, because the process crashed or was killed. Absent means none.
   */
  crashCount?: number;
}

function pendingRawEmailMetaPath(rawEmailPath: string): string {
  return `${rawEmailPath}${PENDING_META_SUFFIX}`;
}

function storageBackfillMetaPath(filePath: string): string {
  return `${filePath}.backfill.json`;
}

async function replaceFileAtomically(filePath: string, contents: Buffer | string): Promise<void> {
  const tempPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await mkdir(dirname(filePath), { recursive: true });
  await writeFile(tempPath, contents);
  await rename(tempPath, filePath);
}

/**
 * A read stream whose file is open. Until then the open can still fail, and
 * the error would go unhandled if the stream was destroyed or nobody listened.
 */
async function openReadStream(filePath: string): Promise<ReadStream> {
  const stream = createReadStream(filePath);
  await once(stream, "open");
  return stream;
}

/**
 * Open a storage file for streaming download.
 * Returns the size (for Content-Length) and a read stream.
 * Plaintext files stream directly; encrypted files are first decrypted into a
 * temporary plaintext file so the AES-GCM tag is verified before any bytes are
 * exposed to the caller.
 */
export async function openAttachmentStream(attachment: {
  id: string;
  storagePath: string;
  sizeBytes: number | null;
  encryptionMode: string | null;
  wrappedDek: string | null;
  kekKeyId: string | null;
}): Promise<{ stream: Readable; size: number; dispose?: () => Promise<void> }> {
  const encryptionMode = parseStorageEncryptionMode(attachment.encryptionMode, "attachment");
  if (encryptionMode === "none") {
    const { size } = await stat(attachment.storagePath);
    return { stream: await openReadStream(attachment.storagePath), size };
  }

  const tempDir = await mkdtemp(join(tmpdir(), "email-to-telegram-attachment-"));
  const tempPath = join(tempDir, "download.bin");
  let source: ReadStream | undefined;
  let size: number;
  let stream: ReadStream;
  try {
    source = await openReadStream(attachment.storagePath);
    const decryptedStream = await decryptStreamFromStorage(
      source,
      {
        encryptionMode,
        wrappedDek: attachment.wrappedDek,
        kekKeyId: attachment.kekKeyId,
      },
      `attachment:${attachment.id}`,
    );
    await pipeline(decryptedStream, createWriteStream(tempPath, { mode: 0o600 }));
    size = attachment.sizeBytes ?? (await stat(tempPath)).size;
    stream = await openReadStream(tempPath);
  } catch (err: unknown) {
    // No caller gets a dispose() for a failed open, so the temp dir (and any
    // partial plaintext in it) has to go here. The original error is rethrown.
    source?.destroy();
    await deleteDir(tempDir).catch(() => {});
    throw err;
  }
  let cleaned = false;
  const cleanupTemp = async () => {
    if (cleaned) return;
    cleaned = true;
    stream.removeAllListeners("close");
    stream.removeAllListeners("error");
    stream.destroy();
    await deleteFile(tempPath);
    await deleteDir(tempDir);
  };
  stream.once("close", () => {
    void cleanupTemp();
  });
  stream.once("error", () => {
    void cleanupTemp();
  });
  return {
    stream,
    size,
    dispose: cleanupTemp,
  };
}

export async function readAttachmentBytes(attachment: {
  id: string;
  storagePath: string;
  encryptionMode: string | null;
  wrappedDek: string | null;
  kekKeyId: string | null;
}): Promise<Buffer> {
  const raw = await readFile(attachment.storagePath);
  const encryptionMode = parseStorageEncryptionMode(attachment.encryptionMode, "attachment");

  return decryptBufferFromStorage(
    raw,
    {
      encryptionMode,
      wrappedDek: attachment.wrappedDek,
      kekKeyId: attachment.kekKeyId,
    },
    `attachment:${attachment.id}`,
  );
}

export async function writeAttachment(
  storagePath: string,
  attachmentId: string,
  data: Buffer,
): Promise<StorageEncryptionMetadata> {
  await mkdir(dirname(storagePath), { recursive: true });
  const { blob, metadata } = await encryptBufferForStorage(data, `attachment:${attachmentId}`);
  await writeFile(storagePath, blob);
  return metadata;
}

export async function backfillAttachmentFile(
  storagePath: string,
  attachmentId: string,
): Promise<StorageEncryptionMetadata> {
  const resumedMetadata = await readStorageBackfillMeta(storagePath);
  if (resumedMetadata) {
    const raw = await readFile(storagePath);
    if (isEncryptedStorageBlob(raw)) {
      return resumedMetadata;
    }
    await clearStorageBackfillMeta(storagePath);
  }

  const plaintext = await readFile(storagePath);
  const { blob, metadata } = await encryptBufferForStorage(plaintext, `attachment:${attachmentId}`);
  await writeStorageBackfillMeta(storagePath, metadata);
  await replaceFileAtomically(storagePath, blob);
  return metadata;
}

export async function writeRawEmail(
  storagePath: string,
  data: Buffer,
): Promise<StorageEncryptionMetadata> {
  await mkdir(dirname(storagePath), { recursive: true });
  const { blob, metadata } = await encryptBufferForStorage(data, rawEmailAads(storagePath)[0]);
  await writeFile(storagePath, blob);
  return metadata;
}

export async function backfillRawEmailFile(
  storagePath: string,
): Promise<StorageEncryptionMetadata> {
  const resumedMetadata = await readStorageBackfillMeta(storagePath);
  if (resumedMetadata) {
    const raw = await readFile(storagePath);
    if (isEncryptedStorageBlob(raw)) {
      return resumedMetadata;
    }
    await clearStorageBackfillMeta(storagePath);
  }

  const plaintext = await readFile(storagePath);
  const { blob, metadata } = await encryptBufferForStorage(plaintext, rawEmailAads(storagePath)[0]);
  await writeStorageBackfillMeta(storagePath, metadata);
  await replaceFileAtomically(storagePath, blob);
  return metadata;
}

export async function writePendingRawEmailMeta(
  rawEmailPath: string,
  data: Omit<PendingRawEmailMeta, "rawEmailPath" | "createdAt">,
): Promise<void> {
  await storePendingRawEmailMeta({
    rawEmailPath,
    localPart: data.localPart,
    recipientDomain: data.recipientDomain ?? null,
    envelopeFrom: data.envelopeFrom,
    rawEmailEncryptionMode: data.rawEmailEncryptionMode,
    rawEmailWrappedDek: data.rawEmailWrappedDek,
    rawEmailKekKeyId: data.rawEmailKekKeyId,
    correlationId: data.correlationId,
    aliasId: data.aliasId,
    ownerId: data.ownerId,
    createdAt: new Date().toISOString(),
  });
}

/**
 * Rewrites the metadata of a mail that is still pending. Resolves false, with
 * the metadata gone, when the `.eml` is gone. A discard, which may run in
 * another process, deletes the `.eml` before the metadata, so checking the
 * `.eml` after the write is what keeps discarded metadata from coming back.
 */
export async function overwritePendingRawEmailMeta(data: PendingRawEmailMeta): Promise<boolean> {
  await storePendingRawEmailMeta(data);
  try {
    await stat(data.rawEmailPath);
    return true;
  } catch (err: unknown) {
    if (!isMissingFileError(err)) throw err;
    await deletePendingRawEmailMeta(data.rawEmailPath);
    return false;
  }
}

async function storePendingRawEmailMeta(data: PendingRawEmailMeta): Promise<void> {
  const metaPath = pendingRawEmailMetaPath(data.rawEmailPath);
  await replaceFileAtomically(
    metaPath,
    JSON.stringify({
      rawEmailPath: data.rawEmailPath,
      localPart: data.localPart,
      recipientDomain: data.recipientDomain ?? null,
      envelopeFrom: data.envelopeFrom,
      rawEmailEncryptionMode: data.rawEmailEncryptionMode,
      rawEmailWrappedDek: data.rawEmailWrappedDek,
      rawEmailKekKeyId: data.rawEmailKekKeyId,
      correlationId: data.correlationId,
      aliasId: data.aliasId,
      ownerId: data.ownerId,
      createdAt: data.createdAt,
      ...(data.discardOnly === true ? { discardOnly: true } : {}),
      ...(data.crashCount ? { crashCount: data.crashCount } : {}),
    }),
  );
}

/**
 * Stores `crashCount` in the metadata as it is on disk now, so a concurrent
 * key rotation is not undone. Resolves false when the mail was discarded
 * meanwhile and never brings its metadata back.
 */
export async function setPendingRawEmailCrashCount(
  rawEmailPath: string,
  crashCount: number,
): Promise<boolean> {
  let raw: string;
  try {
    raw = await readFile(pendingRawEmailMetaPath(rawEmailPath), "utf-8");
  } catch (err: unknown) {
    if (isMissingFileError(err)) return false;
    throw err;
  }
  const meta = JSON.parse(raw) as PendingRawEmailMeta;
  return overwritePendingRawEmailMeta({ ...meta, crashCount });
}

export async function deletePendingRawEmailMeta(rawEmailPath: string): Promise<void> {
  await deleteFile(pendingRawEmailMetaPath(rawEmailPath));
}

export async function listPendingRawEmails(rawEmailDir: string): Promise<PendingRawEmailMeta[]> {
  const { pending } = await scanPendingRawEmails(rawEmailDir);
  return pending.map(({ meta }) => meta);
}

export interface PendingRawEmailScan {
  /** `emlPath` is the file the metadata lies next to, whatever path it names. */
  pending: Array<{ metaPath: string; emlPath: string; meta: PendingRawEmailMeta }>;
  /** Metadata files that exist but could not be read or are not metadata. */
  unreadable: string[];
}

/** Whether parsed JSON has the fields every reader relies on. The other fields may be missing. */
function isPendingRawEmailMeta(value: unknown): value is PendingRawEmailMeta {
  if (typeof value !== "object" || value === null) return false;
  const { rawEmailPath, localPart } = value as Partial<PendingRawEmailMeta>;
  return typeof rawEmailPath === "string" && typeof localPart === "string";
}

export async function scanPendingRawEmails(rawEmailDir: string): Promise<PendingRawEmailScan> {
  const pending: PendingRawEmailScan["pending"] = [];
  const unreadable: string[] = [];
  let dateDirs;
  try {
    dateDirs = await readdir(rawEmailDir, { withFileTypes: true });
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { pending, unreadable };
    }
    throw err;
  }

  for (const entry of dateDirs) {
    if (!entry.isDirectory()) continue;

    const dirPath = join(rawEmailDir, entry.name);
    let files;
    try {
      files = await readdir(dirPath, { withFileTypes: true });
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw err;
    }
    for (const file of files) {
      if (!file.isFile() || !file.name.endsWith(`.eml${PENDING_META_SUFFIX}`)) continue;

      const metaPath = join(dirPath, file.name);
      try {
        const meta: unknown = JSON.parse(await readFile(metaPath, "utf-8"));
        if (!isPendingRawEmailMeta(meta)) throw new Error("not pending raw email metadata");
        pending.push({
          metaPath,
          emlPath: metaPath.slice(0, -PENDING_META_SUFFIX.length),
          meta,
        });
      } catch (err: unknown) {
        if (!isMissingFileError(err)) unreadable.push(metaPath);
        getLogger().error({ err, metaPath }, "failed to read pending raw email metadata");
      }
    }
  }

  return { pending, unreadable };
}

export async function readRawEmail(
  storagePath: string,
  encryption?: {
    rawEmailEncryptionMode: string | null;
    rawEmailWrappedDek: string | null;
    rawEmailKekKeyId: string | null;
  },
): Promise<Buffer> {
  const raw = await readFile(storagePath);
  const encryptionMode = parseStorageEncryptionMode(
    encryption?.rawEmailEncryptionMode,
    "raw email",
  );

  const metadata: Pick<StorageEncryptionMetadata, "encryptionMode" | "wrappedDek" | "kekKeyId"> = {
    encryptionMode,
    wrappedDek: encryption?.rawEmailWrappedDek ?? null,
    kekKeyId: encryption?.rawEmailKekKeyId ?? null,
  };
  const aads = rawEmailAads(storagePath);

  for (const aad of aads) {
    try {
      return await decryptBufferFromStorage(raw, metadata, aad);
    } catch (err: unknown) {
      if (aad === aads[aads.length - 1]) throw err;
    }
  }

  throw new Error("Failed to decrypt raw email");
}

function rawEmailAads(storagePath: string): string[] {
  const stableAad = `raw-email:${basename(storagePath)}`;
  const legacyAad = `raw-email:${storagePath}`;
  return stableAad === legacyAad ? [stableAad] : [stableAad, legacyAad];
}

/**
 * True when a filesystem error means the file is gone (ENOENT). Every other
 * error (EIO, EACCES, a failed decrypt) may be transient and must not be
 * read as the file's permanent loss.
 */
export function isMissingFileError(err: unknown): boolean {
  return err != null && typeof err === "object" && (err as NodeJS.ErrnoException).code === "ENOENT";
}

/** Delete a file, ignoring ENOENT (already gone). */
export async function deleteFile(filePath: string): Promise<void> {
  await unlink(filePath).catch((err: unknown) => {
    if (!isMissingFileError(err)) throw err;
  });
}

/**
 * Discards a raw email that no delivery log will own: the `.eml` first, then
 * its `.pending.json`. The metadata is what recovery scans for, so it goes
 * only once the `.eml` is gone: a crash or a failed unlink in between leaves
 * a pending record recovery retries, never an orphaned `.eml` (carrying
 * message content) that no cleanup path can see. A failed unlink also marks
 * that record `discardOnly`, so recovery retries the discard instead of
 * admitting the rejected mail again. Throws the first failure.
 */
export async function discardPendingRawEmail(rawEmailPath: string): Promise<void> {
  try {
    await deleteFile(rawEmailPath);
  } catch (err: unknown) {
    await markPendingRawEmailDiscardOnly(rawEmailPath).catch((markErr: unknown) => {
      getLogger().warn(
        { err: markErr, rawEmailPath },
        "failed to mark pending raw email metadata discard-only",
      );
    });
    throw err;
  }
  await deletePendingRawEmailMeta(rawEmailPath);
}

async function markPendingRawEmailDiscardOnly(rawEmailPath: string): Promise<void> {
  const metaPath = pendingRawEmailMetaPath(rawEmailPath);
  const meta = JSON.parse(await readFile(metaPath, "utf-8")) as PendingRawEmailMeta;
  if (meta.discardOnly === true) return;
  await overwritePendingRawEmailMeta({ ...meta, discardOnly: true });
}

/** Delete a directory tree, ignoring ENOENT. */
export async function deleteDir(dirPath: string): Promise<void> {
  await rm(dirPath, { recursive: true, force: true });
}

export async function clearStorageBackfillMeta(filePath: string): Promise<void> {
  await deleteFile(storageBackfillMetaPath(filePath));
}

async function writeStorageBackfillMeta(
  filePath: string,
  metadata: StorageEncryptionMetadata,
): Promise<void> {
  await replaceFileAtomically(storageBackfillMetaPath(filePath), JSON.stringify(metadata));
}

async function readStorageBackfillMeta(
  filePath: string,
): Promise<StorageEncryptionMetadata | null> {
  try {
    const raw = await readFile(storageBackfillMetaPath(filePath), "utf-8");
    const parsed = JSON.parse(raw) as Partial<StorageEncryptionMetadata>;
    const mode = parseStorageEncryptionMode(parsed.encryptionMode, "storage backfill metadata");
    if (
      mode === "local-v1" &&
      typeof parsed.wrappedDek === "string" &&
      typeof parsed.kekKeyId === "string"
    ) {
      return {
        encryptionMode: mode,
        wrappedDek: parsed.wrappedDek,
        kekKeyId: parsed.kekKeyId,
        encryptedAt: parsed.encryptedAt ? new Date(parsed.encryptedAt) : null,
      };
    }
    return null;
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

function isEncryptedStorageBlob(raw: Buffer): boolean {
  return (
    raw.length >= STORAGE_FILE_MAGIC.length &&
    raw.subarray(0, STORAGE_FILE_MAGIC.length).equals(STORAGE_FILE_MAGIC)
  );
}
