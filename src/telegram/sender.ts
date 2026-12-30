import { InputFile } from "grammy";
import type { Api } from "grammy";
import type { ParseMode } from "@grammyjs/types";
import { getLogger } from "../utils/logger.js";
import { openAttachmentStream } from "../storage/disk.js";
import {
  recordRichIneligible,
  recordRichMessage,
  recordTelegramSendFailure,
  type RichIneligibleReason,
} from "../observability/metrics.js";
import {
  classifyTelegramError,
  describeSendError,
  type TelegramSendFailure,
} from "./errorClassifier.js";
import { notePhotoFlood, photoWaitMs, tryStartPhotos } from "./photoPacing.js";
import { WaitBudget } from "./waitBudget.js";

const RETRY_DELAYS_MS = [1000, 2000, 4000];
const MEDIA_GROUP_MAX = 10;
const TELEGRAM_API_TIMEOUT_MS = 30_000;
let richMessageMethodUnavailable = false;

export interface SendOptions {
  chatId: bigint;
  threadId: bigint | null;
  text: string;
  parseMode?: ParseMode;
  /** Safe, preflighted Telegram Rich HTML for the same content as `text`. */
  richHtml?: string;
  /** Runtime kill switch. Defaults to enabled for backward-compatible callers. */
  richMessagesEnabled?: boolean;
  /** Set when a non-empty body has no `richHtml` because a limit was hit. */
  richIneligibleReason?: RichIneligibleReason;
  /** Classic text only. A message deleted meanwhile does not stop the send. */
  replyToMessageId?: number;
}

export interface SendResult {
  ok: boolean;
  telegramMessageId?: number;
  error?: string;
  /** Structured details of the last failure; present whenever ok is false. */
  failure?: TelegramSendFailure;
}

interface RetryOutcome {
  result: SendResult;
  attempts: number;
  /** An attempt before the last one may have arrived although it failed. */
  mayHaveArrived: boolean;
}

export interface PhotoItem {
  id: string;
  storagePath: string;
  filename: string;
  encryptionMode: string | null;
  wrappedDek: string | null;
  kekKeyId: string | null;
}

export interface SendPhotosOptions<T extends PhotoItem = PhotoItem> {
  chatId: bigint;
  threadId: bigint | null;
  replyToMessageId?: number;
  photos: T[];
  /** Absolute expiry in milliseconds for a deferred upload pass. */
  deadline?: number;
}

export interface SendPhotosResult<T extends PhotoItem = PhotoItem> {
  ok: boolean;
  /** The caller's own items (same objects) that did not land. */
  failedPhotos: T[];
  /** Only final 429 refusals and photos never attempted. */
  retryPhotoIds: string[];
  /** No request made for the remaining photos. Keep their retry stage. */
  paced?: boolean;
  /**
   * Structured details of the first failure (a migrate failure takes
   * precedence — it aborts the batch); present whenever a send failed.
   */
  failure?: TelegramSendFailure;
  /**
   * A flood limit outlasts the wait budget, so the rest was not sent and the
   * attempt can send nothing more. `failure` may be an earlier, other one.
   */
  blocked?: boolean;
}

/** `waitBudget` is shared by every send of one delivery attempt; alone, a send has its own. */
export async function sendTelegramMessage(
  api: Api,
  opts: SendOptions,
  waitBudget: WaitBudget = new WaitBudget(),
): Promise<SendResult> {
  if (opts.richHtml) {
    if (opts.richMessagesEnabled === false || richMessageMethodUnavailable) {
      recordRichMessage("disabled");
    } else {
      const richAttempt = await sendRichTelegramMessage(api, opts, waitBudget);
      const richResult = richAttempt.result;
      if (richResult.ok) {
        recordRichMessage("success");
        return richResult;
      }

      if (richResult.failure?.code === 404) richMessageMethodUnavailable = true;

      // A prior ambiguous attempt may have been accepted despite a lost
      // acknowledgement. Never change transports after such an attempt.
      if (richAttempt.mayHaveArrived || !shouldUseClassicFallback(richResult.failure)) {
        return richResult;
      }

      recordRichMessage("fallback");
      getLogger().warn(
        safeFailureLogFields("sendRichMessage", richAttempt.attempts, opts, richResult.failure),
        "rich message rejected; using classic fallback",
      );
    }
  }

  const classicResult = await sendClassicTelegramMessage(api, opts, waitBudget);
  // Only a classic send that never had a rich payload while rich sending was
  // on; a fallback has richHtml and is counted as a rich outcome instead.
  const richAvailable = opts.richMessagesEnabled !== false && !richMessageMethodUnavailable;
  if (classicResult.ok && richAvailable && !opts.richHtml && opts.richIneligibleReason) {
    recordRichIneligible(opts.richIneligibleReason);
  }
  return classicResult;
}

