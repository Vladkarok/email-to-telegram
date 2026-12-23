import { join } from "path";
import { randomUUID } from "crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest, RequestPayload } from "fastify";
import {
  UploadBudget,
  uploadSource,
  type UploadBudgetLimits,
  type UploadReservation,
} from "../uploadBudget.js";
import { verifyWorkerRequest } from "../../utils/workerAuth.js";
import { getDb } from "../../db/client.js";
import { claimWorkerRequestNonce } from "../../db/repos/workerRequestNonces.js";
import { getApi } from "../../telegram/api.js";
import { deliverQueuedEmail } from "../../email/pipeline.js";
import {
  admitRawPrecheck,
  isQuotaRejection,
  queueInboundEmail,
  rejectionPolicy,
  settlePlanLimitRejection,
} from "../../email/inboundAdmission/index.js";
import {
  notifyApproachingMonthlyLimit,
  notifyQuotaExhausted,
} from "../../billing/quotaNotifier.js";
import { usageMonthForDate } from "../../db/repos/usage.js";
import { normalizeEnvelopeSender } from "../../email/envelopeSender.js";
import { admitRawSenderRejection } from "../../activation/notice.js";
import {
  writeRawEmail,
  writePendingRawEmailMeta,
  deletePendingRawEmailMeta,
  discardPendingRawEmail,
  deleteFile,
} from "../../storage/disk.js";
import { getLogger } from "../../utils/logger.js";
import { liveRawEmailTracker, pipelineTracker } from "../../utils/inFlight.js";
import type { AppConfig } from "../../config.js";
import { deliverySettingsFromConfig, type DeliverySettings } from "../../email/deliverySettings.js";
import { recordDeliveryDeferred, recordRawInbound } from "../../observability/metrics.js";

function rawEmailPath(rawEmailDir: string): string {
  const date = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  return join(rawEmailDir, date, `${randomUUID()}.eml`);
}

const MB = 1024 * 1024;

/**
 * Each upload holds its whole body in memory until it is processed. An upload
 * that finds no room in time is answered with 503: the Worker throws on it and
 * the sending server retries later.
 *
 * All uploads can come from one address, that of the Worker or of a proxy, so
 * those over the limit per source wait: a signature is checked as soon as the
 * body is here, which takes milliseconds for an ordinary mail.
 */
export function uploadLimits(maxSizeBytes: number): UploadBudgetLimits {
  const smallShareBytes = 4 * MB;
  return {
    totalBytes: Math.max(24 * MB, maxSizeBytes + smallShareBytes),
    smallUploadBytes: MB,
    smallShareBytes,
    unverifiedPerSource: {
      large: { uploads: 2, bytes: 1.5 * maxSizeBytes },
      small: { uploads: 16, bytes: smallShareBytes / 2 },
    },
    waiting: 256,
    waitingPerSource: 32,
    maxWaitMs: 5_000,
  };
}

/** An upload that brings too little in one interval is given up on. */
export const UPLOAD_PROGRESS_INTERVAL_MS = 5_000;
const MIN_UPLOAD_PROGRESS_BYTES = 16 * 1024;

/** The request timeout of the server, which ends an upload that takes longer. */
export const MAX_UPLOAD_MS = 60_000;

/** The least an upload has to bring in one interval: the pace that gets it done in time. */
export function minUploadProgressBytes(declaredBytes: number): number {
  const intervals = MAX_UPLOAD_MS / UPLOAD_PROGRESS_INTERVAL_MS;
  return Math.max(MIN_UPLOAD_PROGRESS_BYTES, Math.ceil(declaredBytes / intervals));
}

// Must match MAX_AGE_MS and MAX_FUTURE_SKEW_MS in utils/workerAuth.ts, which
// checks the same timestamp again once the body is here (pinned by a test).
const MAX_TIMESTAMP_AGE_MS = 5 * 60 * 1000;
const MAX_TIMESTAMP_FUTURE_SKEW_MS = 30 * 1000;

