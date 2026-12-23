/**
 * First-bounce notice: tells the owner of a not-yet-working alias that mail
 * bounced because no allow rule matched, and offers a one-tap "Allow
 * <domain>" when that domain authenticated the message.
 *
 * A job runs these phases, each bounded (see `bounds.ts`):
 *
 * 1. Gate and claim, one transaction. The gate passes only for an active
 *    alias that is not working and is either at most 7 days old or owned by
 *    someone who never had mail accepted; any error means no notice. The
 *    claim spends the 24 h window and one of the 3 lifetime claims before
 *    any DNS or Telegram work, so concurrent bounces authenticate and send
 *    once.
 * 2. Raw stage with held MIME: authenticate the header From domain; on an
 *    authenticated pass, store the domain on this claim.
 * 3. Revalidate right before the send: same active alias, owner and routing
 *    version as at the claim, the claim's token still current, still not
 *    working.
 * 4. Send to the owner's private chat, then record the acknowledgement
 *    (not started once shutdown began or the deadline passed).
 *
 * The stop check (shutdown, deadline) runs before every phase, again once a
 * phase's transaction holds its pool client, and between the gate and the
 * claim; a stop inside a transaction rolls it back, so no claim is spent.
 *
 * Rejected-sender notice: the same job, for a raw-stage rejection on an
 * alias that is already working, tells the owner that a sender was
 * rejected. It is on by default and the owner can turn it off for the
 * account. Phase 1 then claims under the owner's advisory lock: at most one
 * notice per alias and sender domain in 7 days and at most 3 per owner in
 * 24 h, and a fresh one-tap token that leaves the first-bounce budget alone.
 * Phases 2 to 4 are shared; revalidation requires the alias to be working
 * and the setting still on (a token replaced by a later claim only drops the
 * one-tap), and no acknowledgement is recorded. Its results
 * are counted in `email_to_telegram_rejection_notices_total`; for the
 * first-bounce counter the job stays "gated", as it always was for a working
 * alias.
 *
 * Logs carry identifiers only, never the sender domain.
 */
import type { Api } from "grammy";
import { InlineKeyboard } from "grammy";
import { createHash, randomBytes } from "crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import { getDb } from "../db/client.js";
import { getApi } from "../telegram/api.js";
import {
  claimActivationNotice,
  claimWorkingAliasNotice,
  readActivationGate,
  readActivationRevalidation,
  recordActivationNoticeSent,
  setActivationDomain,
  type ActivationGateRow,
  type ActivationRevalidationRow,
} from "../db/repos/aliasActivation.js";
import { authenticateSender, type SenderAuthResult } from "../email/authenticateSender.js";
import { isPublicMailboxDomain } from "../email/firstMail.js";
import { parseAllowValue } from "../telegram/allowValue.js";
import {
  CB_ACTIVATION_ALLOW,
  CB_ACTIVATION_RULES,
  CB_FIRST_MAIL_OPEN,
  CB_REJECTION_NOTICES_MUTE,
} from "../telegram/callbacks.js";
import { DEFAULT_LOCALE, getMessages, normalizeLocale, type Messages } from "../i18n/index.js";
import { escapeHtml } from "../utils/html.js";
import { getLogger } from "../utils/logger.js";
import {
  recordActivationNotice,
  recordRejectionNotice,
  type ActivationNoticeResult,
  type ActivationNoticeStage,
  type RejectionNoticeResult,
} from "../observability/metrics.js";
import { NOTICE_BOUNDS, type NoticeBounds } from "./bounds.js";
import {
  ActivationNoticeQueue,
  NoticePhaseStopped,
  type ActivationNoticeJob,
  type ActivationNoticeRequest,
  type NoticeJobContext,
  type NoticeRunner,
} from "./noticeQueue.js";
import { withBoundedTransaction } from "./transaction.js";

type Db = NodePgDatabase<typeof schema>;
type GrammySignal = Parameters<Api["sendMessage"]>[3];

// ─── Pure policy ─────────────────────────────────────────────────────────────

/** Gate: noise control for an alias that has not delivered yet. */
export function passesActivationGate(gate: ActivationGateRow): boolean {
  return (
    gate.status === "active" && !gate.working && (gate.recentlyCreated || gate.ownerNeverAccepted)
  );
}

/**
 * A raw-stage rejection on an active alias that already works: the case for
 * a rejected-sender notice (before the owner's setting is checked).
 */
export function isWorkingAliasRejection(
  gate: ActivationGateRow,
  stage: ActivationNoticeStage,
): boolean {
  return stage === "raw" && gate.status === "active" && gate.working;
}

