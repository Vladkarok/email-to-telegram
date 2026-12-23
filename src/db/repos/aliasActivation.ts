/**
 * SQL for `alias_activation`: the first-bounce notice, the working marker and
 * the first-mail window.
 *
 * Every notice statement here is a single round trip. The claim is one
 * INSERT … ON CONFLICT DO UPDATE … WHERE, so concurrent bounces on the same
 * alias serialize on the row and exactly one of them wins a claim; the
 * budget and the rolling window are spent at claim time, before any DNS or
 * Telegram work, whatever happens to the send afterwards.
 *
 * Expired tokens and domains are ignored by every read (`expires_at > now()`)
 * and nulled by the cleanup loop.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { and, asc, eq, sql } from "drizzle-orm";
import {
  aliasActivation,
  deliveryLogs,
  emailAddresses,
  senderRejectionNotices,
} from "../schema.js";
import type * as schema from "../schema.js";
import { SIDE_WORK_TIMEOUTS, withBoundedTransaction } from "../boundedTransaction.js";

type Db = NodePgDatabase<typeof schema>;

/** Lifetime claim budget per alias. */
export const ACTIVATION_CLAIM_BUDGET = 3;
/** Minimum hours between two claims on one alias (a claim at exactly this age is allowed). */
export const ACTIVATION_CLAIM_WINDOW_HOURS = 24;
/** How long a claim's one-tap token and stored domain stay valid. */
export const ACTIVATION_TOKEN_TTL_DAYS = 7;
/** An alias at most this old passes the gate even when its owner had mail accepted before. */
export const ACTIVATION_NEW_ALIAS_DAYS = 7;
/** At most this many rejected-sender notices per owner per rolling 24 h. */
export const REJECTION_NOTICE_DAILY_CAP = 3;
/** At most one rejected-sender notice per (alias, sender domain) in this many days. */
export const REJECTION_NOTICE_DEDUPE_DAYS = 7;

function rowsOf<T>(result: unknown): T[] {
  const rows = (result as { rows?: unknown } | null)?.rows;
  return Array.isArray(rows) ? (rows as T[]) : [];
}

function rowCountOf(result: unknown): number {
  return (result as { rowCount?: number | null } | null)?.rowCount ?? 0;
}

/** SQL fragment: does `alias` have a surviving succeeded delivery attempt? */
function succeededAttemptExists(aliasIdColumn: ReturnType<typeof sql.raw>) {
  return sql`exists (
    select 1 from delivery_logs dl
    join delivery_attempts da on da.delivery_log_id = dl.id
    where dl.email_address_id = ${aliasIdColumn} and da.status = 'succeeded'
  )`;
}

// ─── Working-alias marker ────────────────────────────────────────────────────

/**
 * Records that the alias delivered mail once. Idempotent; an existing marker
 * is never moved and the row is not rewritten when it is already set.
 *
 * Runs in its own bounded transaction (5 s statement, 2 s lock wait): it sits
 * on the delivery path, so a row held by a notice claim or a button tap must
 * cost at most a logged failure, never a stalled attachment follow-up or
 * retry cycle. The cleanup loop reconciles a marker that failed.
 */
export async function markAliasFirstDelivered(db: Db, aliasId: string): Promise<void> {
  await withBoundedTransaction(db, SIDE_WORK_TIMEOUTS, (tx) =>
    tx.execute(sql`
      insert into alias_activation (alias_id, first_delivered_at)
      values (${aliasId}, now())
      on conflict (alias_id) do update
        set first_delivered_at = coalesce(alias_activation.first_delivered_at, excluded.first_delivered_at)
        where alias_activation.first_delivered_at is null
    `),
  );
}

/**
 * Sets the marker for every alias that has a surviving succeeded delivery
 * attempt but no marker yet (a marker write that failed, or deliveries made
 * by a build without this feature). Returns the number of markers written.
 */
export async function reconcileFirstDeliveredMarkers(db: Db): Promise<number> {
  const result = await db.execute(sql`
    insert into alias_activation (alias_id, first_delivered_at)
    select dl.email_address_id, min(da.created_at)
    from delivery_attempts da
    join delivery_logs dl on dl.id = da.delivery_log_id
    where da.status = 'succeeded'
      and not exists (
        select 1 from alias_activation aa
        where aa.alias_id = dl.email_address_id and aa.first_delivered_at is not null
      )
    group by dl.email_address_id
    on conflict (alias_id) do update
      set first_delivered_at = excluded.first_delivered_at
      where alias_activation.first_delivered_at is null
  `);
  return rowCountOf(result);
}

