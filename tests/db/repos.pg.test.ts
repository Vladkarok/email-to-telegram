/**
 * Real-Postgres behavioral tests for small DB repository queries and
 * uniqueness/ordering invariants (TEST_DATABASE_URL, see tests/helpers/pgTestDb.ts).
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { countActiveAliasesByUser } from "../../src/db/repos/aliases.js";
import { countAllowRulesByUser } from "../../src/db/repos/allowRules.js";
import { summarizeDeliveryBacklog } from "../../src/db/repos/deliveryLogs.js";
import {
  createDeliveryViewLink,
  findDeliveryViewLinkByTokenHash,
  markDeliveryViewLinkViewed,
} from "../../src/db/repos/deliveryViewLinks.js";
import {
  createHostedInboundBlock,
  findHostedInboundBlock,
} from "../../src/db/repos/hostedInboundBlocks.js";
import {
  reserveHostedOnboardingAttempt,
  reserveHostedRateLimitBucketsInTransaction,
} from "../../src/db/repos/hostedOnboardingAttempts.js";
import {
  createInboundDomain,
  ensureSharedInboundDomain,
  SharedInboundDomainUnavailableError,
} from "../../src/db/repos/inboundDomains.js";
import {
  createManualBillingEvent,
  findLatestManualBillingEventForUser,
  findManualBillingEventByUserAndPaymentReference,
  findOrCreateManualBillingEvent,
  listManualBillingEventsForUser,
} from "../../src/db/repos/manualBillingEvents.js";
import { countUsersEverDelivered, incrementUserUsageMonth } from "../../src/db/repos/usage.js";
import { findOrCreateUserById, upsertUser } from "../../src/db/repos/users.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";

describe.skipIf(!hasTestDatabase)("db repos (postgres)", () => {
  let testDb: PgTestDatabase;

  beforeAll(async () => {
    testDb = await createPgTestDatabase();
    await testDb.migrate();
  });

  afterAll(async () => {
    await testDb.drop();
  });

  beforeEach(async () => {
    await testDb.pool.query(
      `truncate delivery_view_links, delivery_logs, allow_rules, email_addresses,
                inbound_domains, hosted_inbound_blocks, hosted_onboarding_attempts,
                manual_billing_events, user_usage_months, chats, users cascade`,
    );
  });

  describe("quota count filters", () => {
    it("excludes soft-deleted aliases from both alias and allow-rule user counts", async () => {
      await testDb.db.insert(schema.users).values({ id: 101n, isAllowed: true });
      await testDb.db
        .insert(schema.chats)
        .values({ id: 101n, title: "DM", type: "private", isActive: true });
      const [domain] = await testDb.db
        .insert(schema.inboundDomains)
        .values({ domain: "mail.example.net", kind: "shared", status: "active" })
        .returning();

      const [active, paused, deleted] = await testDb.db
        .insert(schema.emailAddresses)
        .values([
          {
            localPart: "a",
            fullAddress: "a@mail.example.net",
            domainId: domain.id,
            chatId: 101n,
            createdBy: 101n,
            status: "active",
          },
          {
            localPart: "b",
            fullAddress: "b@mail.example.net",
            domainId: domain.id,
            chatId: 101n,
            createdBy: 101n,
            status: "paused",
          },
          {
            localPart: "c~del~12345678",
            fullAddress: "c~del~12345678@mail.example.net",
            domainId: domain.id,
            chatId: 101n,
            createdBy: 101n,
            status: "deleted",
          },
        ])
        .returning();

      await testDb.db.insert(schema.allowRules).values([
        { emailAddressId: active.id, matchType: "domain", matchValue: "one.example" },
        { emailAddressId: paused.id, matchType: "domain", matchValue: "two.example" },
        { emailAddressId: deleted.id, matchType: "domain", matchValue: "gone.example" },
      ]);

      expect(await countActiveAliasesByUser(testDb.db, 101n)).toBe(2);
      expect(await countAllowRulesByUser(testDb.db, 101n)).toBe(2);
    });
  });

  describe("deliveryViewLinks", () => {
    it("upserts a single active privacy link per delivery log, replacing token and clearing viewedAt", async () => {
      await testDb.db.insert(schema.users).values({ id: 201n, isAllowed: true });
      await testDb.db
        .insert(schema.chats)
        .values({ id: 201n, title: "DM", type: "private", isActive: true });
      const [domain] = await testDb.db
        .insert(schema.inboundDomains)
        .values({ domain: "mail.example.net", kind: "shared", status: "active" })
        .returning();
      const [alias] = await testDb.db
        .insert(schema.emailAddresses)
        .values({
          localPart: "priv",
          fullAddress: "priv@mail.example.net",
          domainId: domain.id,
          chatId: 201n,
          createdBy: 201n,
          status: "active",
        })
        .returning();
      const [log] = await testDb.db
        .insert(schema.deliveryLogs)
        .values({ emailAddressId: alias.id, userId: 201n, finalStatus: "delivered" })
        .returning();

      const firstExpiry = new Date("2027-01-01T00:00:00.000Z");
      await createDeliveryViewLink(testDb.db, log.id, "hash-1", firstExpiry);
      const first = await findDeliveryViewLinkByTokenHash(testDb.db, "hash-1");
      expect(first).not.toBeNull();

      // The first view stamps the link; repeats work for 10 minutes from it
      // and never move the stamp.
      const viewedAt = new Date("2026-01-01T00:00:00Z");
      const viewAfter = (ms: number): Promise<boolean> =>
        markDeliveryViewLinkViewed(testDb.db, first!.id, new Date(viewedAt.getTime() + ms));
      expect(await viewAfter(0)).toBe(true);
      expect(await viewAfter(6 * 60_000)).toBe(true);
      expect(await viewAfter(10 * 60_000 - 1)).toBe(true);
      expect(await viewAfter(10 * 60_000)).toBe(false);
      const viewed = await findDeliveryViewLinkByTokenHash(testDb.db, "hash-1");
      expect(viewed!.viewedAt).toEqual(viewedAt);

      const secondExpiry = new Date("2027-02-01T00:00:00.000Z");
      await createDeliveryViewLink(testDb.db, log.id, "hash-2", secondExpiry);

      expect(await findDeliveryViewLinkByTokenHash(testDb.db, "hash-1")).toBeNull();
      const reissued = await findDeliveryViewLinkByTokenHash(testDb.db, "hash-2");
      expect(reissued).not.toBeNull();
      expect(reissued!.expiresAt.toISOString()).toBe(secondExpiry.toISOString());
      expect(reissued!.viewedAt).toBeNull();
    });
  });

  describe("manualBillingEvents", () => {
    it("handles insert, same-user idempotent replay, cross-user payref conflict, and newest-first ordering", async () => {
      await testDb.db.insert(schema.users).values([
        { id: 301n, isAllowed: true },
        { id: 302n, isAllowed: true },
      ]);

      const base = {
        telegramUserId: 301n,
        planCode: "pro" as const,
        subscriptionStatus: "active" as const,
        paidThroughAt: new Date("2027-06-01T00:00:00.000Z"),
        paymentReference: "wise-2026-001",
        note: "initial",
        operatorSource: "cli" as const,
      };

      const first = await findOrCreateManualBillingEvent(testDb.db, base);
      expect(first.created).toBe(true);

      const sameUserReplay = await findOrCreateManualBillingEvent(testDb.db, {
        ...base,
        planCode: "team",
      });
      expect(sameUserReplay.created).toBe(false);
      expect(sameUserReplay.event.id).toBe(first.event.id);

      // Global payment_reference unique index blocks a second user; repo returns
      // the existing event so the caller sees telegramUserId mismatch.
      const crossUser = await findOrCreateManualBillingEvent(testDb.db, {
        ...base,
        telegramUserId: 302n,
      });
      expect(crossUser.created).toBe(false);
      expect(crossUser.event.telegramUserId).toBe(301n);

      expect(
        await findManualBillingEventByUserAndPaymentReference(testDb.db, 301n, "wise-2026-001"),
      ).toMatchObject({ id: first.event.id });
      expect(
        await findManualBillingEventByUserAndPaymentReference(testDb.db, 301n, "missing"),
      ).toBeNull();

      // Assign explicit timestamps on both events so descending order is deterministic.
      const second = await createManualBillingEvent(testDb.db, {
        ...base,
        paymentReference: "wise-2026-002",
        note: "renewal",
      });
      await testDb.db
        .update(schema.manualBillingEvents)
        .set({ createdAt: new Date("2026-04-01T00:00:00.000Z") })
        .where(eq(schema.manualBillingEvents.id, first.event.id));
      await testDb.db
        .update(schema.manualBillingEvents)
        .set({ createdAt: new Date("2026-05-01T00:00:00.000Z") })
        .where(eq(schema.manualBillingEvents.id, second.id));

      const listed = await listManualBillingEventsForUser(testDb.db, 301n);
      expect(listed.map((e) => e.id)).toEqual([second.id, first.event.id]);
      expect((await findLatestManualBillingEventForUser(testDb.db, 301n))?.id).toBe(second.id);
      expect(await findLatestManualBillingEventForUser(testDb.db, 302n)).toBeNull();
    });
  });

  describe("hostedInboundBlocks", () => {
    it("matches competing rows in precedence order: sender_email > sender_domain > recipient_domain > local_part", async () => {
      await createHostedInboundBlock(testDb.db, {
        blockType: "local_part",
        value: "Alerts",
        reason: "local",
      });
      await createHostedInboundBlock(testDb.db, {
        blockType: "recipient_domain",
        value: "Mail.Example.com",
        reason: "rcpt",
      });
      await createHostedInboundBlock(testDb.db, {
        blockType: "sender_domain",
        value: "Attacker.COM",
        reason: "sdom",
      });
      await createHostedInboundBlock(testDb.db, {
        blockType: "sender_email",
        value: "Spam@Attacker.COM",
        reason: "semail",
      });

      const exact = await findHostedInboundBlock(testDb.db, {
        localPart: "Alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "SPAM@attacker.com",
      });
      expect(exact?.blockType).toBe("sender_email");

      const domain = await findHostedInboundBlock(testDb.db, {
        localPart: "Alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "other@attacker.com",
      });
      expect(domain?.blockType).toBe("sender_domain");

      const rcpt = await findHostedInboundBlock(testDb.db, {
        localPart: "Alerts",
        recipientDomain: "mail.example.com",
        envelopeFrom: "clean@good.example",
      });
      expect(rcpt?.blockType).toBe("recipient_domain");

      const local = await findHostedInboundBlock(testDb.db, {
        localPart: "Alerts",
        recipientDomain: "clean.example",
        envelopeFrom: "clean@good.example",
      });
      expect(local?.blockType).toBe("local_part");

      const none = await findHostedInboundBlock(testDb.db, {
        localPart: "other",
        recipientDomain: "clean.example",
        envelopeFrom: "clean@good.example",
      });
      expect(none).toBeNull();
    });
  });

  describe("hostedOnboardingAttempts", () => {
    it("reserves global and per-user buckets atomically and writes nothing when either limit is hit", async () => {
      const now = new Date("2026-04-28T12:00:00.000Z");

      // Per-user limit = 1, global limit = 2
      expect(
        await reserveHostedOnboardingAttempt(testDb.db, 401n, now, {
          globalDaily: 2,
          perTelegramUserDaily: 1,
        }),
      ).toBe(true);

      // User 401 is now exhausted: refusal must not increment the global bucket.
      expect(
        await reserveHostedOnboardingAttempt(testDb.db, 401n, now, {
          globalDaily: 2,
          perTelegramUserDaily: 1,
        }),
      ).toBe(false);

      // User 402 still fits into the remaining global slot (proves global wasn't burned).
      expect(
        await reserveHostedOnboardingAttempt(testDb.db, 402n, now, {
          globalDaily: 2,
          perTelegramUserDaily: 1,
        }),
      ).toBe(true);

      // Global is now exhausted (2/2): user 403 must be refused without creating a row for 403.
      expect(
        await reserveHostedOnboardingAttempt(testDb.db, 403n, now, {
          globalDaily: 2,
          perTelegramUserDaily: 1,
        }),
      ).toBe(false);

      const rows = await testDb.db.select().from(schema.hostedOnboardingAttempts);
      expect(rows.find((r) => r.bucketKey === "403")).toBeUndefined();
      expect(rows.find((r) => r.bucketType === "global")?.attempts).toBe(2);
    });

    it("serializes concurrent multi-bucket reservations without oversubscribing", async () => {
      const results = await Promise.all([
        testDb.db.transaction((tx) =>
          reserveHostedRateLimitBucketsInTransaction(tx, "2026-04-28", [
            { bucketType: "z_bucket", bucketKey: "2", limit: 1 },
            { bucketType: "a_bucket", bucketKey: "1", limit: 1 },
          ]),
        ),
        testDb.db.transaction((tx) =>
          reserveHostedRateLimitBucketsInTransaction(tx, "2026-04-28", [
            { bucketType: "a_bucket", bucketKey: "1", limit: 1 },
            { bucketType: "z_bucket", bucketKey: "2", limit: 1 },
          ]),
        ),
      ]);

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(results.filter((r) => !r)).toHaveLength(1);
    });
  });

  describe("inboundDomains", () => {
    it("creates lowercase shared domains, reuses active ones, and rejects disabled or custom rows", async () => {
      const created = await ensureSharedInboundDomain(testDb.db, "Inbox.Example.COM");
      expect(created).toMatchObject({
        domain: "inbox.example.com",
        kind: "shared",
        status: "active",
      });

      const reused = await ensureSharedInboundDomain(testDb.db, "INBOX.example.com");
      expect(reused.id).toBe(created.id);

      await createInboundDomain(testDb.db, {
        domain: "disabled.example.com",
        kind: "shared",
        status: "disabled",
      });
      await expect(
        ensureSharedInboundDomain(testDb.db, "disabled.example.com"),
      ).rejects.toBeInstanceOf(SharedInboundDomainUnavailableError);

      await testDb.db.insert(schema.users).values({ id: 451n, isAllowed: true });
      await createInboundDomain(testDb.db, {
        domain: "custom.example.com",
        kind: "custom",
        status: "active",
        userId: 451n,
      });
      await expect(
        ensureSharedInboundDomain(testDb.db, "custom.example.com"),
      ).rejects.toBeInstanceOf(SharedInboundDomainUnavailableError);
    });
  });

  describe("usage", () => {
    it("countUsersEverDelivered counts distinct users with delivered_count > 0 across months", async () => {
      await testDb.db.insert(schema.users).values([
        { id: 501n, isAllowed: true },
        { id: 502n, isAllowed: true },
        { id: 503n, isAllowed: true },
      ]);

      // User 501 delivered across two months -> counts once.
      await incrementUserUsageMonth(testDb.db, {
        userId: 501n,
        month: "2026-04",
        deliveredCount: 2,
      });
      await incrementUserUsageMonth(testDb.db, {
        userId: 501n,
        month: "2026-05",
        deliveredCount: 1,
      });
      // User 502 has only rejections -> does not count.
      await incrementUserUsageMonth(testDb.db, {
        userId: 502n,
        month: "2026-04",
        rejectedCount: 3,
      });
      // User 503 delivered once -> counts once.
      await incrementUserUsageMonth(testDb.db, {
        userId: 503n,
        month: "2026-05",
        deliveredCount: 1,
      });

      expect(await countUsersEverDelivered(testDb.db)).toBe(2);
    });
  });

  describe("deliveryLogs backlog", () => {
    it("summarizes empty and non-final backlog counts with global oldest timestamp", async () => {
      expect(await summarizeDeliveryBacklog(testDb.db)).toEqual({
        counts: {},
        oldestReceivedAt: null,
      });

      await testDb.db.insert(schema.users).values({ id: 601n, isAllowed: true });
      await testDb.db
        .insert(schema.chats)
        .values({ id: 601n, title: "DM", type: "private", isActive: true });
      const [domain] = await testDb.db
        .insert(schema.inboundDomains)
        .values({ domain: "backlog.example.net", kind: "shared", status: "active" })
        .returning();
      const [alias] = await testDb.db
        .insert(schema.emailAddresses)
        .values({
          localPart: "b",
          fullAddress: "b@backlog.example.net",
          domainId: domain.id,
          chatId: 601n,
          createdBy: 601n,
          status: "active",
        })
        .returning();

      await testDb.db.insert(schema.deliveryLogs).values([
        // Terminal delivered log is older but must be excluded from backlog.
        {
          emailAddressId: alias.id,
          userId: 601n,
          finalStatus: "delivered",
          receivedAt: new Date("2026-10-06T07:00:00.000Z"),
        },
        {
          emailAddressId: alias.id,
          userId: 601n,
          finalStatus: "failed",
          receivedAt: new Date("2026-10-06T09:00:00.000Z"),
        },
        {
          emailAddressId: alias.id,
          userId: 601n,
          finalStatus: "failed",
          receivedAt: new Date("2026-10-06T09:15:00.000Z"),
        },
        {
          emailAddressId: alias.id,
          userId: 601n,
          finalStatus: "received",
          receivedAt: new Date("2026-10-06T08:30:00.000Z"),
        },
        {
          emailAddressId: alias.id,
          userId: 601n,
          finalStatus: "processing",
          receivedAt: new Date("2026-10-06T09:59:00.000Z"),
        },
      ]);

      const summary = await summarizeDeliveryBacklog(testDb.db);
      expect(summary.counts).toEqual({ failed: 2, received: 1, processing: 1 });
      expect(summary.oldestReceivedAt?.toISOString()).toBe("2026-10-06T08:30:00.000Z");
    });
  });

  describe("users", () => {
    it("creates default user, preserves existing rows, and normalizes locale on first contact", async () => {
      const created = await findOrCreateUserById(testDb.db, 701n);
      expect(created).toMatchObject({ id: 701n, username: null, isAllowed: false });

      await testDb.db
        .update(schema.users)
        .set({ username: "alice", isAllowed: true })
        .where(eq(schema.users.id, 701n));
      const existing = await findOrCreateUserById(testDb.db, 701n);
      expect(existing).toMatchObject({ id: 701n, username: "alice", isAllowed: true });

      const upserted = await upsertUser(testDb.db, {
        id: 702n,
        username: "oleh",
        locale: "uk-UA",
      });
      expect(upserted).toMatchObject({
        id: 702n,
        username: "oleh",
        locale: "uk",
        isAllowed: false,
      });
    });
  });
});
