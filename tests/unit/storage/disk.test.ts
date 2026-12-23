import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { dirname, join } from "path";
import {
  deletePendingRawEmailMeta,
  discardPendingRawEmail,
  isMissingFileError,
  listPendingRawEmails,
  openAttachmentStream,
  overwritePendingRawEmailMeta,
  readAttachmentBytes,
  readRawEmail,
  setPendingRawEmailCrashCount,
  type PendingRawEmailMeta,
  writeAttachment,
  writeRawEmail,
  writePendingRawEmailMeta,
} from "../../../src/storage/disk.js";
import {
  configureStorageEncryption,
  encryptBufferForStorage,
  resetStorageEncryptionForTests,
} from "../../../src/security/encryption.js";

const tempDirs: string[] = [];

describe("pending raw email metadata", () => {
  afterEach(async () => {
    resetStorageEncryptionForTests();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  it("writes metadata and discovers it during recovery scans", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);

    const rawEmailPath = join(root, "2026-04-07", "message.eml");
    await writePendingRawEmailMeta(rawEmailPath, {
      localPart: "alerts",
      recipientDomain: "mail.example.com",
      envelopeFrom: "sender@example.com",
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
      correlationId: "req-1",
    });

    const pending = await listPendingRawEmails(root);

    expect(pending).toEqual([
      expect.objectContaining({
        rawEmailPath,
        localPart: "alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "sender@example.com",
        rawEmailEncryptionMode: "none",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
        correlationId: "req-1",
      }),
    ]);
  });

  it("skips corrupt metadata files instead of aborting the whole scan", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);

    const dayDir = join(root, "2026-04-07");
    await mkdir(dayDir, { recursive: true });
    for (const [name, text] of Object.entries({
      broken: "{not json",
      null: "null",
      list: "[]",
      empty: "{}",
      partial: '{"rawEmailPath":"/raw/a.eml"}',
    })) {
      await writeFile(join(dayDir, `${name}.eml.pending.json`), text);
    }
    await writePendingRawEmailMeta(join(dayDir, "ok.eml"), {
      localPart: "alerts",
      envelopeFrom: null,
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
    });

    const pending = await listPendingRawEmails(root);

    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      rawEmailPath: join(dayDir, "ok.eml"),
      localPart: "alerts",
      envelopeFrom: null,
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
    });
  });

  it("encrypts attachment files at rest when local encryption is enabled", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 9).toString("base64"),
      masterKeyId: "test-key",
    });

    const storagePath = join(root, "attachment.bin");
    const plaintext = Buffer.from("secret attachment body");
    const metadata = await writeAttachment(storagePath, "att-1", plaintext);
    const onDisk = await readFile(storagePath);

    expect(metadata.encryptionMode).toBe("local-v1");
    expect(onDisk.equals(plaintext)).toBe(false);

    const opened = await openAttachmentStream({
      id: "att-1",
      storagePath,
      sizeBytes: plaintext.length,
      encryptionMode: metadata.encryptionMode,
      wrappedDek: metadata.wrappedDek,
      kekKeyId: metadata.kekKeyId,
    });
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) {
      if (Buffer.isBuffer(chunk)) {
        chunks.push(chunk);
      } else if (chunk instanceof Uint8Array) {
        chunks.push(Buffer.from(chunk));
      } else {
        throw new Error("unexpected stream chunk type");
      }
    }

    expect(opened.size).toBe(plaintext.length);
    expect(Buffer.concat(chunks)).toEqual(plaintext);
  });

  it("encrypts raw emails at rest and reads them back for retry/view flows", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 4).toString("base64"),
      masterKeyId: "raw-test-key",
    });

    const storagePath = join(root, "2026-04-07", "message.eml");
    const plaintext = Buffer.from("From: sender@example.com\r\n\r\nhello");
    const metadata = await writeRawEmail(storagePath, plaintext);
    const onDisk = await readFile(storagePath);

    expect(metadata.encryptionMode).toBe("local-v1");
    expect(onDisk.equals(plaintext)).toBe(false);
    await expect(
      readRawEmail(storagePath, {
        rawEmailEncryptionMode: metadata.encryptionMode,
        rawEmailWrappedDek: metadata.wrappedDek,
        rawEmailKekKeyId: metadata.kekKeyId,
      }),
    ).resolves.toEqual(plaintext);
  });

  it("rejects corrupted encrypted attachment files before exposing a download stream", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 12).toString("base64"),
      masterKeyId: "corrupt-att-key",
    });

    const storagePath = join(root, "corrupt-attachment.bin");
    const plaintext = Buffer.from("corrupt me");
    const metadata = await writeAttachment(storagePath, "att-corrupt", plaintext);
    const blob = await readFile(storagePath);
    blob[blob.length - 1] ^= 0xff;
    await writeFile(storagePath, blob);

    await expect(
      openAttachmentStream({
        id: "att-corrupt",
        storagePath,
        sizeBytes: plaintext.length,
        encryptionMode: metadata.encryptionMode,
        wrappedDek: metadata.wrappedDek,
        kekKeyId: metadata.kekKeyId,
      }),
    ).rejects.toThrow();
  });

  it("refuses to stream an attachment with an unknown encryption mode as plaintext", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 13).toString("base64"),
      masterKeyId: "unknown-mode-key",
    });

    const storagePath = join(root, "unknown-mode.bin");
    const metadata = await writeAttachment(storagePath, "att-unknown", Buffer.from("secret"));
    const attachment = {
      id: "att-unknown",
      storagePath,
      sizeBytes: 6,
      encryptionMode: "local-v2",
      wrappedDek: metadata.wrappedDek,
      kekKeyId: metadata.kekKeyId,
    };

    await expect(openAttachmentStream(attachment)).rejects.toThrow(
      "Unsupported attachment encryption mode: local-v2",
    );
    await expect(readAttachmentBytes(attachment)).rejects.toThrow(
      "Unsupported attachment encryption mode: local-v2",
    );
  });

  it("refuses to read a raw email with an unknown encryption mode", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    tempDirs.push(root);
    const storagePath = join(root, "message.eml");
    await writeFile(storagePath, "ciphertext-looking bytes");

    await expect(
      readRawEmail(storagePath, {
        rawEmailEncryptionMode: "aws-kms",
        rawEmailWrappedDek: null,
        rawEmailKekKeyId: null,
      }),
    ).rejects.toThrow("Unsupported raw email encryption mode: aws-kms");
  });

  it("keeps newly encrypted raw emails readable after moving them to a new storage root", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    const restoredRoot = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-restored-"));
    tempDirs.push(root, restoredRoot);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 5).toString("base64"),
      masterKeyId: "raw-restore-key",
    });

    const originalPath = join(root, "2026-04-07", "message.eml");
    const restoredPath = join(restoredRoot, "restored", "message.eml");
    const plaintext = Buffer.from("From: sender@example.com\r\n\r\nrestored");
    const metadata = await writeRawEmail(originalPath, plaintext);
    await mkdir(dirname(restoredPath), { recursive: true });
    await writeFile(restoredPath, await readFile(originalPath));

    await expect(
      readRawEmail(restoredPath, {
        rawEmailEncryptionMode: metadata.encryptionMode,
        rawEmailWrappedDek: metadata.wrappedDek,
        rawEmailKekKeyId: metadata.kekKeyId,
      }),
    ).resolves.toEqual(plaintext);
  });

  it("requires the original path for legacy encrypted raw emails", async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    const restoredRoot = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-restored-"));
    tempDirs.push(root, restoredRoot);
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 6).toString("base64"),
      masterKeyId: "legacy-raw-key",
    });

    const originalPath = join(root, "2026-04-07", "message.eml");
    const restoredPath = join(restoredRoot, "restored", "message.eml");
    const plaintext = Buffer.from("From: sender@example.com\r\n\r\nlegacy");
    const { blob, metadata } = await encryptBufferForStorage(
      plaintext,
      `raw-email:${originalPath}`,
    );
    await mkdir(dirname(originalPath), { recursive: true });
    await writeFile(originalPath, blob);
    await mkdir(dirname(restoredPath), { recursive: true });
    await writeFile(restoredPath, blob);

    await expect(
      readRawEmail(originalPath, {
        rawEmailEncryptionMode: metadata.encryptionMode,
        rawEmailWrappedDek: metadata.wrappedDek,
        rawEmailKekKeyId: metadata.kekKeyId,
      }),
    ).resolves.toEqual(plaintext);

    await expect(
      readRawEmail(restoredPath, {
        rawEmailEncryptionMode: metadata.encryptionMode,
        rawEmailWrappedDek: metadata.wrappedDek,
        rawEmailKekKeyId: metadata.kekKeyId,
      }),
    ).rejects.toThrow();
  });
});

