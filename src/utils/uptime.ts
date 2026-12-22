import { randomUUID } from "crypto";
import { readdir, stat, writeFile, unlink } from "fs/promises";
import { join } from "path";
import type { Api } from "grammy";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import type * as schema from "../db/schema.js";
import { countRecentlyLostDeliveries } from "../db/repos/deliveryLogs.js";
import { listPendingRawEmails } from "../storage/disk.js";
import type { TelegramErrorClass } from "../telegram/errorClassifier.js";
import { getLogger } from "./logger.js";
import { retryAsync } from "./retryAsync.js";
import { evaluateInboundStall } from "../observability/inboundHealth.js";

type Db = NodePgDatabase<typeof schema>;

/**
 * How long the worker contract must be failing with no accepted inbound
 * before the uptime check reports inbound as down. Long enough to ride out a
 * brief blip, short enough to catch a real outage within the hour instead of
 * days.
 */
const INBOUND_STALL_WINDOW_MS = 60 * 60 * 1000;

/**
 * Consecutive failing checks a dimension must accumulate before it alerts. At
 * the 5-minute cron interval this rides out a single transient blip (an
 * isolated Telegram 502 or ETIMEDOUT, both observed in production) while still
 * catching a real outage within roughly five minutes.
 */
const ALERT_THRESHOLD = 2;

/** How long a still-failing dimension stays quiet before reminding. */
const REALERT_INTERVAL_MS = 60 * 60 * 1000;

/** Attempts for the Telegram probe, including the first. */
const TELEGRAM_PROBE_ATTEMPTS = 2;
const TELEGRAM_PROBE_RETRY_DELAY_MS = 2000;

/** Upper bound on each healthchecks.io request so a hung endpoint cannot pile up requests. */
const HEALTHCHECKS_TIMEOUT_MS = 10_000;

/** Written by the disk probe; an empty file needs no data block and succeeds on a full disk. */
const DISK_PROBE_BYTES = Buffer.alloc(4096, 0x61);

/** Lost mail within the window that counts as an incident; one or two do not page. */
const LOST_DELIVERIES_THRESHOLD = 3;
const LOST_DELIVERIES_WINDOW_MS = 60 * 60 * 1000;

/**
 * Losses only the recipient can fix: they blocked the bot, removed it from the
 * chat, took away its right to post or closed the topic. On a hosted service
 * every such chat would keep the check failing. The last two arrive as a plain
 * 400, which can also mean a message we built wrong, so they are told apart by
 * Telegram's text and not by the `bad_request` class.
 */
const RECIPIENT_SIDE_LOSSES: {
  errorClasses: readonly TelegramErrorClass[];
  errorTextPattern: string;
} = {
  errorClasses: ["forbidden", "chat_not_found"],
  errorTextPattern: "not enough rights|topic_closed|chat_write_forbidden",
};

/**
 * Oldest pending raw email the check accepts. The retry worker picks these up
 * within minutes; the hour leaves room for mail kept until an alias's sliding
 * hourly cap frees a slot.
 */
const PENDING_RAW_MAX_AGE_MS = 60 * 60 * 1000;

/** A nightly backup is stale after a day plus two hours for the run itself. */
const BACKUP_MAX_AGE_MS = 26 * 60 * 60 * 1000;

/** The dumps scripts/backup.sh leaves in BACKUP_DIR, not its temp files. */
const BACKUP_FILE_RE = /^backup-\d{4}-\d{2}-\d{2}\.sql\.gz(\.etg)?$/;

export interface UptimeConfig {
  healthchecksUrl: string | undefined;
  alertChatId: bigint | undefined;
  /** Directories that must be writable for the service to function. */
  probeDirs?: string[];
  /** Where pending raw emails wait for recovery; unset skips the check. */
  rawEmailDir?: string;
  /** Where nightly backups are written; unset (backups off) skips the check. */
  backupDir?: string;
  /** Leave out mail lost because the recipient does not let the bot post. */
  ignoreRecipientSideLosses?: boolean;
}

/** Keyed by the name shown to the operator. Null: not checked in this run. */
interface ProbeResult {
  db: boolean;
  disk: boolean;
  telegram: boolean;
  inbound: boolean;
  lost_mail: boolean | null;
  pending_mail: boolean;
  backup: boolean;
}

