/**
 * Real-Postgres + real-filesystem tests for `runCleanup`
 * (TEST_DATABASE_URL, see tests/helpers/pgTestDb.ts).
 */
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { runCleanup, type CleanupConfig } from "../../src/storage/cleanup.js";
import { metricsRegistry, resetMetricsForTests } from "../../src/observability/metrics.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";

const DAY_MS = 24 * 60 * 60 * 1000;

describe.skipIf(!hasTestDatabase)("runCleanup (postgres + real disk)", () => {
  let testDb: PgTestDatabase;
  let rootDir: string;
  let attachmentDir: string;
  let rawEmailDir: string;
  let domainId: string;

  beforeAll(async () => {
    testDb = await createPgTestDatabase();
    await testDb.migrate();
  });

  afterAll(async () => {
    await testDb.drop();
  });

  beforeEach(async () => {
    resetMetricsForTests();
    await testDb.pool.query(
      `truncate attachment_links, attachments, delivery_view_links, delivery_attempts,
                delivery_logs, sender_rejection_notices, alias_activation,
                user_quota_notifications, user_storage_usage, user_usage_months,
                email_addresses, inbound_domains, chats, users cascade`,
    );
    rootDir = await mkdtemp(join(tmpdir(), "etg-cleanup-pg-"));
    attachmentDir = join(rootDir, "attachments");
    rawEmailDir = join(rootDir, "raw");
    await mkdir(attachmentDir, { recursive: true });
    await mkdir(rawEmailDir, { recursive: true });

    const [domain] = await testDb.db
      .insert(schema.inboundDomains)
      .values({ domain: "cleanup.example.net", kind: "shared", status: "active" })
      .returning();
    domainId = domain.id;
  });

  afterEach(async () => {
    if (rootDir) await rm(rootDir, { recursive: true, force: true });
  });

  function baseConfig(overrides: Partial<CleanupConfig> = {}): CleanupConfig {
    return {
      attachmentDir,
      rawEmailDir,
      attachmentTtlHours: 336,
      rawEmailTtlHours: 336,
      deliveryLogRetentionDays: 30,
      ...overrides,
    };
  }

  async function seedOwnerAndAlias(
    userId: bigint,
    localPart: string,
    userOverrides: Partial<typeof schema.users.$inferInsert> = {},
  ) {
    await testDb.db.insert(schema.users).values({
      id: userId,
      isAllowed: true,
      ...userOverrides,
    });
    await testDb.db
      .insert(schema.chats)
      .values({ id: userId, title: `User ${userId}`, type: "private", isActive: true });
    const [alias] = await testDb.db
      .insert(schema.emailAddresses)
      .values({
        localPart,
        fullAddress: `${localPart}@cleanup.example.net`,
        domainId,
        chatId: userId,
        createdBy: userId,
        status: "active",
      })
      .returning();
    return alias;
  }

  async function lostAtCleanup(): Promise<number> {
    const metric = await metricsRegistry
      .getSingleMetric("email_to_telegram_deliveries_lost_total")
      ?.get();
    return (metric?.values ?? [])
      .filter((v) => v.labels["stage"] === "cleanup")
      .reduce((sum, v) => sum + v.value, 0);
  }

  it("handles empty DB and missing storage directories without throwing", async () => {
    await expect(
      runCleanup(
        testDb.db,
        baseConfig({
          attachmentDir: join(rootDir, "missing-att"),
          rawEmailDir: join(rootDir, "missing-raw"),
        }),
      ),
    ).resolves.toBeUndefined();
  });

  it("deletes expired attachment & raw files on disk, decrements storage, and removes empty expired dirs", async () => {
    const alias = await seedOwnerAndAlias(1001n, "files");
    const oldDate = new Date(Date.now() - 40 * DAY_MS);

    const oldAttDir = join(attachmentDir, "old-log");
    const oldRawDir = join(rawEmailDir, "2025-01-01");
    const emptyOldRawDir = join(rawEmailDir, "2024-12-01");
    await mkdir(oldAttDir, { recursive: true });
    await mkdir(oldRawDir, { recursive: true });
    await mkdir(emptyOldRawDir, { recursive: true });
    const attPath = join(oldAttDir, "doc.pdf");
    const rawPath = join(oldRawDir, "mail.eml");
    await writeFile(attPath, "pdf-bytes");
    await writeFile(rawPath, "raw-bytes");

    await testDb.db.insert(schema.userStorageUsage).values({
      userId: 1001n,
      rawEmailBytes: 200n,
      attachmentBytes: 150n,
    });
    const [log] = await testDb.db
      .insert(schema.deliveryLogs)
      .values({
        emailAddressId: alias.id,
        userId: 1001n,
        finalStatus: "delivered",
        rawEmailPath: rawPath,
        rawSizeBytes: 80,
        rawEmailEncryptionMode: "aes-256-gcm",
        rawEmailWrappedDek: "dek",
        rawEmailKekKeyId: "k1",
        rawEmailEncryptedAt: oldDate,
        receivedAt: oldDate,
        createdAt: new Date(Date.now() - 2 * DAY_MS), // keep log itself so we can inspect cleared columns
      })
      .returning();
    await testDb.db.insert(schema.attachments).values({
      deliveryLogId: log.id,
      originalFilename: "doc.pdf",
      sizeBytes: 50,
      storagePath: attPath,
      createdAt: oldDate,
    });

    // Backdate already-empty directory so cleanOrphanedDirs removes it on real disk
    // (unlinking files inside oldAttDir/oldRawDir updates their directory mtime to now).
    await utimes(emptyOldRawDir, oldDate, oldDate);

    await runCleanup(testDb.db, baseConfig());

    expect(existsSync(attPath)).toBe(false);
    expect(existsSync(rawPath)).toBe(false);
    expect(existsSync(emptyOldRawDir)).toBe(false);

    expect(await testDb.db.select().from(schema.attachments)).toHaveLength(0);
    const [updatedLog] = await testDb.db
      .select()
      .from(schema.deliveryLogs)
      .where(eq(schema.deliveryLogs.id, log.id));
    expect(updatedLog).toMatchObject({
      finalStatus: "delivered",
      rawEmailPath: null,
      rawEmailEncryptionMode: "none",
      rawEmailWrappedDek: null,
      rawEmailKekKeyId: null,
      rawEmailEncryptedAt: null,
    });

    const [usage] = await testDb.db
      .select()
      .from(schema.userStorageUsage)
      .where(eq(schema.userStorageUsage.userId, 1001n));
    expect(usage).toMatchObject({ rawEmailBytes: 120n, attachmentBytes: 100n });
    expect(await lostAtCleanup()).toBe(0);
  });

  it("closes undelivered logs on raw expiry with loss + refund, while leaving retrying and delivered logs alone", async () => {
    const alias = await seedOwnerAndAlias(1002n, "expiry");
    const oldDate = new Date("2026-04-10T10:00:00.000Z");

    const failedPath = join(rawEmailDir, "failed.eml");
    const retryingPath = join(rawEmailDir, "retrying.eml");
    await writeFile(failedPath, "failed");
    await writeFile(retryingPath, "retrying");

    await testDb.db.insert(schema.userUsageMonths).values({
      userId: 1002n,
      month: "2026-04",
      deliveredCount: 3,
    });
    await testDb.db.insert(schema.userStorageUsage).values({
      userId: 1002n,
      rawEmailBytes: 100n,
      attachmentBytes: 0n,
    });

    const [failedLog, retryingLog] = await testDb.db
      .insert(schema.deliveryLogs)
      .values([
        {
          emailAddressId: alias.id,
          userId: 1002n,
          finalStatus: "failed",
          rawEmailPath: failedPath,
          rawSizeBytes: 40,
          receivedAt: oldDate,
          createdAt: new Date(Date.now() - DAY_MS),
        },
        {
          emailAddressId: alias.id,
          userId: 1002n,
          finalStatus: "retrying",
          rawEmailPath: retryingPath,
          rawSizeBytes: 60,
          receivedAt: oldDate,
          createdAt: new Date(Date.now() - DAY_MS),
        },
      ])
      .returning();

    await runCleanup(testDb.db, baseConfig());

    expect(existsSync(failedPath)).toBe(false);
    expect(existsSync(retryingPath)).toBe(true);

    const [afterFailed] = await testDb.db
      .select()
      .from(schema.deliveryLogs)
      .where(eq(schema.deliveryLogs.id, failedLog.id));
    expect(afterFailed.finalStatus).toBe("permanently_failed");
    expect(afterFailed.rawEmailPath).toBeNull();

    const [afterRetrying] = await testDb.db
      .select()
      .from(schema.deliveryLogs)
      .where(eq(schema.deliveryLogs.id, retryingLog.id));
    expect(afterRetrying.finalStatus).toBe("retrying");
    expect(afterRetrying.rawEmailPath).toBe(retryingPath);

    expect(await lostAtCleanup()).toBe(1);
    const [monthly] = await testDb.db
      .select()
      .from(schema.userUsageMonths)
      .where(eq(schema.userUsageMonths.userId, 1002n));
    expect(monthly.deliveredCount).toBe(2);
  });

  it("applies effective plan retention (free vs active paid vs inactive paid) for files and delivery logs", async () => {
    const freeAlias = await seedOwnerAndAlias(2001n, "free", {
      planCode: "free",
      subscriptionStatus: "free",
    });
    const inactivePaidAlias = await seedOwnerAndAlias(2002n, "canceled", {
      planCode: "pro",
      subscriptionStatus: "canceled",
    });
    const activePaidAlias = await seedOwnerAndAlias(2003n, "pro", {
      planCode: "pro",
      subscriptionStatus: "active",
    });

    // 10 days old: past free's 7-day retention, inside pro's 90-day retention.
    const tenDaysAgo = new Date(Date.now() - 10 * DAY_MS);
    const freeRaw = join(rawEmailDir, "free.eml");
    const canceledRaw = join(rawEmailDir, "canceled.eml");
    const paidRaw = join(rawEmailDir, "paid.eml");
    await writeFile(freeRaw, "free");
    await writeFile(canceledRaw, "canceled");
    await writeFile(paidRaw, "paid");

    await testDb.db.insert(schema.deliveryLogs).values([
      {
        emailAddressId: freeAlias.id,
        userId: 2001n,
        finalStatus: "delivered",
        rawEmailPath: freeRaw,
        receivedAt: tenDaysAgo,
        createdAt: tenDaysAgo,
      },
      {
        emailAddressId: inactivePaidAlias.id,
        userId: 2002n,
        finalStatus: "delivered",
        rawEmailPath: canceledRaw,
        receivedAt: tenDaysAgo,
        createdAt: tenDaysAgo,
      },
      {
        emailAddressId: activePaidAlias.id,
        userId: 2003n,
        finalStatus: "delivered",
        rawEmailPath: paidRaw,
        receivedAt: tenDaysAgo,
        createdAt: tenDaysAgo,
      },
    ]);

    // Global TTL is 365d for raw, 3d for logs — paid user must keep both raw and log!
    await runCleanup(
      testDb.db,
      baseConfig({
        attachmentTtlHours: 24 * 365,
        rawEmailTtlHours: 24 * 365,
        deliveryLogRetentionDays: 3,
      }),
    );

    expect(existsSync(freeRaw)).toBe(false);
    expect(existsSync(canceledRaw)).toBe(false);
    expect(existsSync(paidRaw)).toBe(true);

    const remainingLogs = await testDb.db.select().from(schema.deliveryLogs);
    expect(remainingLogs.map((l) => l.userId)).toEqual([2003n]);
  });

  it("purges old delivery logs only when raw path is cleared and no attachment rows remain", async () => {
    const alias = await seedOwnerAndAlias(3001n, "purge");
    const veryOld = new Date(Date.now() - 60 * DAY_MS);
    const fresh = new Date(Date.now() - DAY_MS);

    const keptRaw = join(rawEmailDir, "kept.eml");
    const keptAtt = join(attachmentDir, "kept.bin");
    await writeFile(keptRaw, "kept");
    await writeFile(keptAtt, "att");

    const [purgeable, withRaw, withAttachment] = await testDb.db
      .insert(schema.deliveryLogs)
      .values([
        {
          emailAddressId: alias.id,
          userId: 3001n,
          finalStatus: "delivered",
          rawEmailPath: null,
          receivedAt: veryOld,
          createdAt: veryOld,
        },
        {
          emailAddressId: alias.id,
          userId: 3001n,
          finalStatus: "delivered",
          rawEmailPath: keptRaw,
          receivedAt: fresh, // raw not expired yet
          createdAt: veryOld,
        },
        {
          emailAddressId: alias.id,
          userId: 3001n,
          finalStatus: "delivered",
          rawEmailPath: null,
          receivedAt: veryOld,
          createdAt: veryOld,
        },
      ])
      .returning();

    await testDb.db.insert(schema.attachments).values({
      deliveryLogId: withAttachment.id,
      originalFilename: "kept.bin",
      storagePath: keptAtt,
      createdAt: fresh, // attachment not expired yet
    });

    await runCleanup(testDb.db, baseConfig());

    const remainingIds = (await testDb.db.select().from(schema.deliveryLogs)).map((l) => l.id);
    expect(remainingIds).not.toContain(purgeable.id);
    expect(remainingIds).toContain(withRaw.id);
    expect(remainingIds).toContain(withAttachment.id);
  });

  it("reconciles working-alias markers before purging old logs and sweeps expired links, tombstones, and notices", async () => {
    const alias = await seedOwnerAndAlias(4001n, "working");
    const veryOld = new Date(Date.now() - 120 * DAY_MS);
    const expired = new Date(Date.now() - 2 * DAY_MS);
    const future = new Date(Date.now() + 2 * DAY_MS);

    // Working alias has an old succeeded attempt but no marker yet.
    const [oldLog] = await testDb.db
      .insert(schema.deliveryLogs)
      .values({
        emailAddressId: alias.id,
        userId: 4001n,
        finalStatus: "delivered",
        receivedAt: veryOld,
        createdAt: veryOld,
      })
      .returning();
    await testDb.db.insert(schema.deliveryAttempts).values({
      deliveryLogId: oldLog.id,
      attemptNo: 1,
      status: "succeeded",
      targetChatId: 4001n,
    });

    // Fresh log to hold expired + live view/attachment links.
    const [freshLog] = await testDb.db
      .insert(schema.deliveryLogs)
      .values({ emailAddressId: alias.id, userId: 4001n, finalStatus: "delivered" })
      .returning();
    const [att] = await testDb.db
      .insert(schema.attachments)
      .values({ deliveryLogId: freshLog.id, storagePath: join(attachmentDir, "x.bin") })
      .returning();
    await testDb.db.insert(schema.deliveryViewLinks).values({
      deliveryLogId: freshLog.id,
      tokenHash: "expired-view",
      expiresAt: expired,
    });
    await testDb.db.insert(schema.attachmentLinks).values([
      { attachmentId: att.id, tokenHash: "expired-dl", expiresAt: expired },
      { attachmentId: att.id, tokenHash: "live-dl", expiresAt: future },
    ]);

    // Old unreferenced tombstone should be purged; referenced tombstone must stay.
    const [unreferencedTombstone, referencedTombstone] = await testDb.db
      .insert(schema.emailAddresses)
      .values([
        {
          localPart: "old~del~11111111",
          fullAddress: "old~del~11111111@cleanup.example.net",
          domainId,
          chatId: 4001n,
          createdBy: 4001n,
          status: "deleted",
          updatedAt: veryOld,
        },
        {
          localPart: "ref~del~22222222",
          fullAddress: "ref~del~22222222@cleanup.example.net",
          domainId,
          chatId: 4001n,
          createdBy: 4001n,
          status: "deleted",
          updatedAt: veryOld,
        },
      ])
      .returning();
    await testDb.db.insert(schema.deliveryLogs).values({
      emailAddressId: referencedTombstone.id,
      userId: 4001n,
      finalStatus: "delivered",
    });

    // Old quota notification + expired activation token + old sender rejection notice.
    await testDb.db.insert(schema.userQuotaNotifications).values({
      userId: 4001n,
      month: "2025-01",
      reason: "monthly_email_limit",
      sentAt: veryOld,
    });
    await testDb.db.insert(schema.aliasActivation).values({
      aliasId: alias.id,
      claimsUsed: 1,
      token: "expired-token",
      domain: "bounced.example",
      expiresAt: expired,
    });
    await testDb.db.insert(schema.senderRejectionNotices).values({
      aliasId: alias.id,
      userId: 4001n,
      domainHash: "old-hash",
      sentAt: new Date(Date.now() - 10 * DAY_MS),
    });

    await runCleanup(testDb.db, baseConfig());

    // Old log was purged, AND the marker was reconciled before the log disappeared.
    const [marker] = await testDb.db
      .select()
      .from(schema.aliasActivation)
      .where(eq(schema.aliasActivation.aliasId, alias.id));
    expect(marker.firstDeliveredAt).not.toBeNull();
    expect(marker.token).toBeNull();
    expect(marker.domain).toBeNull();

    expect(await testDb.db.select().from(schema.deliveryViewLinks)).toHaveLength(0);
    expect((await testDb.db.select().from(schema.attachmentLinks)).map((l) => l.tokenHash)).toEqual(
      ["live-dl"],
    );
    const aliasIds = (await testDb.db.select().from(schema.emailAddresses)).map((a) => a.id);
    expect(aliasIds).not.toContain(unreferencedTombstone.id);
    expect(aliasIds).toContain(referencedTombstone.id);
    expect(await testDb.db.select().from(schema.userQuotaNotifications)).toHaveLength(0);
    expect(await testDb.db.select().from(schema.senderRejectionNotices)).toHaveLength(0);
  });
});