it.skipIf(process.getuid?.() === 0)(
  "rejects when a plain attachment cannot be opened",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    try {
      const storagePath = join(root, "attachment.bin");
      await writeFile(storagePath, "x", { mode: 0o000 });
      await expect(
        openAttachmentStream({
          id: "att-plain",
          storagePath,
          sizeBytes: 1,
          encryptionMode: "none",
          wrappedDek: null,
          kekKeyId: null,
        }),
      ).rejects.toThrow("EACCES");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);

describe("openAttachmentStream temp files", () => {
  let savedTmpdir: string | undefined;
  let scratch: string;
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "email-to-telegram-disk-"));
    // os.tmpdir() reads TMPDIR on every call, so the decrypted copies land in
    // a directory only this test uses.
    scratch = join(root, "tmp");
    await mkdir(scratch);
    savedTmpdir = process.env["TMPDIR"];
    process.env["TMPDIR"] = scratch;
    configureStorageEncryption({
      mode: "local-v1",
      masterKey: Buffer.alloc(32, 21).toString("base64"),
      masterKeyId: "temp-files-key",
    });
  });

  afterEach(async () => {
    if (savedTmpdir === undefined) delete process.env["TMPDIR"];
    else process.env["TMPDIR"] = savedTmpdir;
    resetStorageEncryptionForTests();
    await rm(root, { recursive: true, force: true });
  });

  async function writeEncrypted(name: string, plaintext: Buffer) {
    const storagePath = join(root, name);
    const metadata = await writeAttachment(storagePath, name, plaintext);
    return {
      id: name,
      storagePath,
      sizeBytes: plaintext.length,
      encryptionMode: metadata.encryptionMode,
      wrappedDek: metadata.wrappedDek,
      kekKeyId: metadata.kekKeyId,
    };
  }

  it("leaves no temp dir behind when the ciphertext fails authentication", async () => {
    const attachment = await writeEncrypted("att-bad-tag", Buffer.from("corrupt me"));
    const blob = await readFile(attachment.storagePath);
    blob[blob.length - 1] ^= 0xff;
    await writeFile(attachment.storagePath, blob);

    await expect(openAttachmentStream(attachment)).rejects.toThrow();
    expect(await readdir(scratch)).toEqual([]);
  });

  it("leaves no temp dir behind and keeps the original error when the wrapped DEK is missing", async () => {
    const attachment = await writeEncrypted("att-no-dek", Buffer.from("no key"));

    await expect(openAttachmentStream({ ...attachment, wrappedDek: null })).rejects.toThrow(
      "Encrypted blob is missing wrapped DEK metadata",
    );
    expect(await readdir(scratch)).toEqual([]);
  });

  it("leaves no temp dir behind when the file and its metadata are missing", async () => {
    const attachment = {
      ...(await writeEncrypted("att-gone", Buffer.from("gone"))),
      wrappedDek: null,
    };
    await rm(attachment.storagePath);

    // The missing file comes first: its error must reach the caller.
    await expect(openAttachmentStream(attachment)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readdir(scratch)).toEqual([]);
  });

  it("removes the temp dir on dispose without the stream being read", async () => {
    const attachment = await writeEncrypted("att-dispose", Buffer.from("never read"));

    const opened = await openAttachmentStream(attachment);
    // An open still under way would fail once dispose() deletes the file.
    expect(opened.stream).toMatchObject({ pending: false });
    expect(await readdir(scratch)).toHaveLength(1);

    await opened.dispose?.();
    expect(opened.stream.destroyed).toBe(true);
    expect(await readdir(scratch)).toEqual([]);
    // A second call is a no-op.
    await expect(opened.dispose?.()).resolves.toBeUndefined();
  });

  it("removes the temp dir once the stream has been read to the end", async () => {
    const plaintext = Buffer.from("read me fully");
    const attachment = await writeEncrypted("att-read", plaintext);

    const opened = await openAttachmentStream(attachment);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk as Uint8Array));

    expect(Buffer.concat(chunks)).toEqual(plaintext);
    await vi.waitFor(async () => expect(await readdir(scratch)).toEqual([]));
  });
});