type Dimension = keyof ProbeResult;

interface DimensionState {
  consecutiveFailures: number;
  /** Timestamp of the last alert sent for this dimension, or null if none is outstanding. */
  alertedAt: number | null;
  /**
   * Set when an alerted dimension recovers, cleared only once the all-clear is
   * actually delivered. Kept separate from `alertedAt` so a recovery notice
   * that fails to send is retried on the next check without also suppressing a
   * fresh alert if the dimension goes down again.
   */
  pendingRecoveryNotice: boolean;
}

function freshState(): Record<Dimension, DimensionState> {
  const initial = (): DimensionState => ({
    consecutiveFailures: 0,
    alertedAt: null,
    pendingRecoveryNotice: false,
  });
  return {
    db: initial(),
    disk: initial(),
    telegram: initial(),
    inbound: initial(),
    lost_mail: initial(),
    pending_mail: initial(),
    backup: initial(),
  };
}

/**
 * Per-dimension alert state, held in memory like the inbound counters in
 * `observability/inboundHealth.ts`. Deliberately not persisted: the health
 * check must keep working when the database is the failing dimension, so it
 * cannot depend on a write path. A restart mid-outage re-alerts, which is the
 * safe direction to fail.
 */
let alertState = freshState();

const startedAtMs = Date.now();
let backupFailedAtMs: number | null = null;

/** Records how a nightly backup run ended; the next uptime check reads it. */
export function noteBackupResult(ok: boolean, nowMs: number = Date.now()): void {
  backupFailedAtMs = ok ? null : nowMs;
}

export function resetUptimeAlertStateForTests(): void {
  alertState = freshState();
  backupFailedAtMs = null;
}

async function probeDb(db: Db): Promise<boolean> {
  try {
    await db.execute(sql`SELECT 1`);
    return true;
  } catch (err: unknown) {
    getLogger().error({ err }, "uptime check: DB connectivity failed");
    return false;
  }
}

async function probeDisk(dirs: string[]): Promise<boolean> {
  // A real write+delete probe detects full disks and out-of-inodes failures
  // that fs.access(W_OK) would miss (permissions look fine but writes fail).
  const results = await Promise.all(
    dirs.map(async (dir) => {
      // UUID makes the filename unique per invocation so overlapping uptime checks
      // (5-min cron firing while a previous check is still running) don't race on
      // the same path and produce false ENOENT errors.
      const probeFile = join(dir, `.uptime-probe-${process.pid}-${randomUUID()}`);
      try {
        await writeFile(probeFile, DISK_PROBE_BYTES);
        await unlink(probeFile);
        return true;
      } catch (err: unknown) {
        getLogger().error({ err, dir }, "uptime check: disk write probe failed");
        // Best-effort cleanup if write succeeded but unlink failed
        await unlink(probeFile).catch(() => undefined);
        return false;
      }
    }),
  );
  return results.every(Boolean);
}

async function probeLostMail(db: Db, ignoreRecipientSide: boolean): Promise<boolean> {
  try {
    const lost = await countRecentlyLostDeliveries(
      db,
      new Date(Date.now() - LOST_DELIVERIES_WINDOW_MS),
      ignoreRecipientSide ? RECIPIENT_SIDE_LOSSES : null,
    );
    if (lost < LOST_DELIVERIES_THRESHOLD) return true;
    getLogger().error({ lost }, "uptime check: deliveries permanently failed in the last hour");
    return false;
  } catch (err: unknown) {
    getLogger().error({ err }, "uptime check: lost deliveries query failed");
    return false;
  }
}

async function probePendingMail(rawEmailDir: string): Promise<boolean> {
  try {
    const cutoffMs = Date.now() - PENDING_RAW_MAX_AGE_MS;
    // An unreadable timestamp counts as old, as in the retry worker.
    const overdue = (await listPendingRawEmails(rawEmailDir)).filter(
      (pending) => !(Date.parse(pending.createdAt) >= cutoffMs),
    );
    if (overdue.length === 0) return true;
    getLogger().error(
      { overdue: overdue.length },
      "uptime check: pending raw emails are not being recovered",
    );
    return false;
  } catch (err: unknown) {
    getLogger().error({ err }, "uptime check: pending raw email scan failed");
    return false;
  }
}

