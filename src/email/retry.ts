import type { Api } from "grammy";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import { deliverQueuedEmail } from "./pipeline.js";
import { queueInboundEmail, rejectionPolicy } from "./inboundAdmission/index.js";
import { refundAcceptedEmail } from "../billing/usageRefund.js";
import { notifyApproachingMonthlyLimit } from "../billing/quotaNotifier.js";
import { UnparseableEmailError } from "./mailParsing.js";
import { parseEmail } from "./parser.js";
import type { ParsedEmail } from "./types.js";
import { cleanEmailBody } from "./cleaner.js";
import type { DeliverySettings } from "./deliverySettings.js";
import { closeUnpreparedDeliveryLog, prepareDeliveryAttachments } from "./deliveryAttachments.js";
import {
  findLogsNeedingRetry,
  claimDeliveryLogForRetry,
  findDeliveryLogByRawEmailPath,
  closeDeliveryLogPermanentlyFailed,
  resetDeliveryLogAfterError,
} from "../db/repos/deliveryLogs.js";
import {
  countAttemptsByLog,
  countCountedFailedAttemptsByLog,
} from "../db/repos/deliveryAttempts.js";
import { readAttemptRoute } from "./deliveryRoute.js";
import {
  privacyViewExpiresAt,
  renderAttemptMessage,
  runDeliveryAttempt,
  sendFailureLogFields,
} from "./deliveryAttempt.js";
import {
  readRawEmail,
  listPendingRawEmails,
  deletePendingRawEmailMeta,
  discardPendingRawEmail,
  setPendingRawEmailCrashCount,
  isMissingFileError,
  type PendingRawEmailMeta,
} from "../storage/disk.js";
import { getLogger } from "../utils/logger.js";
import { parseStorageEncryptionMode } from "../security/encryption.js";
import { liveRawEmailTracker, pipelineTracker } from "../utils/inFlight.js";
import {
  recordDeliveryLost,
  recordRetryAttempt,
  recordTelegramSendFailure,
} from "../observability/metrics.js";
import { isBotHealthy } from "../telegram/health.js";
import { UNCOUNTED_RETRY_ERROR_CLASSES } from "../telegram/errorClassifier.js";

type Db = NodePgDatabase<typeof schema>;

// Budget of *counted* failed attempts (chat/message-level errors) before a
// delivery is closed as permanently_failed. Global-transient failures
// (Telegram down, network, flood-wait) do not consume this budget — those
// deliveries stay retryable until their raw email TTL expires.
const MAX_RETRIES = 3;
const STALE_DELIVERY_MS = 2 * 60 * 1000;
// A "processing" log is only retried once its processing_started_at is older
// than this — well beyond any realistic delivery time (Telegram sends plus
// flood-wait) — so the retry worker never races a live in-progress delivery.
const PROCESSING_STALE_MS = 10 * 60 * 1000;
// A pending raw email younger than this is left alone. A live request that
// takes longer is covered by liveRawEmailTracker: recovery racing it would
// delete, as a duplicate, the raw file the winner's delivery log points to.
const PENDING_RAW_MIN_AGE_MS = 2 * 60 * 1000;
// A pending raw email whose processing took the process down this often is
// given up on, so one mail cannot keep the service in a crash loop.
const MAX_PENDING_RAW_CRASHES = 3;

// A privacy alert is sent only while its view link has at least this long to
// live: longer than its send can take (three 30 s timeouts and the backoff),
// so the link still opens when the alert arrives.
const MIN_VIEW_LINK_LIFE_MS = 5 * 60 * 1000;

export interface RetryWorkerOptions {
  settings: DeliverySettings;
  /** Where pending raw emails are recovered from; recovery is skipped without it. */
  rawEmailDir?: string;
  /** Checked before each claim, each pending file and each queueing; true ends the run there. */
  shouldStop?: () => boolean;
}