async function sendClassicTelegramMessage(
  api: Api,
  opts: SendOptions,
  waitBudget: WaitBudget,
): Promise<SendResult> {
  const other: {
    parse_mode?: ParseMode;
    message_thread_id?: number;
    reply_parameters?: { message_id: number; allow_sending_without_reply: true };
    link_preview_options: { is_disabled: true };
  } = {
    link_preview_options: { is_disabled: true },
  };
  if (opts.parseMode) {
    other.parse_mode = opts.parseMode;
  }
  if (opts.threadId !== null) {
    other.message_thread_id = Number(opts.threadId);
  }
  if (opts.replyToMessageId !== undefined) {
    other.reply_parameters = {
      message_id: opts.replyToMessageId,
      allow_sending_without_reply: true,
    };
  }

  const outcome = await sendWithRetries(
    api,
    "sendMessage",
    opts,
    () => api.sendMessage(Number(opts.chatId), opts.text, other),
    "sendMessage timed out",
    waitBudget,
  );
  return outcome.result;
}

async function sendRichTelegramMessage(
  api: Api,
  opts: SendOptions,
  waitBudget: WaitBudget,
): Promise<RetryOutcome> {
  const other: { message_thread_id?: number } = {};
  if (opts.threadId !== null) other.message_thread_id = Number(opts.threadId);

  return sendWithRetries(
    api,
    "sendRichMessage",
    opts,
    () =>
      api.sendRichMessage(
        Number(opts.chatId),
        { html: opts.richHtml, skip_entity_detection: true },
        other,
      ),
    "sendRichMessage timed out",
    waitBudget,
  );
}

async function sendWithRetries(
  api: Api,
  method: "sendMessage" | "sendRichMessage",
  opts: SendOptions,
  send: () => Promise<{ message_id: number }>,
  timeoutMessage: string,
  waitBudget: WaitBudget,
): Promise<RetryOutcome> {
  let lastFailure: TelegramSendFailure | null = null;
  let attempts = 0;
  let mayHaveArrived = false;

  for (let attempt = 0; attempt < RETRY_DELAYS_MS.length; attempt++) {
    // A flood wait longer than the budget ends the attempt here; the retry
    // worker sends the mail once Telegram allows it.
    const backoffMs = attempt === 0 ? 0 : (RETRY_DELAYS_MS[attempt - 1] ?? 1000);
    if (!(await waitBudget.wait(backoffMs))) break;
    // A 429 is the one retried failure that says the message was not accepted.
    if (lastFailure && lastFailure.code !== 429) mayHaveArrived = true;
    attempts = attempt + 1;
    try {
      const msg = await withTimeout(send(), TELEGRAM_API_TIMEOUT_MS, timeoutMessage);
      return {
        result: { ok: true, telegramMessageId: msg.message_id },
        attempts,
        mayHaveArrived,
      };
    } catch (err: unknown) {
      lastFailure = describeSendError(err);
      waitBudget.noteFailure(lastFailure);
      notePhotoFlood(api, opts.chatId, lastFailure);
      getLogger().warn(
        safeFailureLogFields(method, attempt + 1, opts, lastFailure),
        `${method} failed`,
      );

      // Structured permanent failures cannot be repaired by repeating the
      // same request. Unstructured failures retain the historical retries.
      if (lastFailure.migrateToChatId !== null) break;
      if (lastFailure.code !== null && !lastFailure.transient) break;
    }
  }

  // Nothing was sent when an earlier send's flood limit outlasts the budget.
  const failure = lastFailure ?? describeSendError(new Error("flood limit still in effect"));
  return {
    result: { ok: false, error: failure.description, failure },
    attempts,
    mayHaveArrived,
  };
}