/**
 * The dedupe key of a rejected-sender notice: hex SHA-256 of the usable
 * header From domain (already lowercased), or of "" when there is none.
 */
export function senderDomainHash(domain: string | null): string {
  return createHash("sha256")
    .update(domain ?? "")
    .digest("hex");
}

/**
 * The header From domain as a rule value, or null when it is not one (an
 * address without a domain, a malformed or non-ASCII domain).
 */
export function usableFromDomain(value: string | null | undefined): string | null {
  if (!value) return null;
  const parsed = parseAllowValue(value);
  return parsed && parsed.matchType === "domain" && parsed.normalized.length <= 253
    ? parsed.normalized
    : null;
}

/**
 * The domain the one-tap button may add: only on an authenticated pass of
 * exactly that header From domain, the evaluator's own bar, and never a public
 * mailbox provider's, which would let all its users in.
 */
export function oneTapDomainFor(auth: SenderAuthResult, headerFromDomain: string): string | null {
  const domain = usableFromDomain(headerFromDomain);
  if (!domain || isPublicMailboxDomain(domain) || auth.status !== "pass") return null;
  if (usableFromDomain(auth.headerFromDomain) !== domain) return null;
  return auth.authenticatedDomains.some((d) => d.trim().toLowerCase() === domain) ? domain : null;
}

export interface NoticeClaim {
  token: string;
  gate: ActivationGateRow;
}

/** activation = first-bounce notice (not working); rejection = rejected sender (working). */
export type NoticeKind = "activation" | "rejection";

/**
 * Revalidation: nothing about the alias or the claim changed since the
 * claim. A first-bounce notice needs the alias still not working and its
 * claim's token still current. A rejected-sender notice needs the alias
 * working and the owner's setting still on; its token may have been
 * replaced by a later notice's claim (a rejection from another domain
 * moments later) or spent, and then it goes out without the one-tap.
 */
export function isStillEligible(
  row: ActivationRevalidationRow | null,
  claim: NoticeClaim,
  kind: NoticeKind = "activation",
): row is ActivationRevalidationRow {
  return (
    row !== null &&
    row.status === "active" &&
    row.ownerId === claim.gate.ownerId &&
    row.chatId === claim.gate.chatId &&
    row.routingVersion === claim.gate.routingVersion &&
    (kind === "activation"
      ? row.token === claim.token && !row.working
      : row.working && row.rejectionNoticesEnabled)
  );
}

/**
 * Without a domain to allow in one tap, the sender may still be let in by
 * sending again: when the alias has no rules, or the sender is at a public
 * mailbox provider, whose exact address the first-mail offer names.
 */
function addFirstMailButton(
  keyboard: InlineKeyboard,
  messages: Messages,
  aliasId: string,
): InlineKeyboard {
  return keyboard.text(messages.firstMail.acceptButton, CB_FIRST_MAIL_OPEN.build(aliasId)).row();
}

export interface ActivationNoticeMessage {
  text: string;
  keyboard: InlineKeyboard;
}

export function buildActivationNotice(
  messages: Messages,
  input: {
    stage: ActivationNoticeStage;
    aliasId: string;
    address: string;
    fromDomain: string | null;
    oneTap: { domain: string; token: string } | null;
  },
): ActivationNoticeMessage {
  const address = escapeHtml(input.address);
  const text =
    input.stage === "preflight"
      ? messages.activationNotice.bouncedNoRules(address)
      : input.fromDomain
        ? messages.activationNotice.bouncedFromDomain(address, escapeHtml(input.fromDomain))
        : messages.activationNotice.bouncedNoSender(address);
  const keyboard = new InlineKeyboard();
  if (input.oneTap) {
    keyboard
      .text(
        messages.activationNotice.allowDomainButton(input.oneTap.domain),
        CB_ACTIVATION_ALLOW.build(input.aliasId, input.oneTap.token),
      )
      .row();
  } else if (
    input.stage === "preflight" ||
    (input.fromDomain !== null && isPublicMailboxDomain(input.fromDomain))
  ) {
    addFirstMailButton(keyboard, messages, input.aliasId);
  }
  keyboard.text(messages.aliasMenu.allowRulesButton, CB_ACTIVATION_RULES.build(input.aliasId));
  return { text, keyboard };
}

/**
 * The rejected-sender notice: the From domain when the mail had a usable
 * one, then one button per row: the one-tap allow (only on an authenticated
 * pass), the allow-rules menu, and "Turn off these notices".
 */
