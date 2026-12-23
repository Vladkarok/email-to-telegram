/**
 * Shared types for the inbound email pipeline.
 *
 * Imported by the queue stage (../inboundAdmission/queue.ts), deliver.ts and index.ts.
 * Do not add business logic here — types only.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../../db/schema.js";
import type { EmailAddress, DeliveryLog } from "../../db/schema.js";
import type { parseEmail } from "../parser.js";
import type { StorageEncryptionMetadata } from "../../security/encryption.js";
import type { AcceptedFor } from "../inboundAdmission/acceptedAlias.js";
import type { QueueRejectionReason } from "../inboundAdmission/policy.js";

export type Db = NodePgDatabase<typeof schema>;

export interface PipelineInput {
  rawEmail: Buffer;
  /** Path where the raw email was persisted on disk (for retry). */
  rawEmailPath?: string;
  localPart: string;
  recipientDomain?: string;
  /** The alias the mail was accepted for; the address must still resolve to it. */
  acceptedFor: AcceptedFor;
  /**
   * Set by raw recovery, which queues a copy kept on disk. Such a copy is never
   * taken as an alias's first mail: it may be older than the wait for one, and
   * its sender was not told that it arrived, so it sends the mail again.
   */
  fromRecovery?: boolean;
  /** HTTP request ID for correlating pipeline log entries to an inbound request. */
  correlationId?: string;
  /**
   * SMTP envelope sender (MAIL FROM) as received by the Cloudflare Worker via message.from.
   * Claimed by the sending server, not authenticated: it is stored for logs and used as
   * the SPF identity, never to decide an allow rule. Allow rules match the From: header
   * identity, and only when that domain authenticates (see inboundAdmission/queue.ts).
   */
  envelopeFrom?: string;
  /** Encryption metadata for the persisted raw email file, if one exists. */
  rawEmailEncryption?: StorageEncryptionMetadata;
}

export interface PipelineResult {
  ok: boolean;
  reason?: string;
  /**
   * Owner of the alias that the rejection decision was made for, resolved
   * fresh inside the queue transaction. Callers must prefer this over any
   * alias row they resolved earlier in the request (ownership can change
   * between the route's lookup and the locked queue decision).
   */
  userId?: bigint;
  /**
   * Usage month the rejection decision was made against. Callers must use
   * this (not a recomputed "now") for notification claims so a request that
   * straddles the UTC month boundary cannot burn the fresh month's slot.
   */
  month?: string;
  /**
   * Set on a `sender_not_allowed` rejection: the alias the decision was made
   * for and the header From domain when the mail has exactly one From
   * address. Feeds the owner's first-bounce notice.
   */
  senderRejection?: { aliasId: string; headerFromDomain: string | null };
}

/** A queue-stage refusal; its outcome is the policy row for `reason`. */
export interface QueueRejection extends PipelineResult {
  ok: false;
  reason: QueueRejectionReason;
}

export interface QueuedInboundEmail {
  alias: EmailAddress;
  parsed: Awaited<ReturnType<typeof parseEmail>>;
  deliveryLog: DeliveryLog;
  envelopeFrom: string | null;
  correlationId?: string;
}

export type QueueInboundResult =
  | {
      queued: true;
      job: QueuedInboundEmail;
      /**
       * Post-increment monthly usage captured inside the locked queue
       * transaction. The approaching-limit warning must use this instead of
       * re-reading usage, or a fast burst through the 80–99% band can pass
       * the threshold unobserved.
       */
      usage?: { month: string; deliveredCount: number };
    }
  | { queued: false; result: QueueRejection };