export async function sendTelegramPhotos<T extends PhotoItem>(
  api: Api,
  opts: SendPhotosOptions<T>,
  waitBudget: WaitBudget = new WaitBudget(),
): Promise<SendPhotosResult<T>> {
  const log = getLogger();
  const failedPhotos: T[] = [];
  const retryPhotoIds: string[] = [];
  let failure: TelegramSendFailure | undefined;

  function holdTail(from: number): SendPhotosResult<T> {
    const held = opts.photos.slice(from);
    return {
      ok: false,
      failedPhotos: [...failedPhotos, ...held],
      retryPhotoIds: [...retryPhotoIds, ...held.map((photo) => photo.id)],
      failure,
      paced: retryPhotoIds.length === 0,
      blocked: waitBudget.blocked,
    };
  }

  for (let i = 0; i < opts.photos.length; i += MEDIA_GROUP_MAX) {
    if (!(await waitBudget.wait(0))) {
      const held = opts.photos.slice(i);
      failedPhotos.push(...held);
      retryPhotoIds.push(...held.map((photo) => photo.id));
      break;
    }
    if (opts.deadline !== undefined && Date.now() >= opts.deadline) {
      failedPhotos.push(...opts.photos.slice(i));
      break;
    }
    // The worker never sleeps inside a claim. Fresh deliveries can wait
    // briefly, without tying up an ingress slot for a whole album backlog.
    const spacing = photoWaitMs(api, opts.chatId);
    if (opts.deadline !== undefined) {
      if (i > 0 || spacing > 0) return holdTail(i);
    } else if ((i === 0 && spacing > 5000) || !(await waitBudget.wait(spacing))) {
      return holdTail(i);
    }
    const chunk = opts.photos.slice(i, i + MEDIA_GROUP_MAX);

    const other: PhotoSendParams = {};
    if (opts.threadId !== null) other.message_thread_id = Number(opts.threadId);
    if (i === 0 && opts.replyToMessageId !== undefined) {
      other.reply_parameters = {
        message_id: opts.replyToMessageId,
        allow_sending_without_reply: true,
      };
    }

    const method = chunk.length === 1 ? "sendPhoto" : "sendMediaGroup";
    try {
      try {
        if (!(await sendPhotoChunk(api, opts.chatId, chunk, other, opts.deadline)))
          return holdTail(i);
      } catch (err: unknown) {
        // One more try, and only after Telegram explicitly refused the photos:
        // after a timeout they may have arrived, and a repeat would duplicate
        // them. The first try consumed the streams, so they are opened again.
        const refusal = describeSendError(err);
        waitBudget.noteFailure(refusal);
        if (refusal.code !== 429 || !(await waitBudget.wait(0))) throw err;
        log.warn(
          {
            method,
            chatId: String(opts.chatId),
            chunkSize: chunk.length,
            retryAfter: refusal.retryAfter,
          },
          "sendPhotos rate limited; retrying once",
        );
        // A competing send may have taken the slot during retry_after.
        if (
          photoWaitMs(api, opts.chatId) > 0 ||
          !(await sendPhotoChunk(api, opts.chatId, chunk, other, opts.deadline))
        )
          throw err;
      }
    } catch (err: unknown) {
      const chunkFailure = describeSendError(err);
      failure ??= chunkFailure;
      waitBudget.noteFailure(chunkFailure);
      recordTelegramSendFailure(chunkFailure.description);
      log.error(
        {
          method,
          chatId: String(opts.chatId),
          chunkSize: chunk.length,
          code: chunkFailure.code,
          errorClass: classifyTelegramError(chunkFailure),
          transient: chunkFailure.transient,
          hasMigrationHint: chunkFailure.migrateToChatId !== null,
        },
        "sendPhotos failed",
      );
      failedPhotos.push(...chunk);
      if (chunkFailure.code === 429) retryPhotoIds.push(...chunk.map((photo) => photo.id));
      if (chunkFailure.migrateToChatId !== null) {
        // The chat migrated: later chunks can never reach the old id. Fail
        // the remainder of the batch and surface the migrate hint.
        failure = chunkFailure;
        failedPhotos.push(...opts.photos.slice(i + MEDIA_GROUP_MAX));
        break;
      }
    }
  }

  return {
    ok: failedPhotos.length === 0,
    failedPhotos,
    retryPhotoIds,
    failure,
    blocked: waitBudget.blocked,
  };
}

