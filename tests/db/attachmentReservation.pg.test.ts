/**
 * The storage reserved for attachments that are never stored
 * (src/storage/attachmentReservation.ts), against a real Postgres
 * (TEST_DATABASE_URL): every way a log can close before its preparation gives
 * the bytes back once, and a prepared log's rows keep theirs.
 */
import { existsSync } from "fs";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "fs/promises";
import { tmpdir } from "os";
import { join } from "path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import { eq } from "drizzle-orm";
import { markBotHealthy } from "../../src/telegram/health.js";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import {
  readDeliveryLog,
  seedDeliveryLog,
  seedOwnerAndAlias,
} from "../helpers/deliveryFixtures.js";
import { runRetryWorker } from "../../src/email/retry.js";
import { runCleanup } from "../../src/storage/cleanup.js";
import {
  closeDeliveryLogPermanentlyFailed,
  resetDeliveryLogAfterError,
} from "../../src/db/repos/deliveryLogs.js";
import { releaseUnpreparedAttachments } from "../../src/storage/attachmentReservation.js";

const OWNER = 7301n;
const OLD = new Date(Date.now() - 60 * 24 * 60 * 60 * 1000);

describe.skipIf(!hasTestDatabase)("attachment reservation on real Postgres", () => {
  let t: PgTestDatabase;
  let alias: schema.EmailAddress;
  let root: string;
  let attachmentDir: string;

  beforeAll(async () => {
    markBotHealthy();
    t = await createPgTestDatabase();
    await t.migrate();
  });

  afterAll(async () => {
    await t?.drop();
  });

  beforeEach(async () => {
    alias = await seedOwnerAndAlias(t.db, { owner: OWNER });
    // Another mail's attachments hold the other 100 bytes.
    await t.db
      .insert(schema.userStorageUsage)
      .values({ userId: OWNER, rawEmailBytes: 0n, attachmentBytes: 103n });
    root = await mkdtemp(join(tmpdir(), "reservation-"));
    attachmentDir = join(root, "attachments");
    return () => rm(root, { recursive: true, force: true });
  });

  const seed = (values: Partial<schema.NewDeliveryLog> = {}): Promise<schema.DeliveryLog> =>
    seedDeliveryLog(t.db, alias, {
      finalStatus: "received",
      reservedAttachmentBytes: 3n,
      hasAttachments: true,
      receivedAt: OLD,
      rawEmailEncryptionMode: "none",
      rawEmailPath: join(root, "raw", "mail.eml"),
      ...values,
    });

  async function chargedBytes(): Promise<bigint | undefined> {
    const [row] = await t.db
      .select()
      .from(schema.userStorageUsage)
      .where(eq(schema.userStorageUsage.userId, OWNER));
    return row?.attachmentBytes;
  }

  const retry = (): Promise<void> =>
    runRetryWorker(t.db, { sendMessage: vi.fn() } as unknown as Api, {
      settings: {
        publicBaseUrl: "https://mail.example.com",
        attachmentDir,
        attachmentTtlHours: 336,
        rawEmailTtlHours: 336,
        telegramRichMessagesEnabled: true,
      },
    });
  const cleanup = (): Promise<void> =>
    runCleanup(t.db, {
      attachmentDir,
      rawEmailDir: join(root, "raw"),
      attachmentTtlHours: 336,
      rawEmailTtlHours: 336,
      deliveryLogRetentionDays: 30,
    });

  async function leaveFile(logId: string): Promise<string> {
    const dir = join(attachmentDir, logId);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "left-by-a-rollback.bin"), "abc");
    return dir;
  }

  it("is given back by cleanup's raw-expiry close, with files a rollback left", async () => {
    const log = await seed();
    const dir = await leaveFile(log.id);

    await cleanup();

    expect(await chargedBytes()).toBe(100n);
    expect(existsSync(dir)).toBe(false);
    await cleanup();
    expect(await chargedBytes()).toBe(100n);
  });

  it("is given back by a retry whose raw email cleanup just deleted", async () => {
    const log = await seed();

    await retry();

    expect((await readDeliveryLog(t.db, log.id)).finalStatus).toBe("permanently_failed");
    expect(await chargedBytes()).toBe(100n);
    await cleanup();
    expect(await chargedBytes()).toBe(100n);
  });

  it("is given back by a retry whose alias is paused", async () => {
    await t.db.update(schema.emailAddresses).set({ status: "paused" });
    await seed();
    await retry();
    expect(await chargedBytes()).toBe(100n);
  });

  it("stays charged for a prepared log: its rows own the bytes", async () => {
    const log = await seed({ processingStartedAt: OLD });
    const dir = await leaveFile(log.id);

    await retry();

    expect((await readDeliveryLog(t.db, log.id)).finalStatus).toBe("permanently_failed");
    expect(await chargedBytes()).toBe(103n);
    expect(existsSync(dir)).toBe(true);
  });

  it("is given back once when an error follows the close", async () => {
    const { id } = await seed();
    const close = (): Promise<boolean> =>
      t.db.transaction(async (tx) => {
        const closed = await closeDeliveryLogPermanentlyFailed(tx, id);
        if (closed) await releaseUnpreparedAttachments(tx, id, attachmentDir);
        return closed;
      });

    expect(await close()).toBe(true);
    // As after a lost answer to the commit above: the log stays closed.
    await resetDeliveryLogAfterError(t.db, id);
    expect(await close()).toBe(false);

    expect(await chargedBytes()).toBe(100n);
  });

  it("waits for a leftover directory it cannot remove, without holding up other mail", async () => {
    const log = await seed();
    const dir = await leaveFile(log.id);
    const other = await seed({ reservedAttachmentBytes: 0n });
    await chmod(dir, 0o500);
    try {
      await cleanup();
    } finally {
      await chmod(dir, 0o700);
    }
    expect((await readDeliveryLog(t.db, other.id)).finalStatus).toBe("permanently_failed");
    expect((await readDeliveryLog(t.db, log.id)).finalStatus).toBe("received");
    expect(await chargedBytes()).toBe(103n);

    await cleanup();
    expect((await readDeliveryLog(t.db, log.id)).finalStatus).toBe("permanently_failed");
    expect(await chargedBytes()).toBe(100n);
    expect(existsSync(dir)).toBe(false);
  });

  it("needs no usage row", async () => {
    await t.db.delete(schema.userStorageUsage);
    const log = await seed();
    await retry();
    expect((await readDeliveryLog(t.db, log.id)).finalStatus).toBe("permanently_failed");
    expect(await chargedBytes()).toBeUndefined();
  });
});