export async function runRetryWorker(
  db: Db,
  api: Api | null,
  { settings, rawEmailDir, shouldStop = () => false }: RetryWorkerOptions,
): Promise<void> {
  if (!api) return;

  const log = getLogger();

  // The polling restart loop probes Telegram every few seconds while it is
  // down; sending now would only burn the 30s API timeout per log. Nothing is
  // lost by waiting: transient failures do not consume retry budget and the
  // logs stay retryable until their raw email TTL expires.
  if (!isBotHealthy()) {
    log.info("retry worker: skipping cycle while the Telegram API is unreachable");
    return;
  }

  if (rawEmailDir) {
    await recoverPendingRawEmails(db, api, { settings, rawEmailDir, shouldStop });
  }

  const now = Date.now();
  const retryableLogs = await findLogsNeedingRetry(
    db,
    new Date(now - STALE_DELIVERY_MS),
    new Date(now - PROCESSING_STALE_MS),
  );

  if (retryableLogs.length === 0) return;

  log.info({ count: retryableLogs.length }, "retry worker: processing retryable deliveries");

  for (const deliveryLog of retryableLogs) {
    if (shouldStop()) {
      log.info("retry worker: stopping before the next claim");
      return;
    }
    if (pipelineTracker.isActive(deliveryLog.id)) continue;

    const claimed = await claimDeliveryLogForRetry(db, deliveryLog.id);
    if (!claimed) continue;

    try {
      await pipelineTracker.runFor(deliveryLog.id, () =>
        retryDelivery(db, api, deliveryLog, settings),
      );
    } catch (err: unknown) {
      log.error({ err, deliveryLogId: deliveryLog.id }, "retry worker: unexpected error");
      await resetDeliveryLogAfterError(db, deliveryLog.id).catch((statusErr: unknown) => {
        log.error(
          { err: statusErr, deliveryLogId: deliveryLog.id },
          "retry worker: failed to reset delivery status after error",
        );
      });
    }
  }
}

/** Runs the retry worker for the cron, one run at a time, and stops it at shutdown. */
export interface RetryRunner {
  /** A cron tick: starts a run unless one is still active or a stop was requested. */
  tick(): void;
  /** Stops claiming: the active run ends after the delivery in progress. */
  stop(): void;
  /** Settles when the active run has ended; at once when none is active. */
  activeRun(): Promise<void>;
  isActive(): boolean;
}

export function createRetryRunner(run: (shouldStop: () => boolean) => Promise<void>): RetryRunner {
  let active: Promise<void> | null = null;
  let stopped = false;
  const shouldStop = (): boolean => stopped;

  return {
    tick() {
      if (stopped) return;
      if (active) {
        // A run works through its list in sequence; a second one would claim
        // the same backlog. Newly due logs wait for the next tick after it.
        getLogger().info("retry.run.overlap_skipped");
        return;
      }
      active = run(shouldStop)
        .catch((err: unknown) => {
          getLogger().error({ err }, "retry worker error");
        })
        .finally(() => {
          active = null;
        });
    },
    stop() {
      stopped = true;
    },
    activeRun() {
      return active ?? Promise.resolve();
    },
    isActive() {
      return active !== null;
    },
  };
}

