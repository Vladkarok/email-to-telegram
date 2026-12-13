/**
 * Inbound email delivery stage.
 *
 * Receives a pre-validated, pre-logged QueuedInboundEmail job and:
 *   1. Prepares the attachments (../deliveryAttachments.ts): images become
 *      Telegram photos, others download links
 *   2. Cleans the body and renders the message text
 *   3. Runs the delivery attempt (../deliveryAttempt.ts): sends via Telegram,
 *      records the attempt and final status, sends the attachments
 */
import type { Api } from "grammy";
import { sql } from "drizzle-orm";
import { cleanEmailBody } from "../cleaner.js";
import { findAliasById } from "../../db/repos/aliases.js";
import { resetDeliveryLogAfterError } from "../../db/repos/deliveryLogs.js";
import { getLogger } from "../../utils/logger.js";
import type { Db, QueuedInboundEmail, PipelineResult } from "./types.js";
import type { DeliverySettings } from "../deliverySettings.js";
import { recordDeliveryAttempt, recordTelegramSendFailure } from "../../observability/metrics.js";
import { readAttemptRoute } from "../deliveryRoute.js";
import { prepareDeliveryAttachments } from "../deliveryAttachments.js";
import {
  renderAttemptMessage,
  runDeliveryAttempt,
  sendFailureLogFields,
} from "../deliveryAttempt.js";

function getPipelineLogger(correlationId?: string) {
  return correlationId ? getLogger().child({ correlationId }) : getLogger();
}

export async function deliverQueuedEmail(
  db: Db,
  api: Api | null,
  job: QueuedInboundEmail,
  settings: DeliverySettings,
): Promise<PipelineResult> {
  const log = getPipelineLogger(job.correlationId);
  const { alias, deliveryLog } = job;
  const privacyMode = alias.privacyModeEnabled ?? false;
  const parsed = { ...job.parsed };

  try {
    const prepared = await prepareDeliveryAttachments(db, {
      path: "initial",
      log,
      deliveryLogId: deliveryLog.id,
      aliasId: alias.id,
      ownerId: alias.createdBy,
      privacyMode,
      attachments: parsed.attachments,
      settings,
    });
    if (!prepared.ok) {
      if (prepared.reason === "already_claimed") {
        // The retry worker owns this log now; it sends (or already sent) it.
        log.info({ deliveryLogId: deliveryLog.id }, "delivery.initial_already_claimed");
        return { ok: true };
      }
      return { ok: false, reason: "user_deleted" };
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

    // Send — parse_mode depends on render mode; plaintext uses none (avoids HTML metachar issues)
    if (api) {
      const stillActive = await db.transaction(async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(${alias.createdBy})`);

        const currentAlias = await findAliasById(tx as Db, alias.id);
        if (
          !currentAlias ||
          currentAlias.status !== "active" ||
          currentAlias.createdBy !== alias.createdBy
        ) {
          log.info(
            {
              deliveryLogId: deliveryLog.id,
              aliasId: alias.id,
              userId: alias.createdBy.toString(),
            },
            "delivery.aborted_after_user_deletion",
          );
          return false;
        }

        return true;
      });

      if (!stillActive) {
        return { ok: false, reason: "user_deleted" };
      }

      // Final non-transactional recheck right before the irreversible Telegram
      // send. Narrows the /delete_me race window from "Telegram API latency" to
      // "one DB roundtrip". Cannot fully close it without holding a tx across
      // the network call. This is also the attempt's ONE route read: every
      // send below (text, photos, fallback) and the attempt record must use
      // `route`, never the queued alias's chat/thread.
      const attemptRoute = await readAttemptRoute(db, alias.id);
      if (!attemptRoute.ok || attemptRoute.alias.createdBy !== alias.createdBy) {
        log.info(
          {
            deliveryLogId: deliveryLog.id,
            aliasId: alias.id,
            userId: alias.createdBy.toString(),
          },
          "delivery.aborted_after_user_deletion",
        );
        return { ok: false, reason: "user_deleted" };
      }
      const { route } = attemptRoute;

      const outcome = await runDeliveryAttempt(db, api, {
        path: "initial",
        log,
        deliveryLog,
        aliasId: alias.id,
        route,
        attemptNo: 1,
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
        // A chat-level permanent error (bot blocked, chat deleted) can never
        // succeed on retry; close the log immediately instead of burning retry
        // cycles against an unreachable chat.
        failedStatus: (disposition) =>
          disposition === "fail_permanently" ? "permanently_failed" : "failed",
        afterCommit: (attempt) => {
          recordDeliveryAttempt(attempt.result.ok ? "succeeded" : "failed");
          if (attempt.result.ok) return;
          recordTelegramSendFailure(attempt.result.error);
          log.error(
            { deliveryLogId: deliveryLog.id, ...sendFailureLogFields(attempt) },
            attempt.status === "permanently_failed"
              ? "delivery.telegram.permanently_failed"
              : "delivery.telegram.failed",
          );
        },
      });
      return outcome === "delivered" ? { ok: true } : { ok: false, reason: outcome };
    }

    return { ok: true };
  } catch (err: unknown) {
    await resetDeliveryLogAfterError(db, deliveryLog.id).catch((statusErr: unknown) => {
      log.error(
        { err: statusErr, deliveryLogId: deliveryLog.id },
        "failed to mark delivery failed",
      );
    });
    throw err;
  }
}