export function buildRejectionNotice(
  messages: Messages,
  input: {
    aliasId: string;
    address: string;
    fromDomain: string | null;
    oneTap: { domain: string; token: string } | null;
  },
): ActivationNoticeMessage {
  const address = escapeHtml(input.address);
  const text = input.fromDomain
    ? messages.rejectionNotice.rejectedFromDomain(address, escapeHtml(input.fromDomain))
    : messages.rejectionNotice.rejectedNoSender(address);
  const keyboard = new InlineKeyboard();
  if (input.oneTap) {
    keyboard
      .text(
        messages.activationNotice.allowDomainButton(input.oneTap.domain),
        CB_ACTIVATION_ALLOW.build(input.aliasId, input.oneTap.token),
      )
      .row();
  } else if (input.fromDomain !== null && isPublicMailboxDomain(input.fromDomain)) {
    addFirstMailButton(keyboard, messages, input.aliasId);
  }
  keyboard
    .text(messages.aliasMenu.allowRulesButton, CB_ACTIVATION_RULES.build(input.aliasId))
    .row()
    .text(messages.rejectionNotice.turnOffButton, CB_REJECTION_NOTICES_MUTE);
  return { text, keyboard };
}

/** 16 random bytes, base64url: 22 characters, no padding, never a `:`. */
export function generateActivationToken(): string {
  return randomBytes(16).toString("base64url");
}

// ─── Job runner ──────────────────────────────────────────────────────────────

export interface NoticeRunnerDeps {
  getDb: () => Db;
  getApi: () => Api | null;
  authenticate: (rawEmail: Buffer, envelopeFrom: string | null) => Promise<SenderAuthResult>;
  generateToken: () => string;
  bounds: NoticeBounds;
}

const DEFAULT_DEPS: NoticeRunnerDeps = {
  getDb: () => getDb(),
  getApi: () => getApi(),
  authenticate: authenticateSender,
  generateToken: generateActivationToken,
  bounds: NOTICE_BOUNDS,
};

export function createNoticeRunner(overrides: Partial<NoticeRunnerDeps> = {}): NoticeRunner {
  const deps: NoticeRunnerDeps = { ...DEFAULT_DEPS, ...overrides };
  return (job, ctx) => runNotice(deps, job, ctx);
}

/** A stop is not a failure: let it reach the queue, which counts it as dropped. */
function rethrowIfStopped(err: unknown): void {
  if (err instanceof NoticePhaseStopped) throw err;
}

type Tx = <T>(work: (tx: Db) => Promise<T>) => Promise<T>;

type PhaseOneResult =
  | { kind: "activation"; claim: NoticeClaim }
  | { kind: "rejection"; claim: NoticeClaim }
  | { kind: "activation_done"; result: "gated" | "not_claimed" }
  | { kind: "rejection_done"; result: "muted" | "deduped" | "capped" };

async function runNotice(
  deps: NoticeRunnerDeps,
  job: ActivationNoticeJob,
  ctx: NoticeJobContext,
): Promise<ActivationNoticeResult> {
  const log = getLogger();
  const db = deps.getDb();
  // Every phase transaction checks again once it holds a pool client: a job
  // that waited for a connection past shutdown or its deadline does nothing,
  // and the throw rolls the transaction back.
  const tx: Tx = (work) =>
    withBoundedTransaction(db, deps.bounds, (t) => {
      ctx.beginPhase();
      return work(t);
    });

  // 1. Gate and claim. Any error here means no notice. Once the gate shows
  //    a rejected-sender case, the outcome belongs to that notice.
  ctx.beginPhase();
  let rejectionCase = false;
  let phaseOne: PhaseOneResult;
  try {
    phaseOne = await tx(async (t): Promise<PhaseOneResult> => {
      const gate = await readActivationGate(t, job.aliasId);
      if (gate && isWorkingAliasRejection(gate, job.stage)) {
        rejectionCase = true;
        if (!gate.rejectionNoticesEnabled) return { kind: "rejection_done", result: "muted" };
        // The last stop before the claim spends budget.
        ctx.beginPhase();
        const token = deps.generateToken();
        const claimed = await claimWorkingAliasNotice(t, {
          ownerId: gate.ownerId,
          aliasId: gate.aliasId,
          domainHash: senderDomainHash(usableFromDomain(job.headerFromDomain)),
          token,
          chatId: gate.chatId,
          routingVersion: gate.routingVersion,
        });
        return claimed === "claimed"
          ? { kind: "rejection", claim: { token, gate } }
          : { kind: "rejection_done", result: claimed };
      }
      if (!gate || !passesActivationGate(gate)) return { kind: "activation_done", result: "gated" };
      // The last stop before the claim spends budget.
      ctx.beginPhase();
      const token = deps.generateToken();
      const won = await claimActivationNotice(t, {
        aliasId: gate.aliasId,
        token,
        chatId: gate.chatId,
        routingVersion: gate.routingVersion,
      });
      return won
        ? { kind: "activation", claim: { token, gate } }
        : { kind: "activation_done", result: "not_claimed" };
    });
  } catch (err: unknown) {
    if (rejectionCase) return finishRejection(rejectionOutcome(err, job, "claim_failed"));
    rethrowIfStopped(err);
    log.warn({ err, aliasId: job.aliasId }, "activation.notice.claim_failed");
    return "failed";
  }

  switch (phaseOne.kind) {
    case "activation_done":
      return phaseOne.result;
    case "rejection_done":
      log.info({ aliasId: job.aliasId, result: phaseOne.result }, "rejection.notice.not_sent");
      return finishRejection(phaseOne.result);
    case "activation":
      return deliverNotice(deps, job, ctx, tx, phaseOne.claim, "activation");
    case "rejection": {
      let result: RejectionNoticeResult;
      try {
        result = await deliverNotice(deps, job, ctx, tx, phaseOne.claim, "rejection");
      } catch (err: unknown) {
        result = rejectionOutcome(err, job, "failed");
      }
      return finishRejection(result);
    }
  }
}

