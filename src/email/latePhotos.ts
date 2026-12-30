/**
 * Photos that a delivered mail still owes its chat.
 *
 * The text of a mail is sent first and settles its log as `delivered`; its
 * photos follow. A flood limit, a Telegram outage or a crash in between must
 * not lose them, so the settle also records the photos as owed
 * (`pending_photo_ids`, `photos_due_at`), and the photo phase of the attempt
 * (deliveryAttempt.ts) clears what arrived. Only refused or unsent photos
 * get another upload pass. Anything that
 * may already have arrived gets a download link instead.
 */
import type { Api } from "grammy";
import type { Logger } from "pino";
import { storedPhoto } from "./deliveryAttachments.js";
import { splitAttachmentFallback } from "./renderer.js";
import { readAttemptRoute } from "./deliveryRoute.js";
import type { DeliverySettings } from "./deliverySettings.js";
import type { Db } from "./pipeline/types.js";
import { createAttachmentLink } from "../db/repos/attachmentLinks.js";
import { listAttachmentsByDeliveryLogId } from "../db/repos/attachments.js";
import { findSucceededAttempt } from "../db/repos/deliveryAttempts.js";
import {
  claimDuePhotos,
  findLogsWithDuePhotos,
  postponeChatPhotos,
  setPendingPhotos,
  type LogWithDuePhotos,
} from "../db/repos/deliveryLogs.js";
import {
  recordAttachmentsLost,
  recordTelegramSendFailure,
  type DeliveryPath,
} from "../observability/metrics.js";
import { repairChatMigration } from "../telegram/chatMigration.js";
import {
  isPermanentRefusal,
  isRecipientSideFailure,
  type TelegramSendFailure,
} from "../telegram/errorClassifier.js";
import { photoFloodLeftMs, photoWaitMs } from "../telegram/photoPacing.js";
import { isBotHealthy } from "../telegram/health.js";
import { sendTelegramMessage, sendTelegramPhotos } from "../telegram/sender.js";
import { RETRY_TEXT_WAIT_BUDGET_MS, WaitBudget } from "../telegram/waitBudget.js";
import { getLogger } from "../utils/logger.js";
import { pipelineTracker } from "../utils/inFlight.js";
import { generateDownloadToken } from "../utils/tokens.js";

/** How long the holder of owed photos has before another run takes them over. */
export const PHOTO_PHASE_MAX_MS = 10 * 60 * 1000;
/** The wait after a failure that names none, or a shorter one. */
const LINK_RETRY_DELAY_MS = 2 * 60 * 1000;
const PHOTO_BACKOFF_MINUTES = [5, 10, 20];
const LINK_WINDOW_MS = 60 * 60 * 1000;
const DRAIN_BUDGET_MS = 4 * 60 * 1000;
/** Photos still owed this long after their text are given up on. */
const PHOTO_GIVE_UP_MS = 24 * 60 * 60 * 1000;

function giveUpAt(textSentAt: Date): number {
  return textSentAt.getTime() + PHOTO_GIVE_UP_MS;
}

/** Regular deliveries run before pending photos. A flood on either path
 * must protect the chat's queued albums before the worker can claim them. */
export async function holdQueuedPhotos(
  db: Db,
  chatId: bigint,
  budget: WaitBudget,
  log: Logger,
): Promise<number> {
  const wait = budget.floodLeftMs;
  if (wait <= 0) return 0;
  const until = Date.now() + wait;
  try {
    await postponeChatPhotos(db, chatId, new Date(until), PHOTO_GIVE_UP_MS);
  } catch (err: unknown) {
    // Still settle the current send. A scheduling failure must not replay it.
    log.error({ err }, "delivery.photo_flood_hold_failed");
  }
  return until;
}

/** What a download link needs to know about a stored photo. */
export interface OwedPhoto {
  id: string;
  filename: string;
  sizeBytes: number;
}

export interface PhotoLinksResult<T extends OwedPhoto> {
  /** The photos whose link message did not land. */
  missing: T[];
  /** Why; absent when all landed. */
  failure?: TelegramSendFailure;
}