/** Nulls the token and the stored domain of every expired claim. */
export async function clearExpiredActivationTokens(db: Db): Promise<number> {
  const result = await db.execute(sql`
    update alias_activation
    set token = null, domain = null
    where expires_at < now() and (token is not null or domain is not null)
  `);
  return rowCountOf(result);
}

// ─── First mail: the window and the offer ────────────────────────────────────

/** How long "Accept the first mail" waits. */
export const FIRST_MAIL_WINDOW_MINUTES = 15;

/** Opens (or restarts) the window of an active alias; false when it is not active. */
export async function openFirstMailWindow(db: Db, aliasId: string): Promise<boolean> {
  const result = await db.execute(sql`
    insert into alias_activation (alias_id, accept_first_until)
    select id, now() + make_interval(mins => ${FIRST_MAIL_WINDOW_MINUTES})
    from email_addresses
    where id = ${aliasId} and status = 'active'
    on conflict (alias_id) do update set accept_first_until = excluded.accept_first_until
  `);
  return rowCountOf(result) > 0;
}

export async function isFirstMailWindowOpen(db: Db, aliasId: string): Promise<boolean> {
  const result = await db.execute(sql`
    select 1 from alias_activation
    where alias_id = ${aliasId} and accept_first_until > now()
  `);
  return rowsOf(result).length > 0;
}

/**
 * Closes the window for the mail it let in and keeps the rule to offer. False
 * when the window is closed already: the caller must not accept the mail.
 */
export async function takeFirstMailWindow(
  db: Db,
  input: { aliasId: string; deliveryLogId: string; sender: string },
): Promise<boolean> {
  const result = await db.execute(sql`
    update alias_activation
    set accept_first_until = null, first_mail_log_id = ${input.deliveryLogId},
        first_mail_sender = ${input.sender}, first_mail_at = now()
    where alias_id = ${input.aliasId} and accept_first_until > now()
  `);
  return rowCountOf(result) > 0;
}

/** The sender to offer for a delivered first mail; null for any other mail and once it is spent. */
export async function findFirstMailOffer(
  db: Db,
  deliveryLogId: string,
): Promise<{ aliasId: string; sender: string } | null> {
  const [row] = await db
    .select({ aliasId: aliasActivation.aliasId, sender: aliasActivation.firstMailSender })
    .from(deliveryLogs)
    .innerJoin(aliasActivation, eq(aliasActivation.aliasId, deliveryLogs.emailAddressId))
    .where(
      and(eq(deliveryLogs.id, deliveryLogId), eq(aliasActivation.firstMailLogId, deliveryLogs.id)),
    );
  return row?.sender ? { aliasId: row.aliasId, sender: row.sender } : null;
}

export async function clearFirstMailOffer(db: Db, deliveryLogId: string): Promise<void> {
  await db
    .update(aliasActivation)
    .set({ firstMailSender: null })
    .where(eq(aliasActivation.firstMailLogId, deliveryLogId));
}

/** Nulls the stored sender of every first mail older than the one-tap lifetime. */
export async function clearExpiredFirstMailSenders(db: Db): Promise<number> {
  const result = await db.execute(sql`
    update alias_activation
    set first_mail_sender = null
    where first_mail_sender is not null
      and first_mail_at < now() - make_interval(days => ${ACTIVATION_TOKEN_TTL_DAYS})
  `);
  return rowCountOf(result);
}

// ─── Notice: gate, claim, domain, revalidation, acknowledgement ──────────────

export interface ActivationGateRow {
  aliasId: string;
  status: string;
  ownerId: bigint;
  chatId: bigint;
  routingVersion: number;
  /** Created at most ACTIVATION_NEW_ALIAS_DAYS ago. */
  recentlyCreated: boolean;
  /** Has the durable marker or a surviving succeeded attempt. */
  working: boolean;
  /** `coalesce(sum(delivered_count), 0) = 0` over the owner's usage months. */
  ownerNeverAccepted: boolean;
  /** The owner's account setting for notices about rejected senders (false without an owner row). */
  rejectionNoticesEnabled: boolean;
}

interface RawGateRow extends Record<string, unknown> {
  alias_id: string;
  status: string;
  owner_id: string;
  chat_id: string;
  routing_version: number;
  recently_created: boolean;
  marked: boolean;
  delivered: boolean;
  owner_never_accepted: boolean;
  rejection_notices_enabled: boolean;
}