interface PhotoSendParams {
  message_thread_id?: number;
  reply_parameters?: { message_id: number; allow_sending_without_reply: boolean };
}

/** Sends one photo, or 2 to 10 as a media group, from freshly opened streams. */
async function sendPhotoChunk(
  api: Api,
  chatId: bigint,
  chunk: PhotoItem[],
  other: PhotoSendParams,
  deadline?: number,
): Promise<boolean> {
  // Stream each attachment from disk rather than buffering the whole
  // decrypted file in memory; sendMediaGroup of 10 photos would otherwise
  // hold 10 full buffers at once. openAttachmentStream decrypts to a temp
  // file and returns a read stream + dispose() for cleanup.
  const opened = await Promise.allSettled(
    chunk.map((p) => openAttachmentStream({ ...p, sizeBytes: null })),
  );
  const streams = opened.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
  let slot: number | null = null;
  try {
    for (const r of opened) {
      if (r.status === "rejected") throw r.reason;
    }
    // Opening encrypted files can take us past the deadline.
    if (deadline !== undefined && Date.now() >= deadline) throw new Error("photo expired");
    slot = tryStartPhotos(api, chatId, chunk.length);
    if (slot === null) return false;
    if (chunk.length === 1) {
      await withTimeout(
        api.sendPhoto(Number(chatId), new InputFile(streams[0].stream, chunk[0].filename), other),
        TELEGRAM_API_TIMEOUT_MS,
        "sendPhoto timed out",
      );
    } else {
      const media = streams.map((s, idx) => ({
        type: "photo" as const,
        media: new InputFile(s.stream, chunk[idx].filename),
      }));
      await withTimeout(
        api.sendMediaGroup(Number(chatId), media, other),
        TELEGRAM_API_TIMEOUT_MS,
        "sendMediaGroup timed out",
      );
    }
    return true;
  } catch (err: unknown) {
    if (slot !== null) notePhotoFlood(api, chatId, describeSendError(err), slot);
    throw err;
  } finally {
    // Release temp files and close plain ones. Idempotent with the stream's
    // own close/error cleanup; covers the case the stream was never consumed
    // (open failed mid-batch, or the send threw before reading).
    for (const s of streams) {
      if (s.dispose) await s.dispose().catch(() => {});
      else {
        // The file may still fail to open, and nobody else may be listening.
        s.stream.on("error", () => {});
        s.stream.destroy();
      }
    }
  }
}

function shouldUseClassicFallback(failure: TelegramSendFailure | undefined): boolean {
  if (!failure || failure.transient || failure.migrateToChatId !== null) return false;
  if (failure.code === 404) return true;
  return (
    failure.code === 400 &&
    classifyTelegramError(failure) === "bad_request" &&
    !isDestinationOrAuthFailure(failure.description)
  );
}

function isDestinationOrAuthFailure(description: string): boolean {
  return /(?:chat|peer|thread|topic).*(?:closed|forbidden|invalid|not found)|(?:blocked|forbidden|not enough rights|write forbidden)/iu.test(
    description,
  );
}

function safeFailureLogFields(
  method: "sendMessage" | "sendRichMessage",
  attempt: number,
  opts: SendOptions,
  failure: TelegramSendFailure | undefined,
): Record<string, unknown> {
  return {
    method,
    attempt,
    chatId: opts.chatId.toString(),
    threadId: opts.threadId?.toString(),
    code: failure?.code ?? null,
    errorClass: classifyTelegramError(failure),
    transient: failure?.transient ?? false,
    hasMigrationHint: failure?.migrateToChatId !== null && failure?.migrateToChatId !== undefined,
  };
}

/** Reset only the process capability latch; exposed for isolated unit tests. */
export function resetRichMessageAvailabilityForTests(): void {
  richMessageMethodUnavailable = false;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });

  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