/** A stop is "dropped"; any other error is logged and "failed". */
function rejectionOutcome(
  err: unknown,
  job: ActivationNoticeJob,
  event: string,
): RejectionNoticeResult {
  if (err instanceof NoticePhaseStopped) return "dropped";
  getLogger().warn({ err, aliasId: job.aliasId }, `rejection.notice.${event}`);
  return "failed";
}

/**
 * Counts a rejected-sender notice outcome; for the first-bounce counter the
 * job is "gated", as every working alias was before this notice existed.
 */
function finishRejection(result: RejectionNoticeResult): ActivationNoticeResult {
  recordRejectionNotice(result);
  return "gated";
}

/**
 * Phases 2 to 4 for a claimed notice of either kind. Throws only a
 * NoticePhaseStopped (or an error the caller treats as a failure).
 */
async function deliverNotice(
  deps: NoticeRunnerDeps,
  job: ActivationNoticeJob,
  ctx: NoticeJobContext,
  tx: Tx,
  claim: NoticeClaim,
  kind: NoticeKind,
): Promise<"sent" | "stale" | "failed"> {
  const log = getLogger();
  const event = kind === "activation" ? "activation.notice" : "rejection.notice";
  const ownerId = claim.gate.ownerId;

  // 2. Authenticate the From domain (raw stage, MIME held).
  const fromDomain = job.stage === "raw" ? usableFromDomain(job.headerFromDomain) : null;
  if (fromDomain && job.mime) {
    const mime = job.mime;
    const auth = await ctx.authenticate(() => deps.authenticate(mime, job.envelopeFrom));
    const domain = auth.ok ? oneTapDomainFor(auth.value, fromDomain) : null;
    if (domain) {
      ctx.beginPhase();
      try {
        await tx((t) =>
          setActivationDomain(t, { aliasId: job.aliasId, token: claim.token, domain }),
        );
      } catch (err: unknown) {
        rethrowIfStopped(err);
        // The notice still goes out, without the one-tap button.
        log.warn(
          { err, aliasId: job.aliasId, userId: ownerId.toString() },
          `${event}.domain_store_failed`,
        );
      }
    }
  }

  // 3. Revalidate right before the send.
  ctx.beginPhase();
  let current: ActivationRevalidationRow | null;
  try {
    current = await tx((t) => readActivationRevalidation(t, job.aliasId));
  } catch (err: unknown) {
    rethrowIfStopped(err);
    log.warn(
      { err, aliasId: job.aliasId, userId: ownerId.toString() },
      `${event}.revalidate_failed`,
    );
    return "failed";
  }
  if (!isStillEligible(current, claim, kind)) {
    log.info({ aliasId: job.aliasId, userId: ownerId.toString() }, `${event}.stale`);
    return "stale";
  }

  // 4. Send to the owner's private chat, whatever chat the alias routes to.
  const api = deps.getApi();
  if (!api) return "failed";
  ctx.beginPhase();
  const messages = getMessages(normalizeLocale(current.ownerLocale) ?? DEFAULT_LOCALE);
  // The stored domain belongs to the live token, so only offer the one-tap
  // while that token is this claim's (always true for a first-bounce notice).
  const oneTapDomain =
    fromDomain && current.token === claim.token && current.domain === fromDomain
      ? fromDomain
      : null;
  const oneTap = oneTapDomain ? { domain: oneTapDomain, token: claim.token } : null;
  const notice =
    kind === "activation"
      ? buildActivationNotice(messages, {
          stage: job.stage,
          aliasId: job.aliasId,
          address: current.fullAddress,
          fromDomain,
          oneTap,
        })
      : buildRejectionNotice(messages, {
          aliasId: job.aliasId,
          address: current.fullAddress,
          fromDomain,
          oneTap,
        });
  try {
    await ctx.withSendSignal((signal) =>
      api.sendMessage(
        ownerId.toString(),
        notice.text,
        {
          parse_mode: "HTML",
          reply_markup: notice.keyboard,
          link_preview_options: { is_disabled: true },
        },
        // grammY types its signal with the abort-controller shim; at runtime
        // it bridges any AbortSignal through addEventListener.
        signal as unknown as GrammySignal,
      ),
    );
  } catch (err: unknown) {
    log.warn({ err, aliasId: job.aliasId, userId: ownerId.toString() }, `${event}.send_failed`);
    return "failed";
  }

  // First-bounce only: the budget was spent at claim time; this only records
  // the acknowledgement, and is not started after shutdown or the deadline.
  // The notice is sent either way. A rejected-sender notice has no
  // acknowledgement: its claim row is its whole record.
  if (kind === "activation" && ctx.canStartPhase()) {
    try {
      await tx((t) => recordActivationNoticeSent(t, job.aliasId));
    } catch (err: unknown) {
      if (!(err instanceof NoticePhaseStopped)) {
        log.warn(
          { err, aliasId: job.aliasId, userId: ownerId.toString() },
          "activation.notice.ack_failed",
        );
      }
    }
  }
  log.info(
    {
      aliasId: job.aliasId,
      userId: ownerId.toString(),
      stage: job.stage,
      oneTap: oneTapDomain !== null,
    },
    `${event}.sent`,
  );
  return "sent";
}