/**
 * Fails when the last run failed or the newest dump is stale. The dump's age
 * also covers what no exit code reports: a run that hangs, or a process that
 * was down at 02:00. A dump newer than the failed run (made by hand) clears
 * the failure. Without any dump the age counts from process start, so a new
 * install is not reported before its first night.
 */
async function probeBackup(backupDir: string): Promise<boolean> {
  try {
    const dumps = (await readdir(backupDir)).filter((name) => BACKUP_FILE_RE.test(name));
    const mtimes = await Promise.all(
      dumps.map(async (name) => (await stat(join(backupDir, name))).mtimeMs),
    );
    const newestMs = mtimes.length > 0 ? Math.max(...mtimes) : null;
    const failed = backupFailedAtMs !== null && (newestMs === null || newestMs <= backupFailedAtMs);
    const stale = Date.now() - (newestMs ?? startedAtMs) > BACKUP_MAX_AGE_MS;
    if (!failed && !stale) return true;
    getLogger().error(
      { failed, stale, newestBackupAt: newestMs === null ? null : new Date(newestMs) },
      "uptime check: nightly backup failed or is stale",
    );
    return false;
  } catch (err: unknown) {
    getLogger().error({ err }, "uptime check: backup check failed");
    return false;
  }
}

async function probeTelegram(api: Api): Promise<boolean> {
  // Retried because this is the only probe crossing the public internet, and
  // the Telegram API returns isolated 502s. db and disk are local calls; a
  // failure there is real and the consecutive-check threshold covers them.
  try {
    await retryAsync(() => api.getMe(), {
      attempts: TELEGRAM_PROBE_ATTEMPTS,
      delaysMs: [TELEGRAM_PROBE_RETRY_DELAY_MS],
    });
    return true;
  } catch (err: unknown) {
    getLogger().error({ err }, "uptime check: Telegram API probe failed");
    return false;
  }
}

/**
 * Folds this run's probe results into the debounce state and decides what the
 * operator should be told. Splitting the decision from the send keeps the
 * state transitions testable and makes the "only mark alerted once the send
 * succeeds" rule explicit at the call site.
 */
function decideNotifications(
  result: ProbeResult,
  now: number,
): { toAlert: Dimension[]; recovered: Dimension[]; outage: Dimension[] } {
  const toAlert: Dimension[] = [];
  const recovered: Dimension[] = [];
  // Every dimension at or over the threshold, independent of `alertedAt`, so
  // an undelivered Telegram alert cannot suppress the external fail signal.
  const outage: Dimension[] = [];

  for (const [dimension, ok] of Object.entries(result) as [Dimension, boolean | null][]) {
    // Unknown is neither a failure nor a recovery: the state waits.
    if (ok === null) continue;
    const state = alertState[dimension];

    if (ok) {
      // Only announce recovery for dimensions the operator was actually paged
      // about; a blip that never alerted needs no all-clear.
      if (state.alertedAt !== null) {
        state.pendingRecoveryNotice = true;
        state.alertedAt = null;
      }
      if (state.pendingRecoveryNotice) recovered.push(dimension);
      state.consecutiveFailures = 0;
      continue;
    }

    state.consecutiveFailures += 1;
    if (state.consecutiveFailures < ALERT_THRESHOLD) continue;
    outage.push(dimension);

    const due = state.alertedAt === null || now - state.alertedAt >= REALERT_INTERVAL_MS;
    if (due) toAlert.push(dimension);
  }

  return { toAlert, recovered, outage };
}

/** Appends `/fail` to the ping URL path, preserving any query string. */
export function healthchecksFailUrl(pingUrl: string): string {
  const url = new URL(pingUrl);
  url.pathname = `${url.pathname.replace(/\/+$/, "")}/fail`;
  return url.toString();
}

/**
 * Runs on a cron schedule:
 * 1. Checks DB connectivity.
 * 2. Checks that configured directories are writable.
 * 3. Checks Telegram API reachability.
 * 4. Checks for silent failures: inbound that cannot get in, mail lost in the
 *    last hour, pending raw emails nobody recovers, a failed or stale backup.
 * 5. On all-healthy — pings healthchecks.io URL if configured. On any
 *    dimension failing ALERT_THRESHOLD consecutive checks — POSTs its `/fail`
 *    endpoint instead, naming the failing dimensions. Neither depends on
 *    Telegram, so the operator hears about a Telegram outage too.
 * 6. On a dimension failing ALERT_THRESHOLD consecutive checks — sends a
 *    Telegram alert to ALERT_CHAT_ID if configured, then stays quiet about
 *    that dimension until it recovers or REALERT_INTERVAL_MS elapses.
 * 7. On an alerted dimension recovering — sends a recovery notice.
 */