/** Sends download links for photos, in as many messages as they need. Stops at the first failure. */
export async function sendPhotoLinks<T extends OwedPhoto>(
  db: Db,
  api: Api,
  input: {
    photos: readonly T[];
    textSentAt: Date;
    chatId: bigint;
    threadId: bigint | null;
    replyToMessageId?: number;
    publicBaseUrl: string;
    attachmentTtlHours: number;
  },
  waitBudget: WaitBudget,
): Promise<PhotoLinksResult<T>> {
  const links = input.photos.map((photo) => {
    const { token, expiresAt } = generateDownloadToken(photo.id, input.attachmentTtlHours);
    return {
      photoId: photo.id,
      token,
      expiresAt,
      filename: photo.filename,
      sizeBytes: photo.sizeBytes,
      url: `${input.publicBaseUrl}/dl/${token}`,
    };
  });

  let sent = 0;
  for (const part of splitAttachmentFallback(links)) {
    if (Date.now() >= giveUpAt(input.textSentAt)) return { missing: input.photos.slice(sent) };
    // Stored only for a message about to go out: a flood limit can refuse many.
    for (const link of part.links) {
      await createAttachmentLink(db, link.photoId, link.token, link.expiresAt);
    }
    const result = await sendTelegramMessage(
      api,
      {
        chatId: input.chatId,
        threadId: input.threadId,
        text: part.text,
        ...(input.replyToMessageId !== undefined
          ? { replyToMessageId: input.replyToMessageId }
          : {}),
      },
      waitBudget,
    );
    if (!result.ok) {
      recordTelegramSendFailure(result.error);
      return { missing: input.photos.slice(sent), failure: result.failure };
    }
    sent += part.links.length;
  }
  return { missing: [] };
}

/**
 * Records what is left after an attempt to send owed photos: nothing, a later
 * try, or a loss when Telegram refused for good. Best effort: after a failed
 * write the photos stay owed as they were, which can only repeat a link.
 */
export async function settleOwedPhotos(
  db: Db,
  input: {
    path: DeliveryPath;
    log: Logger;
    deliveryLogId: string;
    textSentAt: Date;
    missingIds: string[];
    retryPhotoIds?: string[];
    photoRetryStage?: number;
    /** A local pacing hold can resume at the next slot, without a new backoff. */
    pacedForMs?: number;
    blockedUntil?: number;
    /** Owed photos whose attachment no longer exists: lost. */
    goneCount?: number;
    failure: TelegramSendFailure | undefined;
    waitBudget: WaitBudget;
  },
): Promise<void> {
  const { deliveryLogId, missingIds, failure, goneCount = 0 } = input;
  const refused = failure !== undefined && isPermanentRefusal(failure);
  const stillOwed = !refused && missingIds.length > 0;
  const stage = input.photoRetryStage ?? 0;
  const minutes = PHOTO_BACKOFF_MINUTES[stage];
  const retryPhotoIds = minutes === undefined ? undefined : input.retryPhotoIds;
  const now = Date.now();
  const cooldown = Math.max(now + input.waitBudget.floodLeftMs, input.blockedUntil ?? 0);
  let due = Math.max(now + LINK_RETRY_DELAY_MS, cooldown);
  if (retryPhotoIds?.length) {
    const delay = input.pacedForMs ?? minutes * 60_000 + Math.ceil(Math.random() * 15_000);
    // Reserve the last hour for links even if fresh arrivals keep winning slots.
    due = Math.max(cooldown, Math.min(now + delay, giveUpAt(input.textSentAt) - LINK_WINDOW_MS));
  }
  try {
    const written = await setPendingPhotos(
      db,
      deliveryLogId,
      stillOwed
        ? {
            ids: missingIds,
            retryPhotoIds,
            photoRetryStage: stage,
            // No later than the time to give up, so a loss is reported then.
            dueAt: new Date(Math.min(due, giveUpAt(input.textSentAt))),
          }
        : null,
    );
    // No row: the owner's account was erased meanwhile, and nobody lost a photo.
    if (!written) return;
  } catch (err: unknown) {
    input.log.error({ err, deliveryLogId }, "delivery.pending_photos_persist_failed");
    return;
  }
  const lostCount = goneCount + (refused ? missingIds.length : 0);
  if (lostCount > 0) {
    const recipientSide = goneCount === 0 && refused && isRecipientSideFailure(failure);
    recordAttachmentsLost(input.path, deliveryLogId, lostCount, recipientSide);
  }
}

