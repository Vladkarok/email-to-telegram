/**
 * Real-Postgres tests for version-CAS alias routing mutations and audit
 * atomicity (TEST_DATABASE_URL, see tests/helpers/pgTestDb.ts).
 */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "../../src/db/schema.js";
import {
  insertAliasMoveEvent,
  lockOrder,
  moveAliasWithCas,
  pauseDeadRouteWithCas,
  setAliasTopicWithCas,
  softDeleteAliasWithCas,
} from "../../src/db/repos/aliasRouting.js";
import { isFirstMailWindowOpen, openFirstMailWindow } from "../../src/db/repos/aliasActivation.js";
import {
  createPgTestDatabase,
  hasTestDatabase,
  waitForAdvisoryLockWaiters,
  type PgTestDatabase,
} from "../helpers/pgTestDb.js";

const OWNER = 7001n;
const ACTOR = 3001n;
const CHAT_A = -100100n;
const CHAT_B = -100200n;
const CHAT_C = -100300n;

describe("lockOrder", () => {
  it("deduplicates, drops nulls, and sorts ascending", () => {
    expect(lockOrder(OWNER, ACTOR, OWNER, null)).toEqual([ACTOR, OWNER]);
  });
});

describe.skipIf(!hasTestDatabase)("aliasRouting version-CAS (postgres)", () => {
  let testDb: PgTestDatabase;
  let aliasId: string;
  let siblingAliasId: string;

  beforeAll(async () => {
    testDb = await createPgTestDatabase();
    await testDb.migrate();
  });

  afterAll(async () => {
    await testDb.drop();
  });

  beforeEach(async () => {
    await testDb.pool.query(
      "truncate alias_move_events, email_addresses, inbound_domains, chats, users cascade",
    );
    await testDb.db.insert(schema.users).values([
      { id: OWNER, isAllowed: true },
      { id: ACTOR, isAllowed: true },
    ]);
    await testDb.db.insert(schema.chats).values([
      { id: CHAT_A, title: "Chat A", type: "supergroup", isActive: true },
      { id: CHAT_B, title: "Chat B", type: "supergroup", isActive: true },
      { id: CHAT_C, title: "Chat C", type: "supergroup", isActive: true },
    ]);
    const [domain] = await testDb.db
      .insert(schema.inboundDomains)
      .values({ domain: "mail.example.net", kind: "shared", status: "active" })
      .returning();
    const [alias, sibling] = await testDb.db
      .insert(schema.emailAddresses)
      .values([
        {
          localPart: "alerts",
          fullAddress: "alerts@mail.example.net",
          domainId: domain.id,
          chatId: CHAT_A,
          messageThreadId: 42n,
          createdBy: OWNER,
          status: "active",
        },
        {
          localPart: "sibling",
          fullAddress: "sibling@mail.example.net",
          domainId: domain.id,
          chatId: CHAT_A,
          messageThreadId: 7n,
          createdBy: OWNER,
          status: "active",
        },
      ])
      .returning();
    aliasId = alias.id;
    siblingAliasId = sibling.id;
  });

  const moveParams = (expectedVersion: number, newChatId: bigint, overrides = {}) => ({
    aliasId,
    expectedVersion,
    newChatId,
    oldChatId: CHAT_A,
    oldThreadId: 42n,
    actorId: OWNER,
    aliasOwnerId: OWNER,
    authzPath: "admin" as const,
    ...overrides,
  });

  async function aliasById(id: string) {
    const [row] = await testDb.db
      .select()
      .from(schema.emailAddresses)
      .where(eq(schema.emailAddresses.id, id));
    return row;
  }

  async function currentAlias() {
    return aliasById(aliasId);
  }

  async function auditRows() {
    return testDb.db
      .select()
      .from(schema.aliasMoveEvents)
      .where(eq(schema.aliasMoveEvents.aliasId, aliasId));
  }

  it("moves chat, clears forum topic, bumps version, and writes audit atomically", async () => {
    const opId = randomUUID();
    const res = await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B, { operationId: opId }));

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.alias.chatId).toBe(CHAT_B);
    expect(res.alias.messageThreadId).toBeNull();
    expect(res.alias.routingVersion).toBe(1);

    const events = await auditRows();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      operationId: opId,
      aliasId,
      aliasOwnerId: OWNER,
      actorId: OWNER,
      authzPath: "admin",
      oldChatId: CHAT_A,
      oldThreadId: 42n,
      newChatId: CHAT_B,
      newThreadId: null,
      outcome: "succeeded",
    });

    // Sibling alias at the same initial routing_version must stay untouched.
    expect(await aliasById(siblingAliasId)).toMatchObject({
      chatId: CHAT_A,
      messageThreadId: 7n,
      routingVersion: 0,
      status: "active",
    });
  });

  it("counts the wait for a first mail from its statement, not its transaction", async () => {
    await testDb.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_sleep(0.1)`);
      await openFirstMailWindow(tx, { id: aliasId, chatId: CHAT_A, routingVersion: 0 });
      const { rows } = await tx.execute(sql`
        select accept_first_until >= now() + interval '15 minutes 100 milliseconds' as full
        from alias_activation
      `);
      expect(rows).toEqual([{ full: true }]);
    });
  });

  it("ends the wait for a first mail on a move", async () => {
    const alias = { id: aliasId, chatId: CHAT_A, routingVersion: 0 };
    expect(await openFirstMailWindow(testDb.db, alias)).toBe(true);

    expect((await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B))).ok).toBe(true);

    expect(await isFirstMailWindowOpen(testDb.db, aliasId)).toBe(false);
  });

  it("rolls back the routing update when the audit insert fails", async () => {
    // Violate chk_alias_move_events_authz_path inside the same transaction.
    await expect(
      moveAliasWithCas(testDb.db, {
        ...moveParams(0, CHAT_B),
        authzPath: "bogus" as "admin",
      }),
    ).rejects.toThrow();

    const row = await currentAlias();
    expect(row.chatId).toBe(CHAT_A);
    expect(row.messageThreadId).toBe(42n);
    expect(row.routingVersion).toBe(0);
    expect(await auditRows()).toHaveLength(0);
  });

  it("concurrent move vs move on the same version: exactly one wins and writes one audit row", async () => {
    const [a, b] = await Promise.all([
      moveAliasWithCas(testDb.db, moveParams(0, CHAT_B)),
      moveAliasWithCas(testDb.db, moveParams(0, CHAT_C)),
    ]);

    const winners = [a, b].filter((r) => r.ok);
    const losers = [a, b].filter((r) => !r.ok);
    expect(winners).toHaveLength(1);
    expect(losers).toEqual([{ ok: false, reason: "version_conflict" }]);
    expect(await auditRows()).toHaveLength(1);

    const row = await currentAlias();
    expect(row.routingVersion).toBe(1);
    expect([CHAT_B, CHAT_C]).toContain(row.chatId);
  });

  it("move vs delete on the same version: loser gets version_conflict", async () => {
    const moved = await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B));
    const deleted = await softDeleteAliasWithCas(testDb.db, { aliasId, expectedVersion: 0 });

    expect(moved.ok).toBe(true);
    expect(deleted).toEqual({ ok: false, reason: "version_conflict" });
    expect((await currentAlias()).status).toBe("active");
  });

  it("A→B→A: rejects a stale confirmation even after returning to chat A", async () => {
    const staleVersion = 0;

    expect((await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B))).ok).toBe(true);
    expect(
      (await moveAliasWithCas(testDb.db, moveParams(1, CHAT_A, { oldChatId: CHAT_B }))).ok,
    ).toBe(true);
    expect((await currentAlias()).chatId).toBe(CHAT_A);

    const stale = await moveAliasWithCas(testDb.db, moveParams(staleVersion, CHAT_C));
    expect(stale).toEqual({ ok: false, reason: "version_conflict" });
    expect((await currentAlias()).chatId).toBe(CHAT_A);
    expect(await auditRows()).toHaveLength(2);
  });

  it("rejects stale topic callback after move and allows fresh topic without writing audit", async () => {
    expect((await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B))).ok).toBe(true);

    const staleTopic = await setAliasTopicWithCas(testDb.db, {
      aliasId,
      expectedVersion: 0,
      threadId: 99n,
    });
    expect(staleTopic).toEqual({ ok: false, reason: "version_conflict" });
    expect((await currentAlias()).messageThreadId).toBeNull();

    const freshTopic = await setAliasTopicWithCas(testDb.db, {
      aliasId,
      expectedVersion: 1,
      threadId: 9n,
    });
    expect(freshTopic.ok).toBe(true);
    const row = await currentAlias();
    expect(row.messageThreadId).toBe(9n);
    expect(row.routingVersion).toBe(2);
    // Topic change writes no move audit row (still only the 1 move above).
    expect(await auditRows()).toHaveLength(1);
  });

  it("repeating the same confirmation twice moves once", async () => {
    const first = await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B));
    const replay = await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B));

    expect(first.ok).toBe(true);
    expect(replay).toEqual({ ok: false, reason: "version_conflict" });
    expect(await auditRows()).toHaveLength(1);
  });

  it("softDeleteAliasWithCas tombstones without bumping version and blocks further mutations", async () => {
    const del = await softDeleteAliasWithCas(testDb.db, { aliasId, expectedVersion: 0 });
    expect(del.ok).toBe(true);

    const row = await currentAlias();
    expect(row.status).toBe("deleted");
    expect(row.localPart).toMatch(/^alerts~del~[a-z0-9]{8}$/);
    expect(row.fullAddress).toMatch(/^alerts~del~[a-z0-9]{8}@mail\.example\.net$/);
    expect(row.routingVersion).toBe(0);

    expect(await moveAliasWithCas(testDb.db, moveParams(0, CHAT_B))).toEqual({
      ok: false,
      reason: "version_conflict",
    });
    expect(
      await setAliasTopicWithCas(testDb.db, { aliasId, expectedVersion: 0, threadId: 5n }),
    ).toEqual({ ok: false, reason: "version_conflict" });
    expect(await softDeleteAliasWithCas(testDb.db, { aliasId, expectedVersion: 0 })).toEqual({
      ok: false,
      reason: "version_conflict",
    });
  });

  describe("pauseDeadRouteWithCas", () => {
    it("pauses once when two failures on the same route race", async () => {
      const results = await Promise.all([
        pauseDeadRouteWithCas(testDb.db, { aliasId, expectedVersion: 0 }),
        pauseDeadRouteWithCas(testDb.db, { aliasId, expectedVersion: 0 }),
      ]);

      const winners = results.filter((r) => r !== null);
      expect(winners).toHaveLength(1);
      expect(winners[0]).toMatchObject({ id: aliasId, status: "paused", createdBy: OWNER });
      // The route itself is untouched, and so is the sibling.
      expect(await currentAlias()).toMatchObject({
        status: "paused",
        chatId: CHAT_A,
        messageThreadId: 42n,
        routingVersion: 0,
      });
      expect((await aliasById(siblingAliasId)).status).toBe("active");
    });

    it("loses to a routing change that commits while it waits for the row", async () => {
      const mover = await testDb.client();
      try {
        await mover.query("begin");
        await mover.query(
          "update email_addresses set message_thread_id = 9, routing_version = routing_version + 1 where id = $1",
          [aliasId],
        );
        const { rows } = await mover.query<{ pid: number }>("select pg_backend_pid() as pid");
        const pause = pauseDeadRouteWithCas(testDb.db, { aliasId, expectedVersion: 0 });
        // Commit only once the pause is really blocked behind the mover.
        await vi.waitFor(async () => {
          const blocked = await testDb.pool.query(
            "select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
            [rows[0].pid],
          );
          expect(blocked.rowCount).toBe(1);
        });
        await mover.query("commit");

        expect(await pause).toBeNull();
      } finally {
        await mover.end();
      }
      expect(await currentAlias()).toMatchObject({
        status: "active",
        messageThreadId: 9n,
        routingVersion: 1,
      });
    });

    it.each(["paused", "deleted"])("leaves a %s alias as it is", async (status) => {
      await testDb.db
        .update(schema.emailAddresses)
        .set({ status })
        .where(eq(schema.emailAddresses.id, aliasId));
      expect(await pauseDeadRouteWithCas(testDb.db, { aliasId, expectedVersion: 0 })).toBeNull();
      expect((await currentAlias()).status).toBe(status);
    });
  });

  it("acquires actor then owner advisory locks in ascending order BEFORE taking the alias row lock", async () => {
    const holder = await testDb.client();
    try {
      await holder.query("begin");
      // ACTOR (3001) < OWNER (7001). Holding OWNER lets moveAliasWithCas take
      // ACTOR first, then block on OWNER before reaching the UPDATE.
      await holder.query("select pg_advisory_xact_lock($1::bigint)", [OWNER.toString()]);

      const pendingMove = moveAliasWithCas(
        testDb.db,
        moveParams(0, CHAT_B, { actorId: ACTOR, aliasOwnerId: OWNER }),
      );
      await waitForAdvisoryLockWaiters(holder, 1);

      // 1. Proves ACTOR lock is already held by moveAliasWithCas (ascending order).
      const { rows: tryActor } = await holder.query<{ acquired: boolean }>(
        "select pg_try_advisory_xact_lock($1::bigint) as acquired",
        [ACTOR.toString()],
      );
      expect(tryActor[0].acquired).toBe(false);

      // 2. Proves the alias row lock has NOT been taken yet (locks precede UPDATE).
      const { rows: lockedRow } = await holder.query<{ id: string }>(
        "select id from email_addresses where id = $1 for update nowait",
        [aliasId],
      );
      expect(lockedRow).toHaveLength(1);

      await holder.query("commit");
      const res = await pendingMove;
      expect(res.ok).toBe(true);
      expect((await currentAlias()).chatId).toBe(CHAT_B);
    } finally {
      await holder.end();
    }
  });

  it("insertAliasMoveEvent defaults outcome to succeeded and accepts null actor for migrations", async () => {
    const opId = randomUUID();
    await insertAliasMoveEvent(testDb.db, {
      operationId: opId,
      aliasId,
      aliasOwnerId: OWNER,
      actorId: null,
      authzPath: "migration",
      oldChatId: CHAT_A,
      newChatId: CHAT_B,
      oldThreadId: null,
      newThreadId: null,
    });

    const events = await auditRows();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      operationId: opId,
      actorId: null,
      authzPath: "migration",
      outcome: "succeeded",
    });
  });
});