// ─── Process-wide queue ──────────────────────────────────────────────────────

let queue: ActivationNoticeQueue | null = null;
/** Set by shutdownActivationNotices(); from then on nothing is admitted or created. */
let stopped = false;

/** The process-wide queue, created on first use; null once shutdown began. */
export function getActivationNoticeQueue(): ActivationNoticeQueue | null {
  if (stopped) return null;
  queue ??= new ActivationNoticeQueue(createNoticeRunner());
  return queue;
}

/** Replaces the process-wide queue and clears the shutdown flag (tests). */
export function setActivationNoticeQueue(next: ActivationNoticeQueue | null): void {
  queue = next;
  stopped = false;
}

function admit(request: ActivationNoticeRequest): void {
  try {
    const current = getActivationNoticeQueue();
    if (!current) {
      recordActivationNotice(request.stage, "dropped");
      return;
    }
    current.admit(request);
  } catch {
    // The notice is best-effort; the inbound response is already sent.
  }
}

/**
 * Raw upload answered with a `sender_not_allowed` bounce. Call after the
 * response is sent. Constant-time, never throws.
 */
export function admitRawSenderRejection(input: {
  aliasId: string;
  headerFromDomain: string | null;
  envelopeFrom: string | null;
  rawMime: Buffer;
}): void {
  try {
    admit({
      stage: "raw",
      aliasId: input.aliasId,
      headerFromDomain: usableFromDomain(input.headerFromDomain),
      envelopeFrom: input.envelopeFrom,
      rawMime: input.rawMime,
    });
  } catch {
    // Best-effort, as above.
  }
}

/**
 * Preflight bounced because the alias has no allow rules. Only the envelope
 * is known there (often a bounce domain), so the notice names no sender.
 * Call after the response is sent. Constant-time, never throws.
 */
export function admitPreflightNoRules(aliasId: string): void {
  admit({
    stage: "preflight",
    aliasId,
    headerFromDomain: null,
    envelopeFrom: null,
    rawMime: null,
  });
}

/**
 * Shutdown hook: from now on every admission is dropped and no queue is
 * created, even when no bounce happened since boot; a running queue stops as
 * in ActivationNoticeQueue.shutdown(). Never throws.
 */
export async function shutdownActivationNotices(): Promise<void> {
  stopped = true;
  try {
    await queue?.shutdown();
  } catch {
    // Shutdown must proceed regardless.
  }
}