/** One statement: everything the gate needs about the alias and its owner. */
export async function readActivationGate(
  db: Db,
  aliasId: string,
): Promise<ActivationGateRow | null> {
  const result = await db.execute(sql`
    select
      a.id as alias_id,
      a.status,
      a.created_by::text as owner_id,
      a.chat_id::text as chat_id,
      a.routing_version,
      a.created_at >= now() - make_interval(days => ${ACTIVATION_NEW_ALIAS_DAYS}) as recently_created,
      exists (
        select 1 from alias_activation aa
        where aa.alias_id = a.id and aa.first_delivered_at is not null
      ) as marked,
      ${succeededAttemptExists(sql.raw("a.id"))} as delivered,
      (
        select coalesce(sum(u.delivered_count), 0) = 0
        from user_usage_months u
        where u.user_id = a.created_by
      ) as owner_never_accepted,
      coalesce(
        (select o.rejection_notices_enabled from users o where o.id = a.created_by),
        false
      ) as rejection_notices_enabled
    from email_addresses a
    where a.id = ${aliasId}
  `);
  const [row] = rowsOf<RawGateRow>(result);
  if (!row) return null;
  return {
    aliasId: row.alias_id,
    status: row.status,
    ownerId: BigInt(row.owner_id),
    chatId: BigInt(row.chat_id),
    routingVersion: Number(row.routing_version),
    recentlyCreated: row.recently_created === true,
    working: row.marked === true || row.delivered === true,
    ownerNeverAccepted: row.owner_never_accepted === true,
    rejectionNoticesEnabled: row.rejection_notices_enabled === true,
  };
}

/**
 * Takes the per-alias claim: inserts the row or, when the alias is still not
 * working, under budget and outside the 24 h window, spends one claim, issues
 * the new token and its expiry, clears the previous claim's domain and
 * snapshots the alias routing. Returns false when no claim was taken.
 */
export async function claimActivationNotice(
  db: Db,
  input: { aliasId: string; token: string; chatId: bigint; routingVersion: number },
): Promise<boolean> {
  const result = await db.execute(sql`
    insert into alias_activation (
      alias_id, claims_used, last_claim_at, first_notice_at, token, expires_at, domain,
      chat_id, routing_version
    )
    values (
      ${input.aliasId}, 1, now(), now(), ${input.token},
      now() + make_interval(days => ${ACTIVATION_TOKEN_TTL_DAYS}), null,
      ${input.chatId}, ${input.routingVersion}
    )
    on conflict (alias_id) do update set
      claims_used = alias_activation.claims_used + 1,
      last_claim_at = now(),
      first_notice_at = coalesce(alias_activation.first_notice_at, now()),
      token = excluded.token,
      expires_at = excluded.expires_at,
      domain = null,
      chat_id = excluded.chat_id,
      routing_version = excluded.routing_version
    where alias_activation.first_delivered_at is null
      and alias_activation.claims_used < ${ACTIVATION_CLAIM_BUDGET}
      and (
        alias_activation.last_claim_at is null
        or alias_activation.last_claim_at <= now() - make_interval(hours => ${ACTIVATION_CLAIM_WINDOW_HOURS})
      )
    returning token
  `);
  return rowsOf<{ token: string }>(result).some((row) => row.token === input.token);
}

/** Stores the authenticated From domain on the claim the token belongs to. */
export async function setActivationDomain(
  db: Db,
  input: { aliasId: string; token: string; domain: string },
): Promise<boolean> {
  const result = await db.execute(sql`
    update alias_activation
    set domain = ${input.domain}
    where alias_id = ${input.aliasId} and token = ${input.token} and expires_at > now()
  `);
  return rowCountOf(result) > 0;
}

export interface ActivationRevalidationRow {
  status: string;
  ownerId: bigint;
  chatId: bigint;
  routingVersion: number;
  fullAddress: string;
  ownerLocale: string | null;
  /** The live token (null when consumed, replaced by nothing, or expired). */
  token: string | null;
  /** The live stored domain (null when unset or expired). */
  domain: string | null;
  working: boolean;
  /** The owner's account setting for notices about rejected senders. */
  rejectionNoticesEnabled: boolean;
}

interface RawRevalidationRow extends Record<string, unknown> {
  status: string;
  owner_id: string;
  chat_id: string;
  routing_version: number;
  full_address: string;
  owner_locale: string | null;
  token: string | null;
  domain: string | null;
  marked: boolean;
  delivered: boolean;
  rejection_notices_enabled: boolean | null;
}