async function recoverPendingRawEmails(
  db: Db,
  api: Api,
  opts: { settings: DeliverySettings; rawEmailDir: string; shouldStop: () => boolean },
): Promise<void> {
  const log = getLogger();
  const pendingRawEmails = await listPendingRawEmails(opts.rawEmailDir);

  const maxAgeMs = opts.settings.rawEmailTtlHours * 60 * 60 * 1000;

  for (const pendingEmail of pendingRawEmails) {
    if (opts.shouldStop()) {
      log.info("retry worker: stopping before the next pending raw email");
      return;
    }
    if (liveRawEmailTracker.isActive(pendingEmail.rawEmailPath)) continue;
    // An earlier discard of this rejected mail failed to unlink the .eml:
    // retry the discard only, never admit (and charge) it again.
    if (pendingEmail.discardOnly === true) {
      await discardPendingRawEmail(pendingEmail.rawEmailPath).catch((err: unknown) => {
        log.warn(
          { err, rawEmailPath: pendingEmail.rawEmailPath },
          "retry worker: failed to delete rejected raw email",
        );
      });
      continue;
    }
    // A missing or unreadable timestamp gives NaN, which fails both age checks:
    // such mail is recovered now and never expires unread. Admission refuses it
    // if it does not name its alias either.
    const ageMs = Date.now() - Date.parse(pendingEmail.createdAt);
    if (ageMs < PENDING_RAW_MIN_AGE_MS) continue;
    try {
      const existingLog = await findDeliveryLogByRawEmailPath(db, pendingEmail.rawEmailPath);
      if (existingLog) {
        await deletePendingRawEmailMeta(pendingEmail.rawEmailPath);
        continue;
      }

      // Only now that no delivery log owns the file may it be given up on.
      const crashCount = pendingEmail.crashCount ?? 0;
      if (crashCount >= MAX_PENDING_RAW_CRASHES) {
        await giveUpPendingRawEmail(pendingEmail, "recovery_crash");
        continue;
      }
      if (ageMs > maxAgeMs) {
        await giveUpPendingRawEmail(pendingEmail, "recovery_expired");
        continue;
      }

      let rawEmail: Buffer;
      try {
        rawEmail = await readRawEmail(pendingEmail.rawEmailPath, {
          rawEmailEncryptionMode: pendingEmail.rawEmailEncryptionMode ?? null,
          rawEmailWrappedDek: pendingEmail.rawEmailWrappedDek ?? null,
          rawEmailKekKeyId: pendingEmail.rawEmailKekKeyId ?? null,
        });
      } catch (err: unknown) {
        if (isMissingFileError(err)) {
          await deletePendingRawEmailMeta(pendingEmail.rawEmailPath);
          continue;
        }
        throw err;
      }

      // The lookup and the read awaited; a shutdown that began meanwhile
      // must not queue (and charge) new work.
      if (opts.shouldStop()) {
        log.info("retry worker: stopping before queueing a pending raw email");
        return;
      }
      // Counted before the mail is parsed and taken back after any outcome, a
      // thrown error included: what stays is what killed the process.
      if (!(await setPendingRawEmailCrashCount(pendingEmail.rawEmailPath, crashCount + 1))) {
        // Discarded since the scan, by the erasure of its owner's account.
        continue;
      }
      const queued = await queueInboundEmail(db, {
        rawEmail,
        rawEmailPath: pendingEmail.rawEmailPath,
        localPart: pendingEmail.localPart,
        recipientDomain: pendingEmail.recipientDomain ?? undefined,
        acceptedFor: pendingEmail,
        envelopeFrom: pendingEmail.envelopeFrom ?? undefined,
        correlationId: pendingEmail.correlationId,
        rawEmailEncryption: {
          encryptionMode: parseStorageEncryptionMode(
            pendingEmail.rawEmailEncryptionMode,
            "pending raw email",
          ),
          wrappedDek: pendingEmail.rawEmailWrappedDek ?? null,
          kekKeyId: pendingEmail.rawEmailKekKeyId ?? null,
          encryptedAt: null,
        },
      }).catch(async (err: unknown) => {
        await resetCrashCount(pendingEmail);
        throw err;
      });

      if (!queued.queued) {
        if (rejectionPolicy(queued.result.reason).deleteInRecovery) {
          // .eml first; a failure keeps the pending metadata, marked
          // discard-only, for the next run.
          await discardPendingRawEmail(pendingEmail.rawEmailPath).catch((err: unknown) => {
            log.warn(
              { err, rawEmailPath: pendingEmail.rawEmailPath },
              "retry worker: failed to delete rejected raw email",
            );
          });
        } else {
          log.warn(
            { rawEmailPath: pendingEmail.rawEmailPath, reason: queued.result.reason },
            "retry worker: keeping pending raw email for a later retry",
          );
          await resetCrashCount(pendingEmail);
        }
        continue;
      }

      await deletePendingRawEmailMeta(pendingEmail.rawEmailPath);

      // Recovery charges usage exactly like live ingress, so it must also be
      // able to trigger the approaching-limit warning — a recovered batch can
      // carry a user through the 80–99% band that live traffic never sees.
      const ownerId = queued.job.deliveryLog.userId;
      if (ownerId != null && queued.usage) {
        void notifyApproachingMonthlyLimit(
          db,
          api,
          ownerId,
          queued.usage.month,
          queued.usage.deliveredCount,
        );
      }

      await pipelineTracker.runFor(queued.job.deliveryLog.id, () =>
        deliverQueuedEmail(db, api, queued.job, opts.settings),
      );
    } catch (err: unknown) {
      log.error(
        { err, rawEmailPath: pendingEmail.rawEmailPath },
        "retry worker: failed to recover pending raw email",
      );
    }
  }
}