/**
 * The retry worker's pass over owed photos, one log at a time. Ends when
 * Telegram does not answer: every further mail would wait out the timeouts
 * too, and hold up the next run's retries.
 */
export async function sendDuePhotos(
  db: Db,
  api: Api,
  { settings, shouldStop }: { settings: DeliverySettings; shouldStop: () => boolean },
): Promise<void> {
  const log = getLogger();
  const blockedUntil = new Map<bigint, number>();
  const stopAt = performance.now() + DRAIN_BUDGET_MS;
  const queue = await findLogsWithDuePhotos(db, new Date());
  while (queue.length && performance.now() < stopAt) {
    if (shouldStop()) {
      log.info("retry worker: stopping before the next pending photos");
      return;
    }
    if (!isBotHealthy()) return;
    // The scan's chat is only a scheduling hint. Check the real route after
    // claim. Prefer another ready chat to sleeping behind a burst of albums.
    const index = queue.findIndex(
      (row) =>
        !row.retryPhotoIds?.length ||
        Date.now() >= giveUpAt(row.receivedAt) - LINK_WINDOW_MS ||
        photoFloodLeftMs(api, row.chatHint) > 0 ||
        photoWaitMs(api, row.chatHint) === 0,
    );
    if (index < 0) {
      await new Promise((resolve) => setTimeout(resolve, 500));
      continue;
    }
    const [dueLog] = queue.splice(index, 1);
    if (pipelineTracker.isActive(dueLog.id)) continue;
    try {
      const now = new Date();
      const nextDueAt = new Date(now.getTime() + PHOTO_PHASE_MAX_MS);
      const claimed = await claimDuePhotos(db, dueLog, now, nextDueAt);
      if (!claimed) continue;
      const failure = await pipelineTracker.runFor(dueLog.id, () =>
        sendOwedPhotos(db, api, dueLog, settings, blockedUntil),
      );
      if (failure && isTelegramDown(failure)) {
        log.info("retry worker: leaving pending photos until Telegram answers again");
        return;
      }
    } catch (err: unknown) {
      // The claim moved the due time, so a later run tries again.
      log.error({ err, deliveryLogId: dueLog.id }, "retry worker: pending photos failed");
    }
  }
}

/** No answer, or a server error: not about this chat or message. */
function isTelegramDown(failure: TelegramSendFailure): boolean {
  return failure.code === null || failure.code >= 500;
}