/** One statement: the alias, its claim row and the working check, right before the send. */
export async function readActivationRevalidation(
  db: Db,
  aliasId: string,
): Promise<ActivationRevalidationRow | null> {
  const result = await db.execute(sql`
    select
      a.status,
      a.created_by::text as owner_id,
      a.chat_id::text as chat_id,
      a.routing_version,
      a.full_address,
      u.locale as owner_locale,
      case when aa.expires_at > now() then aa.token end as token,
      case when aa.expires_at > now() then aa.domain end as domain,
      aa.first_delivered_at is not null as marked,
      ${succeededAttemptExists(sql.raw("a.id"))} as delivered,
      u.rejection_notices_enabled
    from email_addresses a
    join alias_activation aa on aa.alias_id = a.id
    left join users u on u.id = a.created_by
    where a.id = ${aliasId}
  `);
  const [row] = rowsOf<RawRevalidationRow>(result);
  if (!row) return null;
  return {
    status: row.status,
    ownerId: BigInt(row.owner_id),
    chatId: BigInt(row.chat_id),
    routingVersion: Number(row.routing_version),
    fullAddress: row.full_address,
    ownerLocale: row.owner_locale,
    token: row.token,
    domain: row.domain,
    working: row.marked === true || row.delivered === true,
    rejectionNoticesEnabled: row.rejection_notices_enabled === true,
  };
}

/**
 * True when the resend hint fits a rule just added by hand: a bounce notice
 * for the alias went out within the one-tap token's lifetime, the alias is
 * active (a paused one bounces again) and still not working (no marker, no
 * succeeded attempt), and this is the first allow rule added since that
 * notice. Call it after the rule is stored. The bounced mail was not kept.
 */
export async function bounceAwaitsResend(db: Db, aliasId: string): Promise<boolean> {
  const result = await db.execute(sql`
    select 1 from alias_activation a
    join email_addresses e on e.id = a.alias_id
    where a.alias_id = ${aliasId}
      and e.status = 'active'
      and a.first_delivered_at is null
      and a.sent_at > now() - make_interval(days => ${ACTIVATION_TOKEN_TTL_DAYS})
      and not ${succeededAttemptExists(sql.raw("a.alias_id"))}
      and (
        select count(*) from allow_rules r
        where r.email_address_id = a.alias_id and r.created_at >= a.sent_at
      ) <= 1
  `);
  return rowsOf(result).length > 0;
}

/** Records an acknowledged send. The budget was spent at claim time. */
export async function recordActivationNoticeSent(db: Db, aliasId: string): Promise<void> {
  await db.execute(sql`
    update alias_activation
    set sent_at = now(), first_sent_at = coalesce(first_sent_at, now())
    where alias_id = ${aliasId}
  `);
}

// ─── Notice for a working alias that rejected a sender ───────────────────────

export type WorkingAliasNoticeClaim = "claimed" | "deduped" | "capped";

/**
 * Claims a rejected-sender notice for a working alias. Must run inside a
 * transaction: it takes the owner's advisory lock (the per-user lock every
 * alias writer takes first), so concurrent rejections for one owner check
 * and spend the limits one at a time.
 *
 * "deduped" when a notice for this alias and domain hash was claimed in the
 * last 7 days, "capped" when the owner had 3 in the last 24 h. Otherwise it
 * records the claim and issues a fresh one-tap token on the alias's
 * `alias_activation` row (clearing the previous claim's domain and
 * snapshotting the alias routing), without touching the first-bounce
 * budget: `claims_used`, `last_claim_at` and `first_notice_at` stay as they
 * are.
 *
 * The limits are read once without the lock, so a burst of rejections that
 * would only be deduped or capped never queues on the owner's lock (and so
 * never holds up the owner's own writes), and again under it.
 */
export async function claimWorkingAliasNotice(
  db: Db,
  input: {
    ownerId: bigint;
    aliasId: string;
    domainHash: string;
    token: string;
    chatId: bigint;
    routingVersion: number;
  },
): Promise<WorkingAliasNoticeClaim> {
  const early = await rejectionNoticeLimitReached(db, input);
  if (early) return early;
  await db.execute(sql`select pg_advisory_xact_lock(${input.ownerId})`);
  const locked = await rejectionNoticeLimitReached(db, input);
  if (locked) return locked;
  await db.execute(sql`
    insert into sender_rejection_notices (user_id, alias_id, domain_hash)
    values (${input.ownerId}, ${input.aliasId}, ${input.domainHash})
  `);
  await db.execute(sql`
    insert into alias_activation (alias_id, token, expires_at, domain, chat_id, routing_version)
    values (
      ${input.aliasId}, ${input.token},
      now() + make_interval(days => ${ACTIVATION_TOKEN_TTL_DAYS}), null,
      ${input.chatId}, ${input.routingVersion}
    )
    on conflict (alias_id) do update set
      token = excluded.token,
      expires_at = excluded.expires_at,
      domain = null,
      chat_id = excluded.chat_id,
      routing_version = excluded.routing_version
  `);
  return "claimed";
}