/** Best effort: a count left behind only brings giving up on the mail closer. */
async function resetCrashCount({ rawEmailPath }: PendingRawEmailMeta): Promise<void> {
  await setPendingRawEmailCrashCount(rawEmailPath, 0).catch((err: unknown) => {
    getLogger().warn({ err, rawEmailPath }, "retry worker: failed to reset the crash count");
  });
}

/**
 * Deletes a pending raw email that will never be queued and counts it as lost.
 * It never had a delivery log, so there is no quota charge to refund. A failed
 * delete leaves a discard-only record: counted here, and only deleted later.
 */
async function giveUpPendingRawEmail(
  { rawEmailPath, correlationId, createdAt }: PendingRawEmailMeta,
  stage: "recovery_crash" | "recovery_expired",
): Promise<void> {
  const log = getLogger();
  log.error(
    { rawEmailPath, correlationId, createdAt, stage },
    "retry worker: giving up on pending raw email",
  );
  recordDeliveryLost(stage);
  await discardPendingRawEmail(rawEmailPath).catch((err: unknown) => {
    log.warn({ err, rawEmailPath }, "retry worker: failed to delete given-up raw email");
  });
}

async function retryDelivery(
  db: Db,
  api: Api,
  deliveryLog: {
    id: string;
    emailAddressId: string;
    userId: bigint | null;
    rawEmailPath: string | null;
    receivedAt: Date;
    rawEmailEncryptionMode: string | null;
    rawEmailWrappedDek: string | null;
    rawEmailKekKeyId: string | null;
  },
  settings: DeliverySettings,
): Promise<void> {
  const log = getLogger();

  // Marks the log permanently failed and refunds the monthly-quota charge the
  // acceptance path took: the user never received this email, so it must not
  // count against their plan. Counted only when this close ended the log:
  // a log another writer already closed was counted there.
  const afterClosedPermanentlyFailed = async (): Promise<void> => {
    recordRetryAttempt("permanently_failed");
    recordDeliveryLost("retry");
    await refundAcceptedEmail(db, {
      deliveryLogId: deliveryLog.id,
      userId: deliveryLog.userId,
      receivedAt: deliveryLog.receivedAt,
    });
  };
  const closePermanentlyFailed = async (): Promise<void> => {
    const closed = await closeDeliveryLogPermanentlyFailed(db, deliveryLog.id);
    if (!closed) return;
    await afterClosedPermanentlyFailed();
  };

  const closeUnsent = async (): Promise<void> => {
    const released = await closeUnsentUnpreparedLog(db, deliveryLog, settings.attachmentDir);
    if (released.handled) {
      if (released.closed) await afterClosedPermanentlyFailed();
    } else {
      await closePermanentlyFailed();
    }
  };

  if (!deliveryLog.rawEmailPath) {
    await closePermanentlyFailed();
    return;
  }

  const attempts = await countAttemptsByLog(db, deliveryLog.id);
  const countedFailures = await countCountedFailedAttemptsByLog(
    db,
    deliveryLog.id,
    UNCOUNTED_RETRY_ERROR_CLASSES,
  );
  if (countedFailures >= MAX_RETRIES) {
    log.warn(
      { deliveryLogId: deliveryLog.id, attempts, countedFailures },
      "retry worker: max retries reached",
    );
    await closePermanentlyFailed();
    return;
  }

  // The attempt's ONE fresh alias read: it both revalidates the alias
  // (may have been paused/deleted since original delivery) and freezes the
  // route every send of this attempt must use — text, photos, fallback,
  // and the attempt record. A move/migration lands on the next attempt.
  const attemptRoute = await readAttemptRoute(db, deliveryLog.emailAddressId);
  if (!attemptRoute.ok) {
    log.warn(
      { deliveryLogId: deliveryLog.id, aliasStatus: attemptRoute.aliasStatus ?? undefined },
      "retry worker: alias unavailable, giving up",
    );
    await closeUnsent();
    return;
  }
  const { alias, route } = attemptRoute;
  const privacyMode = alias.privacyModeEnabled ?? false;

  // Plan retention can keep the raw email longer than its view link lives. An
  // alert whose link no longer opens is not a delivery.
  const viewExpiresAt = privacyViewExpiresAt(deliveryLog.receivedAt, settings.rawEmailTtlHours);
  const viewLinkExpiring = (): boolean =>
    privacyMode && viewExpiresAt.getTime() - Date.now() < MIN_VIEW_LINK_LIFE_MS;
  if (viewLinkExpiring()) {
    log.warn({ deliveryLogId: deliveryLog.id }, "retry worker: view link expired, giving up");
    await closeUnsent();
    return;
  }

  // Re-read and re-parse raw email. Only a missing file is a lost mail; any
  // other read error (EIO, a failed decrypt) may pass, so it propagates and
  // the worker resets the log to `failed` for the next cycle.
  let rawEmail: Buffer;
  try {
    rawEmail = await readRawEmail(deliveryLog.rawEmailPath, {
      rawEmailEncryptionMode: deliveryLog.rawEmailEncryptionMode,
      rawEmailWrappedDek: deliveryLog.rawEmailWrappedDek,
      rawEmailKekKeyId: deliveryLog.rawEmailKekKeyId,
    });
  } catch (err: unknown) {
    if (!isMissingFileError(err)) throw err;
    log.error({ err, deliveryLogId: deliveryLog.id }, "retry worker: raw email file missing");
    await closePermanentlyFailed();
    return;
  }

  let parsed: ParsedEmail;
  try {
    parsed = await parseEmail(rawEmail, rawEmail.length);
  } catch (err: unknown) {
    // Accepted before the parser refused such mail; no later retry can differ.
    if (!(err instanceof UnparseableEmailError)) throw err;
    log.error({ err, deliveryLogId: deliveryLog.id }, "retry worker: raw email unparseable");
    await closePermanentlyFailed();
    return;
  }

  // Stores the attachments if the first attempt never did (it was deferred
  // over the in-flight cap, or the process died after the 202); otherwise
  // reuses the stored rows.
  const prepared = await prepareDeliveryAttachments(db, {
    path: "retry",
    log,
    deliveryLogId: deliveryLog.id,
    aliasId: alias.id,
    ownerId: deliveryLog.userId ?? alias.createdBy,
    privacyMode,
    attachments: parsed.attachments,
    settings,
  });
  if (!prepared.ok) {
    log.warn({ deliveryLogId: deliveryLog.id }, "retry worker: alias unavailable, giving up");
    if (prepared.reason === "user_deleted" && prepared.closed) {
      await afterClosedPermanentlyFailed();
    } else {
      await closePermanentlyFailed();
    }
    return;
  }

  if (parsed.textBody) {
    parsed.textBody = cleanEmailBody(parsed.textBody);
  }
  const rendered = await renderAttemptMessage(db, {
    privacyMode,
    renderMode: alias.renderMode,
    aliasFullAddress: alias.fullAddress,
    parsed,
    attachmentLinks: prepared.attachmentLinks,
    deliveryLog,
    publicBaseUrl: settings.publicBaseUrl,
    rawEmailTtlHours: settings.rawEmailTtlHours,
  });

  // Parsing waits its turn behind other mail, so the time may have run out.
  if (viewLinkExpiring()) {
    log.warn({ deliveryLogId: deliveryLog.id }, "retry worker: view link expired, giving up");
    await closePermanentlyFailed();
    return;
  }

  await runDeliveryAttempt(db, api, {
    path: "retry",
    log,
    deliveryLog,
    aliasId: deliveryLog.emailAddressId,
    route,
    attemptNo: attempts + 1,
    message: {
      text: rendered.text,
      parseMode: rendered.parseMode,
      richHtml: rendered.richHtml,
      richIneligibleReason: rendered.richIneligibleReason,
      richMessagesEnabled: settings.telegramRichMessagesEnabled,
    },
    privacyMode,
    photos: prepared.photos,
    publicBaseUrl: settings.publicBaseUrl,
    attachmentTtlHours: settings.attachmentTtlHours,
    failedStatus: (disposition) => {
      const countedAfterSend =
        disposition === "retry_counted" ? countedFailures + 1 : countedFailures;
      return disposition === "fail_permanently" || countedAfterSend >= MAX_RETRIES
        ? "permanently_failed"
        : "failed";
    },
    afterCommit: (attempt) => {
      if (!attempt.result.ok) return;
      recordRetryAttempt("succeeded");
      log.info(
        { deliveryLogId: deliveryLog.id, attemptNo: attempt.attemptNo },
        "retry worker: delivered",
      );
    },
    // The retry counts and logs a failed send only after its loss, refund and
    // migration repair.
    afterFailure: (attempt) => {
      if (attempt.status === "permanently_failed") {
        recordRetryAttempt("permanently_failed");
        recordTelegramSendFailure(attempt.result.error);
        log.warn(
          { deliveryLogId: deliveryLog.id, ...sendFailureLogFields(attempt) },
          "retry worker: permanently failed",
        );
      } else {
        recordRetryAttempt("failed");
        recordTelegramSendFailure(attempt.result.error);
        log.warn(
          {
            deliveryLogId: deliveryLog.id,
            attemptNo: attempt.attemptNo,
            ...sendFailureLogFields(attempt),
          },
          "retry worker: will retry again",
        );
      }
    },
  });
}