export async function runUptimeCheck(db: Db, api: Api | null, config: UptimeConfig): Promise<void> {
  const log = getLogger();

  const [dbOk, diskOk, telegramOk, pendingMailOk, backupOk] = await Promise.all([
    probeDb(db),
    config.probeDirs && config.probeDirs.length > 0 ? probeDisk(config.probeDirs) : true,
    api ? probeTelegram(api) : true,
    config.rawEmailDir ? probePendingMail(config.rawEmailDir) : true,
    config.backupDir ? probeBackup(config.backupDir) : true,
  ]);
  // With the database down the count is unknown, and `db` already says why.
  const lostMailOk = dbOk
    ? await probeLostMail(db, config.ignoreRecipientSideLosses ?? false)
    : null;

  // Synchronous: reads in-memory inbound counters fed by recordRawInbound and
  // the preflight route.
  // Catches "app healthy but no mail can get in" (e.g. a worker↔app signature
  // contract mismatch), which the db/disk/telegram probes cannot see.
  const inboundOk = !evaluateInboundStall(INBOUND_STALL_WINDOW_MS).stalled;

  const result: ProbeResult = {
    db: dbOk,
    disk: diskOk,
    telegram: telegramOk,
    inbound: inboundOk,
    lost_mail: lostMailOk,
    pending_mail: pendingMailOk,
    backup: backupOk,
  };
  const allOk = Object.values(result).every((ok) => ok === true);
  const now = Date.now();
  const { toAlert, recovered, outage } = decideNotifications(result, now);

  if (!allOk) log.error({ result }, "uptime check: one or more probes failed");

  if (config.healthchecksUrl) {
    // Fixed text and dimension names only: the privacy page promises
    // healthchecks.io receives no message content or user PII.
    if (allOk) {
      fetch(config.healthchecksUrl, {
        signal: AbortSignal.timeout(HEALTHCHECKS_TIMEOUT_MS),
      }).catch((err: unknown) => {
        log.warn({ err }, "uptime check: healthchecks ping failed");
      });
    } else if (outage.length > 0) {
      fetch(healthchecksFailUrl(config.healthchecksUrl), {
        method: "POST",
        body: `health probe failed: ${outage.join(", ")}`,
        signal: AbortSignal.timeout(HEALTHCHECKS_TIMEOUT_MS),
      }).catch((err: unknown) => {
        log.warn({ err }, "uptime check: healthchecks fail signal failed");
      });
    }
  }

  if (!api || !config.alertChatId) return;
  const chatId = Number(config.alertChatId);

  if (recovered.length > 0) {
    const sent = await sendOperatorMessage(
      api,
      chatId,
      `✅ <b>email-to-telegram</b>: recovered (${recovered.join(", ")}).`,
      "recovery notice",
    );
    // Same rule as alerts: an all-clear the operator never received has not
    // been delivered, so keep it queued for the next check.
    if (sent) {
      for (const dimension of recovered) alertState[dimension].pendingRecoveryNotice = false;
    }
  }

  if (toAlert.length > 0) {
    const sent = await sendOperatorMessage(
      api,
      chatId,
      `🚨 <b>email-to-telegram</b>: health probe failed (${toAlert.join(", ")}). Service may be degraded.`,
      "alert",
    );
    // Record the alert only once it is actually delivered. Marking on attempt
    // would let a failed send swallow a real outage until the re-alert
    // interval elapsed.
    if (sent) {
      for (const dimension of toAlert) alertState[dimension].alertedAt = now;
    }
  }
}

async function sendOperatorMessage(
  api: Api,
  chatId: number,
  text: string,
  kind: string,
): Promise<boolean> {
  try {
    await api.sendMessage(chatId, text, { parse_mode: "HTML" });
    return true;
  } catch (err: unknown) {
    getLogger().error({ err, kind }, "uptime check: failed to send Telegram operator message");
    return false;
  }
}