/** "deduped" or "capped" when a limit stops the claim, else null. */
async function rejectionNoticeLimitReached(
  db: Db,
  input: { ownerId: bigint; aliasId: string; domainHash: string },
): Promise<"deduped" | "capped" | null> {
  const deduped = await db.execute(sql`
    select 1 from sender_rejection_notices
    where alias_id = ${input.aliasId}
      and domain_hash = ${input.domainHash}
      and sent_at > now() - make_interval(days => ${REJECTION_NOTICE_DEDUPE_DAYS})
    limit 1
  `);
  if (rowsOf(deduped).length > 0) return "deduped";
  const recent = await db.execute(sql`
    select count(*)::int as n from sender_rejection_notices
    where user_id = ${input.ownerId}
      and sent_at > now() - make_interval(hours => 24)
  `);
  const [count] = rowsOf<{ n: number }>(recent);
  return Number(count?.n ?? 0) >= REJECTION_NOTICE_DAILY_CAP ? "capped" : null;
}

/** Deletes rejected-sender notice claims older than the dedupe window. */
export async function deleteOldSenderRejectionNotices(db: Db): Promise<number> {
  const result = await db.execute(sql`
    delete from sender_rejection_notices
    where sent_at < now() - make_interval(days => ${REJECTION_NOTICE_DEDUPE_DAYS})
  `);
  return rowCountOf(result);
}

/** The user's rejected-sender notice claims, for /export_me (no domain hash). */
export async function listSenderRejectionNoticesForUser(db: Db, userId: bigint) {
  return db
    .select({
      aliasId: senderRejectionNotices.aliasId,
      sentAt: senderRejectionNotices.sentAt,
    })
    .from(senderRejectionNotices)
    .where(eq(senderRejectionNotices.userId, userId))
    .orderBy(asc(senderRejectionNotices.sentAt));
}

// ─── One-tap button ──────────────────────────────────────────────────────────

export interface ConsumedActivationToken {
  domain: string | null;
  chatId: bigint | null;
  routingVersion: number | null;
}

/**
 * Spends the one-tap token. Only the live token of the alias's latest claim
 * matches; a second tap, an expired token or one replaced by a newer claim
 * returns null.
 */
export async function consumeActivationToken(
  db: Db,
  input: { aliasId: string; token: string },
): Promise<ConsumedActivationToken | null> {
  const result = await db.execute(sql`
    update alias_activation
    set token = null
    where alias_id = ${input.aliasId} and token = ${input.token} and expires_at > now()
    returning domain, chat_id::text as chat_id, routing_version
  `);
  const [row] = rowsOf<{
    domain: string | null;
    chat_id: string | null;
    routing_version: number | null;
  }>(result);
  if (!row) return null;
  return {
    domain: row.domain,
    chatId: row.chat_id == null ? null : BigInt(row.chat_id),
    routingVersion: row.routing_version == null ? null : Number(row.routing_version),
  };
}

// ─── Data rights ─────────────────────────────────────────────────────────────

/** Activation rows of every alias the user owns, deleted aliases included. */
export async function listAliasActivationForOwner(db: Db, userId: bigint) {
  return db
    .select({
      aliasId: aliasActivation.aliasId,
      firstDeliveredAt: aliasActivation.firstDeliveredAt,
      claimsUsed: aliasActivation.claimsUsed,
      lastClaimAt: aliasActivation.lastClaimAt,
      firstNoticeAt: aliasActivation.firstNoticeAt,
      token: aliasActivation.token,
      expiresAt: aliasActivation.expiresAt,
      domain: aliasActivation.domain,
      chatId: aliasActivation.chatId,
      routingVersion: aliasActivation.routingVersion,
      sentAt: aliasActivation.sentAt,
      firstSentAt: aliasActivation.firstSentAt,
      acceptFirstUntil: aliasActivation.acceptFirstUntil,
      firstMailSender: aliasActivation.firstMailSender,
      firstMailAt: aliasActivation.firstMailAt,
    })
    .from(aliasActivation)
    .innerJoin(emailAddresses, eq(emailAddresses.id, aliasActivation.aliasId))
    .where(eq(emailAddresses.createdBy, userId))
    .orderBy(asc(aliasActivation.aliasId));
}