/**
 * Atomically closes an unprepared log that will not be sent and releases
 * its reserved attachment storage. Only a missing (`ENOENT`) or unparseable raw
 * file falls back to closing without releasing; transient read or DB errors propagate so
 * the retry worker leaves the log retryable instead of leaking bytes.
 */
async function closeUnsentUnpreparedLog(
  db: Db,
  deliveryLog: {
    id: string;
    userId: bigint | null;
    rawEmailPath: string | null;
    rawEmailEncryptionMode: string | null;
    rawEmailWrappedDek: string | null;
    rawEmailKekKeyId: string | null;
  },
  attachmentDir: string,
): Promise<{ handled: boolean; closed: boolean }> {
  if (deliveryLog.userId == null || !deliveryLog.rawEmailPath) {
    return { handled: false, closed: false };
  }
  let rawEmail: Buffer;
  try {
    rawEmail = await readRawEmail(deliveryLog.rawEmailPath, {
      rawEmailEncryptionMode: deliveryLog.rawEmailEncryptionMode,
      rawEmailWrappedDek: deliveryLog.rawEmailWrappedDek,
      rawEmailKekKeyId: deliveryLog.rawEmailKekKeyId,
    });
  } catch (err: unknown) {
    if (isMissingFileError(err)) return { handled: false, closed: false };
    throw err;
  }
  let parsed: ParsedEmail;
  try {
    parsed = await parseEmail(rawEmail, rawEmail.length);
  } catch (err: unknown) {
    if (err instanceof UnparseableEmailError) return { handled: false, closed: false };
    throw err;
  }
  if (parsed.attachments.length === 0) return { handled: false, closed: false };
  return closeUnpreparedDeliveryLog(db, {
    log: getLogger(),
    deliveryLogId: deliveryLog.id,
    ownerId: deliveryLog.userId,
    attachments: parsed.attachments,
    attachmentDir,
  });
}