/** Returns why Telegram refused or did not answer, if it came to a send that failed. */
async function sendOwedPhotos(
  db: Db,
  api: Api,
  dueLog: LogWithDuePhotos,
  settings: DeliverySettings,
  blockedUntil: Map<bigint, number>,
): Promise<TelegramSendFailure | undefined> {
  const log = getLogger();
  const deliveryLogId = dueLog.id;

  const giveUp = async (reason: string, recipientSide: boolean): Promise<void> => {
    if (!(await setPendingPhotos(db, deliveryLogId, null))) return;
    recordAttachmentsLost("retry", deliveryLogId, dueLog.pendingPhotoIds.length, recipientSide);
    log.warn(
      { deliveryLogId, missingPhotos: dueLog.pendingPhotoIds.length, reason },
      "retry worker: giving up on pending photos",
    );
  };

  const textAttempt = await findSucceededAttempt(db, deliveryLogId);
  if (!textAttempt) {
    // The log itself is gone (account erasure): then this writes and counts nothing.
    await giveUp("no_delivered_text", false);
    return;
  }
  if (Date.now() >= giveUpAt(textAttempt.createdAt)) {
    await giveUp("too_old", false);
    return;
  }
  const attemptRoute = await readAttemptRoute(db, dueLog.emailAddressId);
  if (!attemptRoute.ok) {
    await giveUp("alias_unavailable", true);
    return;
  }
  // Links in the chat would show what privacy mode, switched on since, hides.
  if (attemptRoute.alias.privacyModeEnabled) {
    await giveUp("privacy_mode", true);
    return;
  }
  const owed = new Set(dueLog.pendingPhotoIds);
  const rows = await listAttachmentsByDeliveryLogId(db, deliveryLogId);
  const byId = new Map(rows.map((row) => [row.id, row]));
  // The pending list preserves the original album order; SQL does not.
  const photos = [...owed].flatMap((id) => {
    const row = byId.get(id);
    return row ? [storedPhoto(row)] : [];
  });
  if (photos.length === 0) {
    await giveUp("attachments_gone", false);
    return;
  }

  const { route } = attemptRoute;
  const sameChat =
    textAttempt.targetChatId === route.chatId && textAttempt.targetThreadId === route.threadId;
  const destination = {
    chatId: route.chatId,
    threadId: route.threadId,
    ...(sameChat && textAttempt.telegramMessageId !== null
      ? { replyToMessageId: Number(textAttempt.telegramMessageId) }
      : {}),
  };
  const upload = sameChat && Date.now() < giveUpAt(textAttempt.createdAt) - LINK_WINDOW_MS;
  const eligible = new Set(upload ? dueLog.retryPhotoIds : null);
  const retry = photos.filter((photo) => eligible.has(photo.id));
  const gate = Math.max(
    blockedUntil.get(route.chatId) ?? 0,
    Date.now() + photoFloodLeftMs(api, route.chatId),
  );
  let retryPhotoIds = retry.map((photo) => photo.id);
  let stage = dueLog.photoRetryStage;
  let pacedForMs: number | undefined = 0;
  let deferLinks = gate > Date.now();
  let missing = photos;
  let uploadFailure: TelegramSendFailure | undefined;
  let failure: TelegramSendFailure | undefined;
  // No inline retries in a deferred pass. Links keep their own wait budget.
  const photoBudget = new WaitBudget(0);
  const waitBudget = new WaitBudget(RETRY_TEXT_WAIT_BUDGET_MS, photoBudget);
  if (!deferLinks && retry.length > 0) {
    const result = await sendTelegramPhotos(
      api,
      { ...destination, photos: retry, deadline: giveUpAt(textAttempt.createdAt) },
      photoBudget,
    );
    uploadFailure = result.failure;
    const failed = new Set(result.failedPhotos.map((photo) => photo.id));
    missing = photos.filter((photo) => !eligible.has(photo.id) || failed.has(photo.id));
    // A media refusal (e.g. invalid dimensions) need not prevent a link.
    // Only the link send can establish a permanent loss.
    retryPhotoIds = result.retryPhotoIds;
    deferLinks = retryPhotoIds.length > 0 || result.blocked === true;
    if (result.paced) {
      pacedForMs = photoWaitMs(api, route.chatId);
    } else if (retryPhotoIds.length) {
      stage++;
      pacedForMs = undefined;
    }
    if (result.failure?.migrateToChatId != null) {
      retryPhotoIds = [];
      await repairChatMigration(db, api, route.chatId, result.failure.migrateToChatId);
      deferLinks = true;
    }
    log.info(
      {
        deliveryLogId,
        stage: dueLog.photoRetryStage,
        eligible: retry.length,
        remaining: failed.size,
        paced: result.paced,
      },
      "retry worker: retried held photos",
    );
  }

  if (!deferLinks && missing.length > 0) {
    const links = await sendPhotoLinks(
      db,
      api,
      {
        ...destination,
        photos: missing,
        textSentAt: textAttempt.createdAt,
        publicBaseUrl: settings.publicBaseUrl,
        attachmentTtlHours: settings.attachmentTtlHours,
      },
      waitBudget,
    );
    log.info(
      { deliveryLogId, photos: missing.length, missingPhotos: links.missing.length },
      "retry worker: tried links for pending photos",
    );
    missing = links.missing;
    failure = links.failure;
    if (failure?.migrateToChatId != null) {
      await repairChatMigration(db, api, route.chatId, failure.migrateToChatId);
    }
  }
  const until = await holdQueuedPhotos(db, route.chatId, waitBudget, log);
  if (until > gate) blockedUntil.set(route.chatId, until);
  await settleOwedPhotos(db, {
    path: "retry",
    log,
    deliveryLogId,
    textSentAt: textAttempt.createdAt,
    missingIds: missing.map((photo) => photo.id),
    goneCount: owed.size - photos.length,
    failure,
    waitBudget,
    blockedUntil: Math.max(gate, until, Date.now() + photoFloodLeftMs(api, route.chatId)),
    retryPhotoIds,
    photoRetryStage: stage,
    pacedForMs,
  });
  // If a held tail postponed the links, the upload is our last signal
  // about Telegram's health. Only a link failure can settle a loss above.
  return deferLinks ? uploadFailure : failure;
}