/** The reminder goes out this long after a user's first alias was created… */
export const ACTIVATION_NUDGE_AFTER_HOURS = 48;
/** …and never for a first alias older than this (no reminders for old accounts). */
export const ACTIVATION_NUDGE_MAX_AGE_DAYS = 7;

/**
 * SQL fragment: true while no mail from any of the user's aliases reached
 * the bot (a delivery log of any outcome, the working marker, or accepted
 * mail in the usage counters, which outlive deleted aliases) and no bounce
 * notice went out for any of them.
 */
function noMailOrNoticeFor(userId: ReturnType<typeof sql>) {
  return sql`not exists (
      select 1 from email_addresses e2
      left join alias_activation a on a.alias_id = e2.id
      where e2.created_by = ${userId}
        and (a.first_delivered_at is not null or a.sent_at is not null
             or exists (select 1 from delivery_logs dl where dl.email_address_id = e2.id))
    )
    and not exists (
      select 1 from user_usage_months um
      where um.user_id = ${userId} and um.delivered_count > 0
    )`;
}

export interface ActivationNudgeCandidate {
  userId: bigint;
  locale: string | null;
  aliasId: string;
  fullAddress: string;
  chatId: bigint;
  ruleCount: number;
}

/**
 * Users due the one reminder: never reminded, with a DM open with the bot,
 * whose first alias (of any status) is still active and between 48 h and
 * 7 days old, and none of whose aliases has had mail reach the bot (a
 * delivery log of any outcome) or a bounce notice (that notice already said
 * what to do).
 */
export async function findActivationNudgeCandidates(
  db: Db,
  limit: number,
): Promise<ActivationNudgeCandidate[]> {
  const result = await db.execute(sql`
    with first_alias as (
      select distinct on (e.created_by)
        e.created_by as user_id, e.id, e.full_address, e.chat_id, e.created_at, e.status
      from email_addresses e
      where e.created_by in (
        select created_by from email_addresses
        where created_at > now() - make_interval(days => ${ACTIVATION_NUDGE_MAX_AGE_DAYS})
      )
      order by e.created_by, e.created_at, e.id
    )
    select f.user_id::text as user_id, u.locale, f.id as alias_id, f.full_address,
      f.chat_id::text as chat_id,
      (select count(*) from allow_rules r where r.email_address_id = f.id)::int as rule_count
    from first_alias f
    join users u on u.id = f.user_id
    where f.status = 'active'
      and u.activation_nudged_at is null
      and f.created_at <= now() - make_interval(hours => ${ACTIVATION_NUDGE_AFTER_HOURS})
      and f.created_at > now() - make_interval(days => ${ACTIVATION_NUDGE_MAX_AGE_DAYS})
      and exists (
        select 1 from chats c where c.id = f.user_id and c.type = 'private' and c.is_active
      )
      and ${noMailOrNoticeFor(sql.raw("f.user_id"))}
    order by f.created_at
    limit ${limit}
  `);
  return rowsOf<{
    user_id: string;
    locale: string | null;
    alias_id: string;
    full_address: string;
    chat_id: string;
    rule_count: number;
  }>(result).map((row) => ({
    userId: BigInt(row.user_id),
    locale: row.locale,
    aliasId: row.alias_id,
    fullAddress: row.full_address,
    chatId: BigInt(row.chat_id),
    ruleCount: Number(row.rule_count),
  }));
}

/**
 * Marks the user reminded, if the alias is still active and still nothing
 * reached the bot (mail or a notice may have come since the candidates were
 * read). True for the one caller that set it; the mark is made before the
 * send, so a crash or a failed send never leads to a second reminder.
 */
export async function claimActivationNudge(
  db: Db,
  userId: bigint,
  aliasId: string,
): Promise<boolean> {
  const result = await db.execute(sql`
    update users set activation_nudged_at = now()
    where id = ${userId} and activation_nudged_at is null
      and exists (select 1 from email_addresses e where e.id = ${aliasId} and e.status = 'active')
      and ${noMailOrNoticeFor(sql`${userId}`)}
  `);
  return rowCountOf(result) === 1;
}