function isFreshTimestamp(timestamp: string): boolean {
  const age = Date.now() - Number(timestamp);
  // NaN fails both comparisons.
  return age <= MAX_TIMESTAMP_AGE_MS && age >= -MAX_TIMESTAMP_FUTURE_SKEW_MS;
}

/** One warning per reason in this window; the next one says how many it stands for. */
const FORWARD_FAILED_LOG_INTERVAL_MS = 10_000;

/**
 * Anyone can reach this route, so its warnings are limited per reason. The
 * metric still counts every rejection.
 */
function createForwardFailedLog(): (reason: string) => void {
  const byReason = new Map<string, { loggedAt: number; suppressed: number }>();
  return (reason) => {
    const now = Date.now();
    const last = byReason.get(reason);
    if (last && now - last.loggedAt < FORWARD_FAILED_LOG_INTERVAL_MS) {
      last.suppressed++;
      return;
    }
    byReason.set(reason, { loggedAt: now, suppressed: 0 });
    getLogger().warn(
      { route: "/inbound/raw", reason, suppressed: last?.suppressed ?? 0 },
      "worker.forward.failed",
    );
  };
}

/** How much the body can take in memory; the body parser enforces both limits. */
function declaredBodyBytes({ headers }: FastifyRequest, maxSizeBytes: number): number {
  if (headers["content-length"] !== undefined) return Number(headers["content-length"]);
  return headers["transfer-encoding"] === undefined ? 0 : maxSizeBytes;
}

/**
 * Calls `onGone` when the response is done or its connection is gone, until
 * the returned function is called.
 */
function watchForEnd(req: FastifyRequest, reply: FastifyReply, onGone: () => void): () => void {
  const { socket } = req.raw;
  reply.raw.once("close", onGone);
  // On Node 22 a response queued behind an earlier one on the same connection
  // (HTTP pipelining) never emits "close" when that connection ends.
  socket.once("close", onGone);
  return () => {
    reply.raw.off("close", onGone);
    socket.off("close", onGone);
  };
}

/**
 * Calls `onStall` when less than `minBytes` arrive in an interval, until the
 * returned function is called.
 */