const ACCEPTED_FOR = { aliasId: "alias-1", ownerId: "7001" };

describe("crash count in pending raw email metadata", () => {
  let rawEmailPath: string;

  beforeEach(async () => {
    configureStorageEncryption({ mode: "none" });
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-crash-"));
    tempDirs.push(root);
    const dayDir = join(root, "2026-12-22");
    await mkdir(dayDir, { recursive: true });
    rawEmailPath = join(dayDir, "mail.eml");
    await writeFile(rawEmailPath, "raw");
    await writePendingRawEmailMeta(rawEmailPath, {
      localPart: "alerts",
      recipientDomain: "mail.example.com",
      envelopeFrom: "sender@example.com",
      rawEmailEncryptionMode: "local-v1",
      rawEmailWrappedDek: "wrapped",
      rawEmailKekKeyId: "kek-1",
      correlationId: "req-1",
      ...ACCEPTED_FOR,
    });
  });

  afterEach(async () => {
    resetStorageEncryptionForTests();
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function scan(): Promise<PendingRawEmailMeta> {
    const pending = await listPendingRawEmails(join(rawEmailPath, "../.."));
    expect(pending).toHaveLength(1);
    return pending[0];
  }

  it("is absent at first, survives a scan, and goes away on reset", async () => {
    const original = await scan();
    expect(original).toMatchObject(ACCEPTED_FOR);
    expect(original).not.toHaveProperty("crashCount");

    expect(await setPendingRawEmailCrashCount(rawEmailPath, 2)).toBe(true);
    expect(await scan()).toEqual({ ...original, crashCount: 2 });

    expect(await setPendingRawEmailCrashCount(rawEmailPath, 0)).toBe(true);
    expect(await scan()).toEqual(original);
  });

  it("is kept when a key rotation overwrites the metadata", async () => {
    await setPendingRawEmailCrashCount(rawEmailPath, 2);
    await overwritePendingRawEmailMeta({ ...(await scan()), rawEmailKekKeyId: "kek-2" });
    expect(await scan()).toMatchObject({
      rawEmailKekKeyId: "kek-2",
      crashCount: 2,
      ...ACCEPTED_FOR,
    });
  });

  it("keeps fields written since the caller's scan", async () => {
    await overwritePendingRawEmailMeta({ ...(await scan()), rawEmailKekKeyId: "kek-2" });
    await setPendingRawEmailCrashCount(rawEmailPath, 1);
    expect(await scan()).toMatchObject({ rawEmailKekKeyId: "kek-2", crashCount: 1 });
  });

  it("does not bring back metadata that is gone", async () => {
    await deletePendingRawEmailMeta(rawEmailPath);
    expect(await setPendingRawEmailCrashCount(rawEmailPath, 1)).toBe(false);
    expect(await listPendingRawEmails(join(rawEmailPath, "../.."))).toEqual([]);
  });

  it("leaves no metadata when the mail is discarded during a rewrite", async () => {
    // What a rewrite sees that read the metadata just before the discard.
    const stale = await scan();
    await discardPendingRawEmail(rawEmailPath);
    expect(await overwritePendingRawEmailMeta({ ...stale, crashCount: 1 })).toBe(false);
    expect(await listPendingRawEmails(join(rawEmailPath, "../.."))).toEqual([]);
  });
});

describe("discardPendingRawEmail", () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function pendingRawEmail(): Promise<{ dir: string; rawEmailPath: string }> {
    const root = await mkdtemp(join(tmpdir(), "email-to-telegram-discard-"));
    roots.push(root);
    const rawEmailPath = join(root, "2026-04-07", "message.eml");
    await writeRawEmail(rawEmailPath, Buffer.from("Subject: hi\r\n\r\nbody"));
    await writePendingRawEmailMeta(rawEmailPath, {
      localPart: "alerts",
      recipientDomain: null,
      envelopeFrom: null,
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
      correlationId: "req-1",
      ...ACCEPTED_FOR,
    });
    return { dir: dirname(rawEmailPath), rawEmailPath };
  }

  it("deletes the .eml and then its .pending.json", async () => {
    const { dir, rawEmailPath } = await pendingRawEmail();

    await discardPendingRawEmail(rawEmailPath);

    expect(await readdir(dir)).toEqual([]);
  });

  it("keeps the .pending.json when the .eml cannot be deleted", async () => {
    const { dir, rawEmailPath } = await pendingRawEmail();
    const [accepted] = await listPendingRawEmails(join(dir, ".."));
    // A non-empty directory at the .eml path: unlink fails with EISDIR/EPERM.
    await rm(rawEmailPath);
    await mkdir(rawEmailPath);
    await writeFile(join(rawEmailPath, "keep"), "x");

    const failure: unknown = await discardPendingRawEmail(rawEmailPath).catch(
      (err: unknown) => err,
    );
    expect(["EISDIR", "EPERM"]).toContain((failure as NodeJS.ErrnoException).code);

    // Recovery still finds the mail, marked so it only retries the discard
    // and never admits the rejected mail again.
    expect((await readdir(dir)).sort()).toEqual(["message.eml", "message.eml.pending.json"]);
    expect(await listPendingRawEmails(join(dir, ".."))).toEqual([
      { ...accepted, ...ACCEPTED_FOR, discardOnly: true },
    ]);

    // A second failed discard keeps the mark.
    await discardPendingRawEmail(rawEmailPath).catch(() => undefined);
    expect(await listPendingRawEmails(join(dir, ".."))).toEqual([
      expect.objectContaining({ rawEmailPath, discardOnly: true }),
    ]);
  });

  it("throws the unlink error when the .pending.json cannot be marked either", async () => {
    const { dir, rawEmailPath } = await pendingRawEmail();
    await rm(rawEmailPath);
    await mkdir(rawEmailPath);
    await writeFile(join(rawEmailPath, "keep"), "x");
    await rm(`${rawEmailPath}.pending.json`);

    const failure: unknown = await discardPendingRawEmail(rawEmailPath).catch(
      (err: unknown) => err,
    );

    expect(["EISDIR", "EPERM"]).toContain((failure as NodeJS.ErrnoException).code);
    expect(await readdir(dir)).toEqual(["message.eml"]);
  });

  it("deletes the .pending.json when the .eml is already gone", async () => {
    const { dir, rawEmailPath } = await pendingRawEmail();
    await rm(rawEmailPath);

    await discardPendingRawEmail(rawEmailPath);

    expect(await readdir(dir)).toEqual([]);
  });
});

describe("isMissingFileError", () => {
  it("is true only for ENOENT", () => {
    expect(isMissingFileError(Object.assign(new Error("gone"), { code: "ENOENT" }))).toBe(true);
    expect(isMissingFileError(Object.assign(new Error("io"), { code: "EIO" }))).toBe(false);
    expect(isMissingFileError(new Error("ENOENT"))).toBe(false);
    expect(isMissingFileError(null)).toBe(false);
    expect(isMissingFileError("ENOENT")).toBe(false);
  });
});
