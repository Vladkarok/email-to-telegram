/**
 * First-bounce notice against a real Postgres (TEST_DATABASE_URL, see
 * tests/helpers/pgTestDb.ts): the claim race, the lifetime budget under
 * failed and unknown sends, click-before-send, the owner's private chat for
 * a group alias, the button against move/delete, a failed insert and a
 * failed commit, expiry cleanup, the marker under lock contention, marker
 * reconciliation (and the purge it guards) and the migration backfill,
 * export and erasure, and shutdown while a job holds or waits for a pool
 * client. Races are ordered by observed lock waits, not by sleeps.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import { createLogger, setLogger } from "../../src/utils/logger.js";
import { ActivationNoticeQueue } from "../../src/activation/noticeQueue.js";
import { createNoticeRunner, senderDomainHash } from "../../src/activation/notice.js";
import { applyActivationAllow } from "../../src/activation/allowButton.js";
import { NOTICE_BOUNDS, type NoticeBounds } from "../../src/activation/bounds.js";
import { sql } from "drizzle-orm";
import { runCleanup } from "../../src/storage/cleanup.js";
import {
  ACTIVATION_TOKEN_TTL_DAYS,
  bounceAwaitsResend,
  claimActivationNotice,
  claimActivationNudge,
  claimWorkingAliasNotice,
  deleteOldSenderRejectionNotices,
  findActivationNudgeCandidates,
  clearExpiredActivationTokens,
  consumeActivationToken,
  readActivationGate,
  markAliasFirstDelivered,
  reconcileFirstDeliveredMarkers,
} from "../../src/db/repos/aliasActivation.js";
import { moveAliasWithCas, softDeleteAliasWithCas } from "../../src/db/repos/aliasRouting.js";
import { exportHostedUserData } from "../../src/dataLifecycle/exportUser.js";
import { setRejectionNoticesEnabled } from "../../src/db/repos/users.js";
import { deleteHostedUser } from "../../src/dataLifecycle/deleteUser.js";
import { applyPlanLimitOverrides } from "../../src/billing/plans.js";
import { metricsRegistry, resetMetricsForTests } from "../../src/observability/metrics.js";
import type { SenderAuthResult } from "../../src/email/authenticateSender.js";
import { CB_ACTIVATION_ALLOW } from "../../src/telegram/callbacks.js";

setLogger(createLogger("silent"));

const OWNER = 7001n;
const OTHER_OWNER = 7002n;
const DM_CHAT = OWNER;
const GROUP_CHAT = -1007001n;
const RAW = Buffer.from("From: noreply@github.com\r\nSubject: hi\r\n\r\nbody");

function passFor(domain: string): SenderAuthResult {
  return {
    headerFromEmail: `noreply@${domain}`,
    headerFromDomain: domain,
    dkimPassDomains: [domain],
    dmarcPass: true,
    authenticatedDomains: [domain],
    status: "pass",
    reason: "authenticated",
  };
}

interface SentMessage {
  chatId: string;
  text: string;
  buttons: Array<{ text: string; callback_data: string }>;
}

function fakeApi(send: (signal: AbortSignal) => Promise<unknown> = () => Promise.resolve({})) {
  const sent: SentMessage[] = [];
  const sendMessage = vi.fn(
    async (
      chatId: string,
      text: string,
      other: { reply_markup?: { inline_keyboard: SentMessage["buttons"][] } },
      signal: AbortSignal,
    ) => {
      const result = await send(signal);
      sent.push({ chatId, text, buttons: other.reply_markup?.inline_keyboard.flat() ?? [] });
      return result;
    },
  );
  return { api: { sendMessage } as unknown as Api, sendMessage, sent };
}

function tokenOf(message: SentMessage | undefined): string | null {
  const button = message?.buttons.find((b) => CB_ACTIVATION_ALLOW.pattern.test(b.callback_data));
  return button ? (CB_ACTIVATION_ALLOW.pattern.exec(button.callback_data)?.[2] ?? null) : null;
}

async function noticeCount(stage: string, result: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_activation_notices_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`stage="${stage}"`) && l.includes(`result="${result}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

describe.skipIf(!hasTestDatabase)("first-bounce notice on real Postgres", () => {
  let t: PgTestDatabase;
  const savedAppMode = process.env["APP_MODE"];

  beforeAll(async () => {
    t = await createPgTestDatabase();
    await t.migrate();
  });

  afterAll(async () => {
    await t?.drop();
    if (savedAppMode === undefined) delete process.env["APP_MODE"];
    else process.env["APP_MODE"] = savedAppMode;
  });

  beforeEach(async () => {
    resetMetricsForTests();
    process.env["APP_MODE"] = "self-hosted";
    await t.pool.query(
      "truncate users, email_addresses, alias_activation, delivery_logs, delivery_attempts, allow_rules, user_usage_months cascade",
    );
    await t.pool.query(
      "insert into users (id, is_allowed, locale) values ($1, true, 'en'), ($2, true, 'en')",
      [OWNER.toString(), OTHER_OWNER.toString()],
    );
  });

  afterEach(() => {
    applyPlanLimitOverrides({});
  });

  async function seedAlias(
    opts: {
      owner?: bigint;
      chatId?: bigint;
      ageDays?: number;
      status?: string;
      local?: string;
    } = {},
  ): Promise<string> {
    const local = opts.local ?? `inbox${Math.random().toString(36).slice(2, 8)}`;
    const { rows } = await t.pool.query<{ id: string }>(
      `insert into email_addresses (local_part, full_address, chat_id, created_by, status, created_at)
       values ($1, $2, $3, $4, $5, now() - make_interval(days => $6))
       returning id`,
      [
        local,
        `${local}@mail.example.com`,
        (opts.chatId ?? DM_CHAT).toString(),
        (opts.owner ?? OWNER).toString(),
        opts.status ?? "active",
        opts.ageDays ?? 0,
      ],
    );
    return rows[0].id;
  }

  async function seedDelivery(aliasId: string, status: "succeeded" | "failed", at?: string) {
    const { rows } = await t.pool.query<{ id: string }>(
      `insert into delivery_logs (email_address_id, user_id, final_status)
       values ($1, $2, $3) returning id`,
      [aliasId, OWNER.toString(), status === "succeeded" ? "delivered" : "failed"],
    );
    await t.pool.query(
      `insert into delivery_attempts (delivery_log_id, attempt_no, target_chat_id, status, created_at)
       values ($1, 1, $2, $3, coalesce($4::timestamptz, now()))`,
      [rows[0].id, DM_CHAT.toString(), status, at ?? null],
    );
  }

  async function activation(aliasId: string) {
    const { rows } = await t.pool.query<{
      claims_used: number;
      token: string | null;
      domain: string | null;
      first_delivered_at: Date | null;
      first_notice_at: Date | null;
      sent_at: Date | null;
      first_sent_at: Date | null;
      chat_id: string | null;
      routing_version: number | null;
    }>("select * from alias_activation where alias_id = $1", [aliasId]);
    return rows[0] ?? null;
  }

  /** Moves the latest claim back so the 24 h window is open again. */
  async function reopenWindow(aliasId: string): Promise<void> {
    await t.pool.query(
      "update alias_activation set last_claim_at = last_claim_at - interval '25 hours' where alias_id = $1",
      [aliasId],
    );
  }

  /** Polls until `check` holds; generous, so slow CI only waits longer. */
  async function waitUntil(check: () => boolean | Promise<boolean>, what: string): Promise<void> {
    const giveUpAt = Date.now() + 15_000;
    while (!(await check())) {
      if (Date.now() > giveUpAt) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** Waits until `count` backends of this database are blocked on a lock. */
  async function waitForLockWaiters(count: number): Promise<void> {
    await waitUntil(async () => {
      const { rows } = await t.pool.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where datname = current_database() and wait_event_type = 'Lock'`,
      );
      return (rows[0]?.n ?? 0) >= count;
    }, `${count} lock waiter(s)`);
  }

  function makeQueue(
    api: Api,
    opts: {
      authenticate?: (raw: Buffer, envelopeFrom: string | null) => Promise<SenderAuthResult>;
      bounds?: Partial<NoticeBounds>;
      db?: typeof t.db;
    } = {},
  ) {
    const bounds = { ...NOTICE_BOUNDS, ...opts.bounds };
    const runner = createNoticeRunner({
      getDb: () => opts.db ?? t.db,
      getApi: () => api,
      authenticate: opts.authenticate ?? (() => Promise.resolve(passFor("github.com"))),
      bounds,
    });
    return new ActivationNoticeQueue(runner, bounds);
  }

  function rawRequest(aliasId: string, headerFromDomain: string | null = "github.com") {
    return {
      stage: "raw" as const,
      aliasId,
      headerFromDomain,
      envelopeFrom: "bounce@github.com",
      rawMime: RAW,
    };
  }

  describe("gate", () => {
    async function runOnce(aliasId: string) {
      const { api, sent } = fakeApi();
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();
      return sent;
    }

    it("notifies for a new alias even when the owner had mail accepted", async () => {
      await t.pool.query(
        "insert into user_usage_months (user_id, month, delivered_count) values ($1, '2026-09', 4)",
        [OWNER.toString()],
      );
      const aliasId = await seedAlias({ ageDays: 6 });
      expect(await runOnce(aliasId)).toHaveLength(1);
    });

    it("notifies for an old alias whose owner never had mail accepted", async () => {
      await t.pool.query(
        "insert into user_usage_months (user_id, month, delivered_count) values ($1, '2026-09', 0)",
        [OWNER.toString()],
      );
      const aliasId = await seedAlias({ ageDays: 30 });
      expect(await runOnce(aliasId)).toHaveLength(1);
    });

    it("stays silent for an old alias whose owner had mail accepted", async () => {
      await t.pool.query(
        "insert into user_usage_months (user_id, month, delivered_count) values ($1, '2026-08', 1)",
        [OWNER.toString()],
      );
      const aliasId = await seedAlias({ ageDays: 8 });
      expect(await runOnce(aliasId)).toHaveLength(0);
      expect(await noticeCount("raw", "gated")).toBe(1);
      expect(await activation(aliasId)).toBeNull();
    });

    it("sends no first-bounce notice for a working alias: marker, or a succeeded attempt without one", async () => {
      const marked = await seedAlias();
      await markAliasFirstDelivered(t.db, marked);
      const unmarked = await seedAlias();
      await seedDelivery(unmarked, "succeeded");
      const failedOnly = await seedAlias();
      await seedDelivery(failedOnly, "failed");

      // A working alias gets the rejected-sender notice instead (see below).
      const texts = async (aliasId: string) => (await runOnce(aliasId)).map((m) => m.text);
      expect(await texts(marked)).toEqual([expect.stringContaining("was rejected")]);
      expect(await texts(unmarked)).toEqual([expect.stringContaining("was rejected")]);
      expect(await texts(failedOnly)).toEqual([expect.stringContaining("bounced")]);
      expect(await noticeCount("raw", "gated")).toBe(2);
      expect((await activation(marked)).claims_used).toBe(0);
    });

    it("stays silent for a paused alias", async () => {
      const aliasId = await seedAlias({ status: "paused" });
      expect(await runOnce(aliasId)).toHaveLength(0);
    });
  });

  it("concurrent bounces on one alias: one authentication, one message", async () => {
    const aliasId = await seedAlias();
    const { api, sent } = fakeApi();
    let authentications = 0;
    const queue = makeQueue(api, {
      authenticate: async () => {
        authentications += 1;
        await new Promise((resolve) => setTimeout(resolve, 20));
        return passFor("github.com");
      },
    });
    for (let i = 0; i < 6; i++) expect(queue.admit(rawRequest(aliasId))).toBe(true);
    await queue.whenIdle();

    expect(authentications).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe(OWNER.toString());
    expect(sent[0].text).toContain("from <code>github.com</code> bounced");
    expect(sent[0].buttons.map((b) => b.text)).toEqual(["Allow github.com", "📋 Allow Rules"]);
    const row = await activation(aliasId);
    expect(row).toMatchObject({ claims_used: 1, domain: "github.com" });
    expect(tokenOf(sent[0])).toBe(row.token);
    expect(row.sent_at).not.toBeNull();
    expect(row.first_sent_at).not.toBeNull();
    expect(await noticeCount("raw", "sent")).toBe(1);
    expect(await noticeCount("raw", "not_claimed")).toBe(5);
  });

  it("no one-tap and no stored domain when the From domain did not authenticate", async () => {
    const aliasId = await seedAlias();
    const { api, sent } = fakeApi();
    const queue = makeQueue(api, {
      authenticate: () =>
        Promise.resolve({ ...passFor("github.com"), status: "fail", authenticatedDomains: [] }),
    });
    queue.admit(rawRequest(aliasId));
    await queue.whenIdle();

    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("from <code>github.com</code> bounced");
    expect(tokenOf(sent[0])).toBeNull();
    expect((await activation(aliasId)).domain).toBeNull();
  });

  it("the 24 h window admits a claim at exactly 24 h", async () => {
    const aliasId = await seedAlias();
    const { api } = fakeApi();
    const queue = makeQueue(api);
    queue.admit(rawRequest(aliasId));
    await queue.whenIdle();

    // now() is the transaction start, so inside one transaction the previous
    // claim sits exactly 24 h before this one. Rolled back afterwards.
    const rollback = new Error("rollback");
    let claimedAtExactly24h: boolean | null = null;
    await t.db
      .transaction(async (tx) => {
        await tx.execute(
          sql`update alias_activation set last_claim_at = now() - interval '24 hours' where alias_id = ${aliasId}`,
        );
        claimedAtExactly24h = await claimActivationNotice(tx, {
          aliasId,
          token: "AAAAAAAAAAAAAAAAAAAAAA",
          chatId: DM_CHAT,
          routingVersion: 0,
        });
        throw rollback;
      })
      .catch((err: unknown) => {
        if (err !== rollback) throw err;
      });
    expect(claimedAtExactly24h).toBe(true);

    // The real claim: 23 h 59 min is still inside the window.
    await t.pool.query(
      "update alias_activation set last_claim_at = now() - interval '23 hours 59 minutes' where alias_id = $1",
      [aliasId],
    );
    queue.admit(rawRequest(aliasId));
    await queue.whenIdle();
    expect((await activation(aliasId)).claims_used).toBe(1);
    expect(await noticeCount("raw", "not_claimed")).toBe(1);
  });

  it("failed and unknown-outcome sends still spend the lifetime budget of 3", async () => {
    const aliasId = await seedAlias();
    const outcomes: Array<(signal: AbortSignal) => Promise<unknown>> = [
      () => Promise.reject(new Error("Forbidden: bot was blocked by the user")),
      // Unknown outcome: the send never answers and the 10 s signal (here
      // shortened) aborts it.
      (signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
      () => Promise.resolve({}),
    ];
    let call = 0;
    const { api, sendMessage } = fakeApi((signal) => outcomes[call++](signal));
    const queue = makeQueue(api, { bounds: { telegramSendTimeoutMs: 50 } });

    for (let i = 0; i < 4; i++) {
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();
      await reopenWindow(aliasId);
    }

    expect(sendMessage).toHaveBeenCalledTimes(3);
    const row = await activation(aliasId);
    expect(row.claims_used).toBe(3);
    expect(row.first_notice_at).not.toBeNull();
    expect(row.first_sent_at).not.toBeNull();
    expect(await noticeCount("raw", "failed")).toBe(2);
    expect(await noticeCount("raw", "sent")).toBe(1);
    expect(await noticeCount("raw", "not_claimed")).toBe(1);
  });

  it("a tap that spends the token before the send makes the job stop (click-before-send)", async () => {
    const aliasId = await seedAlias();
    const { api, sendMessage } = fakeApi();
    const queue = makeQueue(api, {
      authenticate: async () => {
        // Between the claim and the send, the current token gets spent.
        const token = (await activation(aliasId)).token!;
        expect(await consumeActivationToken(t.db, { aliasId, token })).not.toBeNull();
        return passFor("github.com");
      },
    });
    queue.admit(rawRequest(aliasId));
    await queue.whenIdle();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "stale")).toBe(1);
  });

  it("stops before the send when the alias moved after the claim", async () => {
    const aliasId = await seedAlias({ chatId: GROUP_CHAT });
    const { api, sendMessage } = fakeApi();
    const queue = makeQueue(api, {
      authenticate: async () => {
        await moveAliasWithCas(t.db, {
          aliasId,
          expectedVersion: 0,
          newChatId: DM_CHAT,
          oldChatId: GROUP_CHAT,
          oldThreadId: null,
          actorId: OWNER,
          authzPath: "admin",
          aliasOwnerId: OWNER,
        });
        return passFor("github.com");
      },
    });
    queue.admit(rawRequest(aliasId));
    await queue.whenIdle();

    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "stale")).toBe(1);
  });

  it("preflight with no rules: domainless notice without one-tap", async () => {
    const aliasId = await seedAlias();
    const { api, sent } = fakeApi();
    const queue = makeQueue(api);
    queue.admit({
      stage: "preflight",
      aliasId,
      headerFromDomain: null,
      envelopeFrom: null,
      rawMime: null,
    });
    await queue.whenIdle();

    expect(sent).toHaveLength(1);
    expect(sent[0].text).toContain("this alias has no allow rules yet");
    expect(tokenOf(sent[0])).toBeNull();
    expect(await noticeCount("preflight", "sent")).toBe(1);
  });

  describe("one-tap button", () => {
    async function claimWithDomain(aliasId: string): Promise<string> {
      const { api, sent } = fakeApi();
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();
      const token = tokenOf(sent.at(-1));
      expect(token).not.toBeNull();
      return token!;
    }

    async function rules(aliasId: string): Promise<string[]> {
      const { rows } = await t.pool.query<{ match_value: string }>(
        "select match_value from allow_rules where email_address_id = $1 order by match_value",
        [aliasId],
      );
      return rows.map((r) => r.match_value);
    }

    it("adds the domain rule once; a second tap is expired", async () => {
      const aliasId = await seedAlias();
      const token = await claimWithDomain(aliasId);

      expect(await applyActivationAllow(t.db, { aliasId, token })).toMatchObject({
        kind: "added",
        domain: "github.com",
      });
      expect(await rules(aliasId)).toEqual(["github.com"]);
      expect(await applyActivationAllow(t.db, { aliasId, token })).toEqual({ kind: "expired" });
      expect(await rules(aliasId)).toEqual(["github.com"]);
    });

    it("a newer claim invalidates the previous button even when its send fails", async () => {
      const aliasId = await seedAlias();
      const firstToken = await claimWithDomain(aliasId);
      await reopenWindow(aliasId);
      const { api } = fakeApi(() => Promise.reject(new Error("network")));
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();

      expect((await activation(aliasId)).claims_used).toBe(2);
      expect(await applyActivationAllow(t.db, { aliasId, token: firstToken })).toEqual({
        kind: "expired",
      });
      expect(await rules(aliasId)).toEqual([]);
    });

    it("an expired button does nothing, and cleanup nulls the token and the domain", async () => {
      const aliasId = await seedAlias();
      const token = await claimWithDomain(aliasId);
      await t.pool.query(
        "update alias_activation set expires_at = now() - interval '1 second' where alias_id = $1",
        [aliasId],
      );

      expect(await applyActivationAllow(t.db, { aliasId, token })).toEqual({ kind: "expired" });
      expect(await clearExpiredActivationTokens(t.db)).toBe(1);
      const row = await activation(aliasId);
      expect(row).toMatchObject({ token: null, domain: null, claims_used: 1 });
      expect(await clearExpiredActivationTokens(t.db)).toBe(0);
    });

    it("cleanup leaves live claims alone", async () => {
      const aliasId = await seedAlias();
      await claimWithDomain(aliasId);
      expect(await clearExpiredActivationTokens(t.db)).toBe(0);
      expect((await activation(aliasId)).domain).toBe("github.com");
    });

    it("loses to a move that committed first: expired, spent, no rule", async () => {
      const aliasId = await seedAlias({ chatId: GROUP_CHAT });
      const token = await claimWithDomain(aliasId);

      // A move holding the owner lock (as moveAliasWithCas does) while the tap arrives.
      const mover = await t.client();
      try {
        await mover.query("begin");
        await mover.query("select pg_advisory_xact_lock($1)", [OWNER.toString()]);
        await mover.query(
          "update email_addresses set chat_id = $2, routing_version = routing_version + 1 where id = $1",
          [aliasId, DM_CHAT.toString()],
        );
        const tap = applyActivationAllow(t.db, { aliasId, token });
        // The tap is queued behind the mover's owner lock before the move commits.
        await waitForLockWaiters(1);
        await mover.query("commit");
        expect(await tap).toEqual({ kind: "expired" });
      } finally {
        await mover.end();
      }
      expect(await rules(aliasId)).toEqual([]);
      expect((await activation(aliasId)).token).toBeNull();
    });

    it("wins against a move that comes after it: the rule lands, the move still happens", async () => {
      const aliasId = await seedAlias({ chatId: GROUP_CHAT });
      const token = await claimWithDomain(aliasId);

      // A reader holding the alias row orders the two: the tap takes the
      // owner lock and waits for the row; the move then waits for the owner
      // lock behind the tap.
      const blocker = await t.client();
      await blocker.query("begin");
      await blocker.query("select id from email_addresses where id = $1 for update", [aliasId]);
      const tap = applyActivationAllow(t.db, { aliasId, token });
      const move = waitForLockWaiters(1).then(() =>
        moveAliasWithCas(t.db, {
          aliasId,
          expectedVersion: 0,
          newChatId: DM_CHAT,
          oldChatId: GROUP_CHAT,
          oldThreadId: null,
          actorId: OWNER,
          authzPath: "admin",
          aliasOwnerId: OWNER,
        }),
      );
      try {
        await waitForLockWaiters(2);
      } finally {
        await blocker.query("rollback");
        await blocker.end();
      }
      expect((await tap).kind).toBe("added");
      expect((await move).ok).toBe(true);
      expect(await rules(aliasId)).toEqual(["github.com"]);
    });

    it("an alias routed to a group: the notice goes to the owner's private chat, the one-tap works", async () => {
      const aliasId = await seedAlias({ chatId: GROUP_CHAT });
      const { api, sent } = fakeApi();
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();

      expect(sent).toHaveLength(1);
      expect(sent[0].chatId).toBe(OWNER.toString());
      expect((await activation(aliasId)).chat_id).toBe(GROUP_CHAT.toString());
      const token = tokenOf(sent[0]);
      expect(token).not.toBeNull();
      expect(await applyActivationAllow(t.db, { aliasId, token: token! })).toMatchObject({
        kind: "added",
        domain: "github.com",
      });
      expect(await rules(aliasId)).toEqual(["github.com"]);
    });

    it("fails closed after a delete or a pause", async () => {
      const deleted = await seedAlias();
      const deletedToken = await claimWithDomain(deleted);
      await softDeleteAliasWithCas(t.db, { aliasId: deleted, expectedVersion: 0 });
      expect(await applyActivationAllow(t.db, { aliasId: deleted, token: deletedToken })).toEqual({
        kind: "expired",
      });

      const paused = await seedAlias();
      const pausedToken = await claimWithDomain(paused);
      await t.pool.query("update email_addresses set status = 'paused' where id = $1", [paused]);
      expect(await applyActivationAllow(t.db, { aliasId: paused, token: pausedToken })).toEqual({
        kind: "expired",
      });
      expect(await rules(deleted)).toEqual([]);
      expect(await rules(paused)).toEqual([]);
    });

    it("a failed insert spends the button: the second tap is expired", async () => {
      const aliasId = await seedAlias();
      const token = await claimWithDomain(aliasId);
      await t.pool.query(`
        create function etg_test_refuse_rule() returns trigger language plpgsql
        as $$ begin raise exception 'insert refused'; end $$;
        create trigger etg_test_refuse_rule before insert on allow_rules
        for each row execute function etg_test_refuse_rule();
      `);
      try {
        expect(await applyActivationAllow(t.db, { aliasId, token })).toMatchObject({
          kind: "failed",
        });
      } finally {
        await t.pool.query(`
          drop trigger etg_test_refuse_rule on allow_rules;
          drop function etg_test_refuse_rule();
        `);
      }
      expect(await applyActivationAllow(t.db, { aliasId, token })).toEqual({ kind: "expired" });
      expect(await rules(aliasId)).toEqual([]);
    });

    it("the rule limit spends the button too (hosted)", async () => {
      process.env["APP_MODE"] = "hosted";
      applyPlanLimitOverrides({ free: { allowRules: 1 } });
      const aliasId = await seedAlias();
      await t.pool.query(
        "insert into allow_rules (email_address_id, match_type, match_value) values ($1, 'domain', 'example.org')",
        [aliasId],
      );
      const token = await claimWithDomain(aliasId);

      expect(await applyActivationAllow(t.db, { aliasId, token })).toMatchObject({
        kind: "limit",
        limit: 1,
      });
      expect(await applyActivationAllow(t.db, { aliasId, token })).toEqual({ kind: "expired" });
      expect(await rules(aliasId)).toEqual(["example.org"]);
    });

    it("a failed commit leaves the button usable", async () => {
      const aliasId = await seedAlias();
      const token = await claimWithDomain(aliasId);
      await t.pool.query(`
        create function etg_test_refuse_commit() returns trigger language plpgsql
        as $$ begin raise exception 'commit refused'; end $$;
        create constraint trigger etg_test_refuse_commit after update on alias_activation
        deferrable initially deferred for each row execute function etg_test_refuse_commit();
      `);
      try {
        await expect(applyActivationAllow(t.db, { aliasId, token })).rejects.toThrow();
      } finally {
        await t.pool.query(`
          drop trigger etg_test_refuse_commit on alias_activation;
          drop function etg_test_refuse_commit();
        `);
      }
      expect(await rules(aliasId)).toEqual([]);
      expect(await applyActivationAllow(t.db, { aliasId, token })).toMatchObject({
        kind: "added",
      });
      expect(await rules(aliasId)).toEqual(["github.com"]);
    });
  });

  describe("bounced recently", () => {
    async function seedActivation(aliasId: string, sentDaysAgo: number | null, delivered = false) {
      await t.pool.query(
        `insert into alias_activation (alias_id, sent_at, first_delivered_at)
         values ($1,
           case when $2::int is null then null else now() - make_interval(days => $2::int) end,
           case when $3 then now() else null end)`,
        [aliasId, sentDaysAgo, delivered],
      );
    }

    it("is true while the last notice is within the token lifetime and nothing was delivered", async () => {
      const aliasId = await seedAlias();
      await seedActivation(aliasId, 1);
      expect(await bounceAwaitsResend(t.db, aliasId)).toBe(true);
    });

    it("is false with no notice, an old notice, or a delivery", async () => {
      const none = await seedAlias();
      const unsent = await seedAlias();
      await seedActivation(unsent, null);
      const old = await seedAlias();
      await seedActivation(old, ACTIVATION_TOKEN_TTL_DAYS + 1);
      const delivered = await seedAlias();
      await seedActivation(delivered, 1, true);

      const attempted = await seedAlias();
      await seedActivation(attempted, 1);
      await seedDelivery(attempted, "succeeded");
      const paused = await seedAlias({ status: "paused" });
      await seedActivation(paused, 1);

      for (const aliasId of [none, unsent, old, delivered, attempted, paused]) {
        expect(await bounceAwaitsResend(t.db, aliasId)).toBe(false);
      }
    });

    it("holds for the first rule added since the notice, not the second", async () => {
      const aliasId = await seedAlias();
      const sibling = await seedAlias();
      await seedActivation(aliasId, 1);
      const addRule = (alias: string, value: string, daysAgo = 0) =>
        t.pool.query(
          `insert into allow_rules (email_address_id, match_type, match_value, created_at)
           values ($1, 'domain', $2, now() - make_interval(days => $3))`,
          [alias, value, daysAgo],
        );
      // Neither counts: one predates the notice, one is on another alias.
      await addRule(aliasId, "example.org", 2);
      await addRule(sibling, "example.net");

      await addRule(aliasId, "github.com");
      expect(await bounceAwaitsResend(t.db, aliasId)).toBe(true);
      await addRule(aliasId, "gitlab.com");
      expect(await bounceAwaitsResend(t.db, aliasId)).toBe(false);
    });
  });

  describe("activation nudge", () => {
    const due = async () =>
      (await findActivationNudgeCandidates(t.db, 50)).map((c) => [c.userId, c.aliasId]);

    beforeEach(async () => {
      // The owners' DMs, as /start registers them.
      await t.pool.query(
        `insert into chats (id, title, type) values ($1, 'Owner (DM)', 'private'), ($2, 'Other (DM)', 'private')
         on conflict (id) do update set type = 'private', is_active = true`,
        [OWNER.toString(), OTHER_OWNER.toString()],
      );
    });

    const addRule = (alias: string, value: string) =>
      t.pool.query(
        `insert into allow_rules (email_address_id, match_type, match_value) values ($1, 'domain', $2)`,
        [alias, value],
      );

    it("picks a user whose first alias is 2 to 7 days old with no mail and no notice", async () => {
      const first = await seedAlias({ ageDays: 3 });
      const later = await seedAlias({ ageDays: 2 });
      await addRule(first, "github.com");
      await addRule(later, "gitlab.com"); // another alias's rules are not counted
      await addRule(later, "gitea.com");

      const [candidate] = await findActivationNudgeCandidates(t.db, 50);

      expect(candidate).toMatchObject({
        userId: OWNER,
        aliasId: first,
        locale: "en",
        chatId: DM_CHAT,
        ruleCount: 1,
      });
      expect(await due()).toHaveLength(1);
    });

    it("skips a first alias too young, too old, paused or deleted", async () => {
      await seedAlias({ ageDays: 1 });
      await seedAlias({ owner: OTHER_OWNER, ageDays: 8 });
      expect(await due()).toEqual([]);

      await t.pool.query("delete from email_addresses");
      await seedAlias({ ageDays: 3, status: "paused" });
      expect(await due()).toEqual([]);

      // An older deleted alias is the first one: not a new account.
      await t.pool.query("delete from email_addresses");
      await seedAlias({ ageDays: 20, status: "deleted" });
      await seedAlias({ ageDays: 3 });
      expect(await due()).toEqual([]);
    });

    it("skips a user with no open DM with the bot", async () => {
      await seedAlias({ ageDays: 3 });
      await t.pool.query("update chats set is_active = false where id = $1", [OWNER.toString()]);
      expect(await due()).toEqual([]);
    });

    it("skips a user whose mail reached the bot, or who had a bounce notice", async () => {
      await seedAlias({ ageDays: 3 });
      const marked = await seedAlias({ ageDays: 1 });
      await t.pool.query(
        "insert into alias_activation (alias_id, first_delivered_at) values ($1, now())",
        [marked],
      );
      expect(await due()).toEqual([]);

      await t.pool.query("delete from alias_activation");
      await t.pool.query("insert into alias_activation (alias_id, sent_at) values ($1, now())", [
        marked,
      ]);
      expect(await due()).toEqual([]);

      // Mail that reached the bot counts even when its delivery failed.
      await t.pool.query("delete from alias_activation");
      await seedDelivery(marked, "failed");
      expect(await due()).toEqual([]);

      // Accepted mail in the usage counters outlives a deleted alias.
      await t.pool.query("delete from delivery_attempts");
      await t.pool.query("delete from delivery_logs");
      expect(await due()).toHaveLength(1);
      await t.pool.query(
        "insert into user_usage_months (user_id, month, delivered_count) values ($1, '2026-11', 3)",
        [OWNER.toString()],
      );
      expect(await due()).toEqual([]);
    });

    it("is claimed once per user, and a claimed user is not picked again", async () => {
      const aliasId = await seedAlias({ ageDays: 3 });

      expect(await claimActivationNudge(t.db, OWNER, aliasId)).toBe(true);
      expect(await claimActivationNudge(t.db, OWNER, aliasId)).toBe(false);
      expect(await due()).toEqual([]);
    });

    it("is not claimed once mail arrived or the alias was paused after the read", async () => {
      const aliasId = await seedAlias({ ageDays: 3 });
      expect(await due()).toHaveLength(1);

      await seedDelivery(aliasId, "succeeded");
      expect(await claimActivationNudge(t.db, OWNER, aliasId)).toBe(false);

      await t.pool.query("delete from delivery_attempts");
      await t.pool.query("delete from delivery_logs");
      await t.pool.query("update email_addresses set status = 'paused' where id = $1", [aliasId]);
      expect(await claimActivationNudge(t.db, OWNER, aliasId)).toBe(false);
    });

    it("/export_me includes when the reminder went out", async () => {
      const aliasId = await seedAlias({ ageDays: 3 });
      expect((await exportHostedUserData(t.db, OWNER))?.user.activationNudgedAt).toBeNull();

      await claimActivationNudge(t.db, OWNER, aliasId);

      expect((await exportHostedUserData(t.db, OWNER))?.user.activationNudgedAt).toMatch(
        /^\d{4}-\d{2}-\d{2}T/,
      );
    });
  });

  describe("working-alias marker", () => {
    it("is written once and never moved", async () => {
      const aliasId = await seedAlias();
      await markAliasFirstDelivered(t.db, aliasId);
      const first = (await activation(aliasId)).first_delivered_at;
      await new Promise((resolve) => setTimeout(resolve, 10));
      await markAliasFirstDelivered(t.db, aliasId);
      expect((await activation(aliasId)).first_delivered_at).toEqual(first);
    });

    it("gives up within its lock timeout while a claim or tap holds the row, then succeeds", async () => {
      const aliasId = await seedAlias();
      await t.pool.query("insert into alias_activation (alias_id) values ($1)", [aliasId]);
      const locker = await t.client();
      await locker.query("begin");
      await locker.query("select * from alias_activation where alias_id = $1 for update", [
        aliasId,
      ]);
      const started = Date.now();
      const failure: unknown = await markAliasFirstDelivered(t.db, aliasId)
        .then(
          () => null,
          (err: unknown) => err,
        )
        .finally(async () => {
          await locker.query("rollback");
          await locker.end();
        });
      const elapsed = Date.now() - started;
      // lock_timeout (55P03), not a hang: the delivery that called it logs and moves on.
      const pgError = (failure as { cause?: { code?: string } } | null)?.cause ?? failure;
      expect((pgError as { code?: string } | null)?.code).toBe("55P03");
      expect(elapsed).toBeGreaterThanOrEqual(1_500);
      expect(elapsed).toBeLessThan(10_000);
      expect((await activation(aliasId)).first_delivered_at).toBeNull();

      await markAliasFirstDelivered(t.db, aliasId);
      expect((await activation(aliasId)).first_delivered_at).not.toBeNull();
    }, 20_000);

    it("blocks a claim on an existing row", async () => {
      const aliasId = await seedAlias();
      const { api } = fakeApi();
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();
      await markAliasFirstDelivered(t.db, aliasId);
      await reopenWindow(aliasId);
      queue.admit(rawRequest(aliasId));
      await queue.whenIdle();
      expect((await activation(aliasId)).claims_used).toBe(1);
      expect(await noticeCount("raw", "gated")).toBe(1);
    });

    it("is reconciled from surviving succeeded attempts", async () => {
      const unmarked = await seedAlias();
      await seedDelivery(unmarked, "succeeded", "2026-09-01T10:00:00Z");
      await seedDelivery(unmarked, "succeeded", "2026-09-02T10:00:00Z");
      const claimedOnly = await seedAlias();
      await t.pool.query(
        "insert into alias_activation (alias_id, claims_used, last_claim_at) values ($1, 1, now())",
        [claimedOnly],
      );
      await seedDelivery(claimedOnly, "succeeded", "2026-09-03T10:00:00Z");
      const failedOnly = await seedAlias();
      await seedDelivery(failedOnly, "failed");

      expect(await reconcileFirstDeliveredMarkers(t.db)).toBe(2);
      expect((await activation(unmarked)).first_delivered_at).toEqual(
        new Date("2026-09-01T10:00:00Z"),
      );
      expect(await activation(claimedOnly)).toMatchObject({
        claims_used: 1,
        first_delivered_at: new Date("2026-09-03T10:00:00Z"),
      });
      expect(await activation(failedOnly)).toBeNull();
      expect(await reconcileFirstDeliveredMarkers(t.db)).toBe(0);
    });
  });

  describe("data rights", () => {
    it("/export_me lists every owned alias's row, deleted ones included, token redacted", async () => {
      const live = await seedAlias({ local: "liveone" });
      const gone = await seedAlias({ local: "goneone" });
      const foreign = await seedAlias({ owner: OTHER_OWNER, local: "foreign" });
      for (const aliasId of [live, gone, foreign]) {
        const { api } = fakeApi();
        const queue = makeQueue(api);
        queue.admit(rawRequest(aliasId));
        await queue.whenIdle();
      }
      await softDeleteAliasWithCas(t.db, { aliasId: gone, expectedVersion: 0 });
      await t.pool.query(
        "update alias_activation set expires_at = now() - interval '1 second' where alias_id = $1",
        [gone],
      );

      const exported = await exportHostedUserData(t.db, OWNER);
      const rows = exported!.aliasActivation;
      expect(rows.map((r) => r.aliasId).sort()).toEqual([live, gone].sort());
      const liveRow = rows.find((r) => r.aliasId === live)!;
      expect(liveRow).toMatchObject({ token: "[redacted]", domain: "github.com", claimsUsed: 1 });
      const goneRow = rows.find((r) => r.aliasId === gone)!;
      expect(goneRow).toMatchObject({ token: null, domain: null });
      expect(JSON.stringify(exported)).not.toContain((await activation(live)).token!);
    });

    it("/delete_me removes the rows through the alias cascade", async () => {
      const own = await seedAlias();
      const foreign = await seedAlias({ owner: OTHER_OWNER });
      await markAliasFirstDelivered(t.db, own);
      await markAliasFirstDelivered(t.db, foreign);

      expect((await deleteHostedUser(t.db, OWNER)).deleted).toBe(true);
      expect(await activation(own)).toBeNull();
      expect(await activation(foreign)).not.toBeNull();
    });
  });

  describe("shutdown", () => {
    it("with a notice transaction holding a pool client: bounded wait, then the pool drains", async () => {
      const aliasId = await seedAlias();
      await t.pool.query("insert into alias_activation (alias_id) values ($1)", [aliasId]);
      const pool = new pg.Pool({ connectionString: t.url, max: 2 });
      const db = drizzle(pool, { schema });
      const { api, sendMessage } = fakeApi();
      // A lock wait well past the 2 s shutdown wait, inside the 5 s statement bound.
      const queue = makeQueue(api, { db, bounds: { lockTimeout: "4s" } });

      const locker = await t.client();
      try {
        await locker.query("begin");
        await locker.query("select * from alias_activation where alias_id = $1 for update", [
          aliasId,
        ]);
        queue.admit(rawRequest(aliasId));
        // The claim is blocked on the row, holding its pool client.
        await waitForLockWaiters(1);
        expect(pool.totalCount - pool.idleCount).toBe(1);

        const shutdownStart = Date.now();
        await queue.shutdown();
        const shutdownMs = Date.now() - shutdownStart;
        expect(shutdownMs).toBeGreaterThanOrEqual(1_900);
        expect(shutdownMs).toBeLessThan(3_500);
        // Shutdown returned while the statement still holds the client …
        expect(pool.totalCount - pool.idleCount).toBe(1);
        expect(queue.admit(rawRequest(aliasId))).toBe(false);

        // … so closeDb waits for it, until the lock timeout ends the statement.
        await pool.end();
        expect(pool.totalCount).toBe(0);
      } finally {
        await locker.query("rollback").catch(() => {});
        await locker.end();
      }
      await queue.whenIdle();
      expect(sendMessage).not.toHaveBeenCalled();
      expect(await noticeCount("raw", "failed")).toBe(1);
      expect((await activation(aliasId)).claims_used).toBe(0);
    }, 20_000);

    it("while the job waits for a pool client: it starts nothing, and no claim is spent", async () => {
      const aliasId = await seedAlias();
      const pool = new pg.Pool({ connectionString: t.url, max: 1 });
      const db = drizzle(pool, { schema });
      const { api, sendMessage } = fakeApi();
      const queue = makeQueue(api, { db });

      const held = await pool.connect();
      let released = false;
      try {
        queue.admit(rawRequest(aliasId));
        await waitUntil(() => pool.waitingCount === 1, "the job to wait for a client");
        const stopping = queue.shutdown();
        held.release();
        released = true;
        await stopping;
      } finally {
        if (!released) held.release();
      }
      await queue.whenIdle();
      await pool.end();

      expect(sendMessage).not.toHaveBeenCalled();
      expect(await activation(aliasId)).toBeNull();
      expect(await noticeCount("raw", "dropped")).toBe(1);
      expect(await noticeCount("raw", "failed")).toBe(0);
    });
  });

  describe("cleanup", () => {
    const cleanupConfig = {
      attachmentDir: "/nonexistent/etg-test-attachments",
      rawEmailDir: "/nonexistent/etg-test-rawemails",
      attachmentTtlHours: 24,
      rawEmailTtlHours: 24,
      deliveryLogRetentionDays: 7,
    };

    async function logsOf(aliasId: string): Promise<number> {
      const { rows } = await t.pool.query<{ n: number }>(
        "select count(*)::int as n from delivery_logs where email_address_id = $1",
        [aliasId],
      );
      return rows[0].n;
    }

    it("keeps the only working-alias evidence when reconciliation fails, and purges once it succeeds", async () => {
      const aliasId = await seedAlias({ ageDays: 40 });
      const deliveredAt = "2026-08-01T10:00:00Z";
      const { rows } = await t.pool.query<{ id: string }>(
        `insert into delivery_logs (email_address_id, user_id, final_status, received_at, created_at)
         values ($1, $2, 'delivered', $3, $3) returning id`,
        [aliasId, OWNER.toString(), deliveredAt],
      );
      await t.pool.query(
        `insert into delivery_attempts (delivery_log_id, attempt_no, target_chat_id, status, created_at)
         values ($1, 1, $2, 'succeeded', $3)`,
        [rows[0].id, DM_CHAT.toString(), deliveredAt],
      );

      await t.pool.query(`
        create function etg_test_refuse_marker() returns trigger language plpgsql
        as $$ begin raise exception 'marker refused'; end $$;
        create trigger etg_test_refuse_marker before insert on alias_activation
        for each row execute function etg_test_refuse_marker();
      `);
      try {
        await runCleanup(t.db, cleanupConfig);
      } finally {
        await t.pool.query(`
          drop trigger etg_test_refuse_marker on alias_activation;
          drop function etg_test_refuse_marker();
        `);
      }
      // The purge was skipped: the succeeded attempt still marks the alias working.
      expect(await logsOf(aliasId)).toBe(1);
      expect(await activation(aliasId)).toBeNull();
      expect((await readActivationGate(t.db, aliasId))!.working).toBe(true);

      // The next run reconciles first, then purges.
      await runCleanup(t.db, cleanupConfig);
      expect(await logsOf(aliasId)).toBe(0);
      expect((await activation(aliasId)).first_delivered_at).toEqual(new Date(deliveredAt));
      expect((await readActivationGate(t.db, aliasId))!.working).toBe(true);
    });
  });

  describe("rejected-sender notice (working alias)", () => {
    async function workingAlias(opts: { owner?: bigint; chatId?: bigint } = {}): Promise<string> {
      const aliasId = await seedAlias(opts);
      await markAliasFirstDelivered(t.db, aliasId);
      return aliasId;
    }

    function claim(
      aliasId: string,
      domain: string | null,
      opts: { owner?: bigint; token?: string; chatId?: bigint; routingVersion?: number } = {},
    ) {
      return t.db.transaction((tx) =>
        claimWorkingAliasNotice(tx, {
          ownerId: opts.owner ?? OWNER,
          aliasId,
          domainHash: senderDomainHash(domain),
          token: opts.token ?? "AbCdEfGhIjKlMnOpQrSt_-",
          chatId: opts.chatId ?? DM_CHAT,
          routingVersion: opts.routingVersion ?? 0,
        }),
      );
    }

    async function ageClaims(where: string, interval: string): Promise<void> {
      await t.pool.query(
        `update sender_rejection_notices set sent_at = sent_at - interval '${interval}' where ${where}`,
      );
    }

    async function rejectionCount(result: string): Promise<number> {
      const text = await metricsRegistry.getSingleMetricAsString(
        "email_to_telegram_rejection_notices_total",
      );
      const line = text.split("\n").find((l) => l.includes(`result="${result}"`));
      return Number(line?.split(" ").pop() ?? NaN);
    }

    async function runOnce(aliasId: string, headerFromDomain: string | null = "github.com") {
      const { api, sent } = fakeApi();
      const queue = makeQueue(api);
      queue.admit(rawRequest(aliasId, headerFromDomain));
      await queue.whenIdle();
      return sent;
    }

    it("dedupes one alias and domain for 7 days; other domains and aliases are separate", async () => {
      const aliasId = await workingAlias();
      const other = await workingAlias();
      expect(await claim(aliasId, "github.com")).toBe("claimed");
      expect(await claim(aliasId, "github.com")).toBe("deduped");
      expect(await claim(aliasId, "example.org")).toBe("claimed");
      expect(await claim(other, "github.com")).toBe("claimed");

      // Just inside 7 days: still deduped. Past them: a new notice.
      await ageClaims("true", "6 days 23 hours");
      expect(await claim(aliasId, "github.com")).toBe("deduped");
      await ageClaims("true", "2 hours");
      expect(await claim(aliasId, "github.com")).toBe("claimed");
    });

    it("mail with no usable From domain dedupes under the empty key", async () => {
      const aliasId = await workingAlias();
      expect(await claim(aliasId, null)).toBe("claimed");
      expect(await claim(aliasId, "")).toBe("deduped");
      expect(await claim(aliasId, "github.com")).toBe("claimed");
    });

    it("caps an owner at 3 in a rolling 24 h; another owner is not affected", async () => {
      const a = await workingAlias();
      const b = await workingAlias();
      const theirs = await workingAlias({ owner: OTHER_OWNER, chatId: OTHER_OWNER });
      expect(await claim(a, "one.example")).toBe("claimed");
      expect(await claim(a, "two.example")).toBe("claimed");
      expect(await claim(b, "three.example")).toBe("claimed");
      expect(await claim(b, "four.example")).toBe("capped");
      expect(await claim(theirs, "one.example", { owner: OTHER_OWNER, chatId: OTHER_OWNER })).toBe(
        "claimed",
      );
      const { rows } = await t.pool.query<{ n: number }>(
        "select count(*)::int as n from sender_rejection_notices where user_id = $1",
        [OWNER.toString()],
      );
      expect(rows[0].n).toBe(3);

      await ageClaims("true", "23 hours 59 minutes");
      expect(await claim(b, "four.example")).toBe("capped");
      await ageClaims("true", "2 minutes");
      expect(await claim(b, "four.example")).toBe("claimed");
    });

    it("concurrent rejections for one owner check the limits one at a time", async () => {
      const aliasId = await workingAlias();
      const results = await Promise.all(
        Array.from({ length: 6 }, () => claim(aliasId, "github.com")),
      );
      expect(results.filter((r) => r === "claimed")).toHaveLength(1);
      expect(results.filter((r) => r === "deduped")).toHaveLength(5);
    });

    it("waits for the owner's advisory lock, the one every alias writer takes", async () => {
      const aliasId = await workingAlias();
      const holder = await t.client();
      try {
        await holder.query("begin");
        await holder.query("select pg_advisory_xact_lock($1)", [OWNER.toString()]);
        let settled = false;
        const pending = claim(aliasId, "github.com").finally(() => {
          settled = true;
        });
        await waitForLockWaiters(1);
        expect(settled).toBe(false);
        await holder.query("commit");
        expect(await pending).toBe("claimed");
      } finally {
        await holder.end();
      }
    });

    it("a rejection that is only deduped never waits for the owner's lock", async () => {
      const aliasId = await workingAlias();
      expect(await claim(aliasId, "github.com")).toBe("claimed");
      const holder = await t.client();
      try {
        await holder.query("begin");
        await holder.query("select pg_advisory_xact_lock($1)", [OWNER.toString()]);
        // A lock wait fails in 1 s instead of hanging the suite.
        const result = await t.db.transaction(async (tx) => {
          await tx.execute(sql`set local lock_timeout = '1s'`);
          return claimWorkingAliasNotice(tx, {
            ownerId: OWNER,
            aliasId,
            domainHash: senderDomainHash("github.com"),
            token: "AbCdEfGhIjKlMnOpQrSt_-",
            chatId: DM_CHAT,
            routingVersion: 0,
          });
        });
        expect(result).toBe("deduped");
        await holder.query("commit");
      } finally {
        await holder.end();
      }
    });

    it("two rejections from different domains moments apart both reach the owner", async () => {
      const aliasId = await workingAlias();
      const { api, sent } = fakeApi();
      // Two-party barrier after Phase 1 (claim): neither job authenticates or
      // revalidates until BOTH claims have committed, so the second claimer is
      // guaranteed to replace the first claimer's token regardless of order.
      let arrived = 0;
      let releaseBoth: () => void = () => {};
      const bothClaimed = new Promise<void>((resolve) => {
        releaseBoth = resolve;
      });
      const queue = makeQueue(api, {
        authenticate: async (raw) => {
          arrived++;
          if (arrived === 2) releaseBoth();
          await bothClaimed;
          return passFor(raw.toString().includes("b.example") ? "b.example" : "a.example");
        },
      });
      queue.admit({
        ...rawRequest(aliasId, "a.example"),
        rawMime: Buffer.from("From: x@a.example"),
      });
      queue.admit({
        ...rawRequest(aliasId, "b.example"),
        rawMime: Buffer.from("From: x@b.example"),
      });
      await queue.whenIdle();
      expect(await rejectionCount("sent")).toBe(2);
      const act = await activation(aliasId);
      expect(act.token).not.toBeNull();
      expect(act.domain).toMatch(/^[ab]\.example$/);
      expect(sent).toHaveLength(2);
      expect(sent.map((m) => m.chatId)).toEqual([OWNER.toString(), OWNER.toString()]);
      const otherDomain = act.domain === "a.example" ? "b.example" : "a.example";
      const winnerNotice = sent.find((m) => m.text.includes(act.domain!));
      const earlierNotice = sent.find((m) => m.text.includes(otherDomain));
      expect(winnerNotice).toBeDefined();
      expect(earlierNotice).toBeDefined();
      expect(tokenOf(winnerNotice)).toBe(act.token);
      expect(tokenOf(earlierNotice)).toBeNull();
    });

    it("issues a fresh token without touching the first-bounce budget", async () => {
      const aliasId = await seedAlias();
      await t.pool.query(
        `insert into alias_activation (alias_id, first_delivered_at, claims_used, last_claim_at,
           first_notice_at, token, expires_at, domain, chat_id, routing_version)
         values ($1, now() - interval '1 day', 2, '2026-09-01T00:00:00Z', '2026-08-30T00:00:00Z',
           'OldOldOldOldOldOldOld_', now() + interval '1 day', 'old.example', $2, 0)`,
        [aliasId, DM_CHAT.toString()],
      );
      expect(
        await claim(aliasId, "github.com", {
          token: "NewNewNewNewNewNewNew_",
          chatId: GROUP_CHAT,
          routingVersion: 5,
        }),
      ).toBe("claimed");
      const { rows } = await t.pool.query<{
        claims_used: number;
        last_claim_at: Date;
        first_notice_at: Date;
        token: string;
        domain: string | null;
        chat_id: string;
        routing_version: number;
        ttl_ok: boolean;
      }>(
        `select claims_used, last_claim_at, first_notice_at, token, domain, chat_id::text,
           routing_version,
           expires_at between now() + make_interval(days => $2) - interval '1 minute'
             and now() + make_interval(days => $2) as ttl_ok
         from alias_activation where alias_id = $1`,
        [aliasId, ACTIVATION_TOKEN_TTL_DAYS],
      );
      expect(rows[0]).toEqual({
        claims_used: 2,
        last_claim_at: new Date("2026-09-01T00:00:00Z"),
        first_notice_at: new Date("2026-08-30T00:00:00Z"),
        token: "NewNewNewNewNewNewNew_",
        domain: null,
        chat_id: GROUP_CHAT.toString(),
        routing_version: 5,
        ttl_ok: true,
      });
    });

    it("cleanup deletes claims older than 7 days and keeps newer ones", async () => {
      const aliasId = await workingAlias();
      await claim(aliasId, "old.example");
      await ageClaims("true", "7 days 1 minute");
      await claim(aliasId, "new.example");
      expect(await deleteOldSenderRejectionNotices(t.db)).toBe(1);
      expect(await deleteOldSenderRejectionNotices(t.db)).toBe(0);
      const { rows } = await t.pool.query("select 1 from sender_rejection_notices");
      expect(rows).toHaveLength(1);
    });

    it("end to end: notice to the owner's DM, one-tap adds the rule, then deduped", async () => {
      const aliasId = await workingAlias({ chatId: GROUP_CHAT });
      const sent = await runOnce(aliasId);
      expect(sent).toHaveLength(1);
      expect(sent[0].chatId).toBe(OWNER.toString());
      expect(sent[0].text).toContain("was rejected: that sender is not allowed");
      expect(sent[0].buttons.map((b) => b.text)).toEqual([
        "Allow github.com",
        "📋 Allow Rules",
        "Turn off these notices",
      ]);
      expect(await rejectionCount("sent")).toBe(1);
      expect(await noticeCount("raw", "gated")).toBe(1);
      // The first-bounce acknowledgement and budget stay untouched.
      expect(await activation(aliasId)).toMatchObject({
        claims_used: 0,
        sent_at: null,
        domain: "github.com",
      });
      const { rows: hashes } = await t.pool.query<{ domain_hash: string }>(
        "select domain_hash from sender_rejection_notices",
      );
      expect(hashes).toEqual([{ domain_hash: senderDomainHash("github.com") }]);

      const token = tokenOf(sent[0])!;
      expect(await applyActivationAllow(t.db, { aliasId, token })).toMatchObject({
        kind: "added",
        domain: "github.com",
      });

      expect(await runOnce(aliasId)).toHaveLength(0);
      expect(await rejectionCount("deduped")).toBe(1);
    });

    it("is muted when the owner turned the notices off", async () => {
      const aliasId = await workingAlias();
      await setRejectionNoticesEnabled(t.db, OWNER, false);
      expect(await runOnce(aliasId)).toHaveLength(0);
      expect(await rejectionCount("muted")).toBe(1);
      const { rows } = await t.pool.query("select 1 from sender_rejection_notices");
      expect(rows).toHaveLength(0);
    });

    it("/export_me lists the setting and the claims without the hash; erasure removes them", async () => {
      const aliasId = await workingAlias();
      await claim(aliasId, "github.com");
      await setRejectionNoticesEnabled(t.db, OWNER, false);

      const exported = await exportHostedUserData(t.db, OWNER);
      expect(exported?.user.rejectionNoticesEnabled).toBe(false);
      expect(exported?.senderRejectionNotices).toEqual([
        { aliasId, sentAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as unknown },
      ]);
      expect(JSON.stringify(exported)).not.toContain(senderDomainHash("github.com"));

      await deleteHostedUser(t.db, OWNER);
      const { rows } = await t.pool.query("select 1 from sender_rejection_notices");
      expect(rows).toHaveLength(0);
    });
  });
});

describe.skipIf(!hasTestDatabase)("migration 0011 backfill", () => {
  let t: PgTestDatabase;

  beforeAll(async () => {
    t = await createPgTestDatabase();
  });

  afterAll(async () => {
    await t?.drop();
  });

  it("marks every alias with a surviving succeeded attempt, at its first success", async () => {
    await t.migrate("0010_delivery-backlog-index");
    await t.pool.query("insert into users (id) values ($1)", [OWNER.toString()]);
    const alias = async (local: string): Promise<string> => {
      const { rows } = await t.pool.query<{ id: string }>(
        `insert into email_addresses (local_part, full_address, chat_id, created_by)
         values ($1, $2, $3, $3) returning id`,
        [local, `${local}@mail.example.com`, OWNER.toString()],
      );
      return rows[0].id;
    };
    const attempt = async (aliasId: string, status: string, at: string): Promise<void> => {
      const { rows } = await t.pool.query<{ id: string }>(
        "insert into delivery_logs (email_address_id) values ($1) returning id",
        [aliasId],
      );
      await t.pool.query(
        `insert into delivery_attempts (delivery_log_id, attempt_no, target_chat_id, status, created_at)
         values ($1, 1, 1, $2, $3)`,
        [rows[0].id, status, at],
      );
    };
    const working = await alias("working");
    await attempt(working, "failed", "2026-09-01T00:00:00Z");
    await attempt(working, "succeeded", "2026-09-02T00:00:00Z");
    await attempt(working, "succeeded", "2026-09-03T00:00:00Z");
    const silent = await alias("silent");
    await attempt(silent, "failed", "2026-09-01T00:00:00Z");
    await alias("untouched");

    await t.migrate();

    const { rows } = await t.pool.query<{ alias_id: string; first_delivered_at: Date }>(
      "select alias_id, first_delivered_at from alias_activation",
    );
    expect(rows).toEqual([
      { alias_id: working, first_delivered_at: new Date("2026-09-02T00:00:00Z") },
    ]);
    // 0012 drops max_emails_hour: nothing has read it since v1.10.0, and
    // v1.11.0, the rollback target, no longer lists it in its schema.
    const { rows: columns } = await t.pool.query(
      "select 1 from information_schema.columns where table_name = 'email_addresses' and column_name = 'max_emails_hour'",
    );
    expect(columns).toHaveLength(0);
  });
});