function watchProgress(req: FastifyRequest, minBytes: number, onStall: () => void): () => void {
  const { socket } = req.raw;
  let seen = socket.bytesRead;
  const timer = setInterval(() => {
    if (socket.bytesRead - seen < minBytes) {
      clearInterval(timer);
      onStall();
    }
    seen = socket.bytesRead;
  }, UPLOAD_PROGRESS_INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

/** An upload whose body is being read, as the handler takes it over. */
interface AdmittedUpload {
  reservation: UploadReservation;
  stopWatching: () => void;
}

export function rawRoute(
  app: FastifyInstance,
  config: Pick<
    AppConfig,
    keyof DeliverySettings | "rawEmailDir" | "maxSizeBytes" | "maxInflightDeliveries"
  >,
): void {
  const deliverySettings = deliverySettingsFromConfig(config);
  const logWorkerForwardFailed = createForwardFailedLog();
  const budget = new UploadBudget(uploadLimits(config.maxSizeBytes));
  const admittedUploads = new WeakMap<FastifyRequest, AdmittedUpload>();

  /**
   * Runs after the rate limit and before the body is read: refuses what the
   * signature check would refuse anyway from the headers alone, then waits for
   * room for the body. The signature itself covers the body, so the handler
   * verifies it.
   */
  const admitUpload = async (
    req: FastifyRequest,
    reply: FastifyReply,
    payload: RequestPayload,
  ): Promise<unknown> => {
    const sig = req.headers["x-worker-sig"];
    const ts = req.headers["x-worker-ts"];
    if (typeof sig !== "string" || !sig || typeof ts !== "string" || !ts) {
      logWorkerForwardFailed("missing_signature");
      recordRawInbound("rejected", "missing_signature");
      return reply.status(401).send({ error: "missing signature" });
    }

    // Only v2 signatures bind the routing headers into the HMAC. The legacy
    // v1 scheme (body-only) was rollout compatibility and is no longer
    // accepted: the deployed Worker always sends v2.
    if (req.headers["x-worker-sig-v"] !== "v2") {
      logWorkerForwardFailed("unsupported_signature_version");
      recordRawInbound("rejected", "unsupported_signature_version");
      return reply.status(401).send({ error: "invalid signature" });
    }

    if (!isFreshTimestamp(ts)) {
      // The metric keeps the reason the signature check gives a stale
      // timestamp, which inbound stall detection watches.
      logWorkerForwardFailed("stale_timestamp");
      recordRawInbound("rejected", "invalid_signature");
      return reply.status(401).send({ error: "invalid signature" });
    }

    const bytes = declaredBodyBytes(req, config.maxSizeBytes);
    // The body parser answers 413 without reading it.
    if (bytes > config.maxSizeBytes) return payload;

    /** Ends the body parser's wait. False when it is done and the answer is on its way. */
    const giveUp = (reason: string): boolean => {
      if (payload.listenerCount("error") === 0) return false;
      logWorkerForwardFailed(reason);
      recordRawInbound("rejected", reason);
      // Fastify answers with the status and closes the connection.
      payload.emit("error", Object.assign(new Error(reason), { statusCode: 408 }));
      return true;
    };

    const { socket } = req.raw;
    let readBefore = socket.bytesRead;
    const reservation = budget.reserve({
      source: uploadSource(req.ip),
      bytes,
      received: () => socket.bytesRead - readBefore,
      displace: () => giveUp("upload_displaced"),
    });
    let isGone = false;
    const stopWatchingEnd = watchForEnd(req, reply, () => {
      isGone = true;
      admittedUploads.get(req)?.stopWatching();
      reservation.release();
    });
    if (!(await reservation.admitted)) {
      stopWatchingEnd();
      if (!isGone) {
        logWorkerForwardFailed("too_many_uploads");
        recordRawInbound("rejected", "too_many_uploads");
      }
      return reply.status(503).send({ error: "busy" });
    }

    readBefore = socket.bytesRead;
    const stopWatchingProgress = watchProgress(req, minUploadProgressBytes(bytes), () =>
      giveUp("upload_stalled"),
    );
    admittedUploads.set(req, {
      reservation,
      stopWatching: () => {
        stopWatchingEnd();
        stopWatchingProgress();
      },
    });
    return payload;
  };

  /** Runs the handler with the upload's reservation, which ends with it. */
  const withReservation =
    (
      handle: (
        req: FastifyRequest,
        reply: FastifyReply,
        reservation: UploadReservation | undefined,
      ) => Promise<void>,
    ) =>
    async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
      const upload = admittedUploads.get(req);
      // From here on the body is in use until the handler is done, even when
      // the connection ends before that.
      upload?.stopWatching();
      try {
        await handle(req, reply, upload?.reservation);
      } finally {
        // The request can outlive this handler; its body must not.
        req.rawBody = undefined;
        req.body = undefined;
        upload?.reservation.release();
      }
    };

  app.post(
    "/inbound/raw",
    {
      config: { rawBody: true, rateLimit: { max: 60, timeWindow: "1 minute" } },
      // Per-route limit overrides the global bodyLimit set in createHttpServer()
      bodyLimit: config.maxSizeBytes,
      preParsing: admitUpload,
    },
    withReservation(async (req, reply, reservation) => {
      // Both present: admitUpload refused the request otherwise.
      const sig = req.headers["x-worker-sig"] as string;
      const ts = req.headers["x-worker-ts"] as string;
      const localPart = req.headers["x-local-part"] as string | undefined;
      // SMTP envelope sender supplied by the Cloudflare Worker (message.from = MAIL FROM).
      // Claimed, not authenticated: stored for logs and fed to the SPF check only.
      // Allow rules match the authenticated From: header identity (see queue.ts).
      const envelopeFrom = req.headers["x-envelope-from"] as string | undefined;
      const recipientDomain = req.headers["x-recipient-domain"] as string | undefined;

      // rawBody captured by the JSON/octet-stream parsers in createHttpServer;
      // fall back to req.body directly for octet-stream in tests
      const body = req.rawBody ?? (Buffer.isBuffer(req.body) ? req.body : null);
      if (!body) {
        logWorkerForwardFailed("empty_body");
        recordRawInbound("rejected", "empty_body");
        await reply.status(400).send({ error: "empty body" });
        return;
      }

      const routingHeaders = { localPart: localPart ?? "", recipientDomain, envelopeFrom };
      if (!verifyWorkerRequest(body, sig, ts, routingHeaders)) {
        logWorkerForwardFailed("invalid_signature");
        recordRawInbound("rejected", "invalid_signature");
        await reply.status(401).send({ error: "invalid signature" });
        return;
      }
      reservation?.verified();

      const nonceClaimed = await claimWorkerRequestNonce(getDb(), sig, new Date(Number(ts)));
      if (!nonceClaimed) {
        logWorkerForwardFailed("replayed_signature");
        recordRawInbound("rejected", "replayed_signature");
        await reply.status(401).send({ error: "invalid signature" });
        return;
      }

      if (!localPart) {
        logWorkerForwardFailed("missing_local_part");
        recordRawInbound("rejected", "missing_local_part");
        await reply.status(400).send({ error: "missing x-local-part header" });
        return;
      }

      const precheck = await admitRawPrecheck(getDb(), {
        localPart,
        recipientDomain,
        envelopeFrom,
        rawSizeBytes: body.length,
      });
      switch (precheck.kind) {
        case "alias_not_found":
          recordRawInbound("rejected", "alias_not_found");
          await reply.status(403).send({ error: "rejected" });
          return;

        case "hosted_blocklist":
          getLogger().info(
            {
              localPart,
              aliasId: precheck.alias.id,
              userId: precheck.alias.createdBy.toString(),
              blockType: precheck.block.blockType,
              blockId: precheck.block.id,
              reason: "hosted_blocklist",
            },
            "inbound.raw.rejected",
          );
          recordRawInbound("rejected", "hosted_blocklist");
          await reply.status(403).send({ error: "rejected" });
          return;

        case "plan_limit":
          recordRawInbound("rejected", precheck.reason);
          getLogger().info(
            {
              aliasId: precheck.alias.id,
              userId: precheck.userId.toString(),
              reason: precheck.reason,
            },
            "inbound.raw.rejected",
          );
          await settlePlanLimitRejection(getDb(), getApi(), precheck);
          await reply.status(precheck.status).send({ error: "rejected" });
          return;

        case "accepted":
          break;
      }
      const { alias } = precheck;

      const storedPath = rawEmailPath(config.rawEmailDir);

      // Persist the raw email and create its delivery log before acknowledging.
      // After 202, the VPS must already have a durable record for retry/recovery.
      const acceptedFor = { aliasId: alias.id, ownerId: alias.createdBy.toString() };
      const { queued, rejection } = await liveRawEmailTracker.runFor(storedPath, async () => {
        const rawEmailStorage = await writeRawEmail(storedPath, body);
        try {
          await writePendingRawEmailMeta(storedPath, {
            localPart,
            recipientDomain: recipientDomain ?? null,
            envelopeFrom: envelopeFrom ?? null,
            rawEmailEncryptionMode: rawEmailStorage.encryptionMode,
            rawEmailWrappedDek: rawEmailStorage.wrappedDek,
            rawEmailKekKeyId: rawEmailStorage.kekKeyId,
            correlationId: req.id,
            ...acceptedFor,
          });
        } catch (err: unknown) {
          await deleteFile(storedPath).catch(() => {});
          throw err;
        }

        const queued = await queueInboundEmail(getDb(), {
          rawEmail: body,
          rawEmailPath: storedPath,
          localPart,
          recipientDomain,
          acceptedFor,
          envelopeFrom,
          correlationId: req.id,
          rawEmailEncryption: rawEmailStorage,
        });

        const rejection = queued.queued ? null : rejectionPolicy(queued.result.reason);
        const isTerminalRejection = rejection?.deleteLive ?? false;

        if (isTerminalRejection) {
          // The email never reaches delivery_logs, so the raw .eml on disk has
          // no lifecycle owner: discard it now (.eml first; a failure keeps the
          // pending metadata, so recovery retries the discard).
          await discardPendingRawEmail(storedPath).catch((err: unknown) => {
            getLogger().warn({ err, storedPath }, "failed to delete rejected raw email");
          });
        } else if (queued.queued) {
          // The delivery log now owns the raw email; recovery must not.
          await deletePendingRawEmailMeta(storedPath).catch((err: unknown) => {
            getLogger().warn({ err, storedPath }, "failed to delete pending raw email metadata");
          });
        }

        return { queued, rejection };
      });

      if (!queued.queued && rejection) {
        // The policy for a missing reason is the unknown row: 202, kept.
        const reason: string = queued.result.reason ?? "unknown";
        recordRawInbound("rejected", reason);
        // One line per rejection, so "why did this alias stop getting mail"
        // has an answer per alias. Ids only: no sender, no subject.
        getLogger().info(
          {
            aliasId: queued.result.senderRejection?.aliasId ?? alias.id,
            userId: (queued.result.userId ?? alias.createdBy)?.toString(),
            reason,
          },
          "inbound.raw.rejected",
        );
        // A 202 rejection falls through to the accepted answer below.
        if (rejection.rawStatus !== 202) {
          if (isQuotaRejection(reason)) {
            // Prefer the owner and month resolved inside the queue
            // transaction — the route's own alias lookup may be stale, and a
            // recomputed month could straddle the UTC boundary and burn the
            // fresh month's claim.
            void notifyQuotaExhausted(
              getDb(),
              getApi(),
              queued.result.userId ?? alias.createdBy,
              reason,
              queued.result.month ?? usageMonthForDate(),
            );
          }
          await reply.status(rejection.rawStatus).send({ error: "rejected" });
          // After the response: tells the owner of a not-yet-working alias
          // why the mail bounced. Constant-time, never throws.
          if (reason === "sender_not_allowed") {
            admitRawSenderRejection({
              aliasId: queued.result.senderRejection?.aliasId ?? alias.id,
              headerFromDomain: queued.result.senderRejection?.headerFromDomain ?? null,
              envelopeFrom: normalizeEnvelopeSender(envelopeFrom),
              rawMime: body,
            });
          }
          return;
        }
      }

      if (queued.queued) {
        recordRawInbound("accepted", "accepted");
        // This accept may have pushed the user into the top band of their
        // monthly limit — warn once per month before mail starts bouncing.
        // The post-increment count from the queue transaction is authoritative:
        // re-reading usage here could miss the 80–99% band entirely during a
        // fast burst.
        const ownerId = queued.job.deliveryLog.userId ?? alias.createdBy;
        if (ownerId != null && queued.usage) {
          void notifyApproachingMonthlyLimit(
            getDb(),
            getApi(),
            ownerId,
            queued.usage.month,
            queued.usage.deliveredCount,
          );
        }
      }
      await reply.status(202).send({ status: "accepted" });

      if (!queued.queued) {
        return;
      }

      // Bound immediate post-202 delivery fan-out. Over the cap, leave the log
      // in "received" — the (sequential) retry worker drains it within minutes —
      // so an inbound flood cannot exhaust the DB pool or memory.
      if (pipelineTracker.inFlight >= config.maxInflightDeliveries) {
        recordDeliveryDeferred();
        getLogger().warn(
          {
            deliveryLogId: queued.job.deliveryLog.id,
            inFlight: pipelineTracker.inFlight,
            cap: config.maxInflightDeliveries,
          },
          "delivery deferred to retry worker: in-flight cap reached",
        );
        return;
      }

      pipelineTracker
        .runFor(queued.job.deliveryLog.id, () =>
          deliverQueuedEmail(getDb(), getApi(), queued.job, deliverySettings),
        )
        .catch((err: unknown) => {
          getLogger().error({ err, localPart }, "pipeline error");
        });
    }),
  );
}
