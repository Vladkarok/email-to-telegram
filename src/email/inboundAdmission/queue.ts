/**
 * The queue stage of inbound admission, run by the raw route and by raw
 * recovery.
 *
 * Resolves the destination alias, which must be the one the mail was accepted
 * for, enforces allow-rules (or lets a first mail in while the alias waits for
 * one), checks for duplicates and rate limits, then
 * atomically commits the delivery log and charges monthly usage within a
 * single advisory-locked transaction.
 */
import { randomUUID } from "crypto";
import { sql } from "drizzle-orm";
import { MailParseTimeoutError, UnparseableEmailError } from "../mailParsing.js";
import { parseEmail, sanitizeAddressField } from "../parser.js";
import { isDuplicate } from "../dedup.js";
import { findAliasById } from "../../db/repos/aliases.js";
import { closeFirstMailWindow, isFirstMailWindowOpen } from "../../db/repos/aliasActivation.js";
import { listAllowRules } from "../../db/repos/allowRules.js";
import { findAliasForInbound } from "../inboundRouting.js";
import { createDeliveryLog } from "../../db/repos/deliveryLogs.js";
import { prepareDeliveryLogMetadataWrite } from "../../security/deliveryLogMetadata.js";
import { checkInboundLimitForPlan, resolveInboundPlan } from "../../billing/limits.js";
import { incrementUserUsageMonth, usageMonthForDate } from "../../db/repos/usage.js";
import { incrementUserStorageUsage } from "../../db/repos/storageUsage.js";
import type { Db, PipelineInput, QueueInboundResult } from "../pipeline/types.js";
import { recordQuotaRejection } from "../../observability/metrics.js";
import { getLogger } from "../../utils/logger.js";
import { normalizeEnvelopeSender } from "../envelopeSender.js";
import { evaluateAllowRules, hasAuthenticatedRuleCandidate } from "../allowRuleEvaluator.js";
import { authenticateSender, type SenderAuthResult } from "../authenticateSender.js";
import { firstMailRuleFor } from "../firstMail.js";
import { isAcceptedAlias } from "./acceptedAlias.js";
import { isOverHourlyCap } from "./checks.js";
import { isQuotaRejection, type QueueRejectionReason } from "./policy.js";

export async function queueInboundEmail(db: Db, input: PipelineInput): Promise<QueueInboundResult> {
  try {
    return await admitAndQueue(db, input);
  } catch (err: unknown) {
    const reason = parseFailureReason(err);
    if (!reason) throw err;
    // An unparseable mail is dropped for good, in recovery without any other trace.
    getLogger().warn(
      { err, correlationId: input.correlationId, rawSizeBytes: input.rawEmail.length },
      `inbound.${reason}`,
    );
    return { queued: false, result: { ok: false, reason } };
  }
}

function parseFailureReason(err: unknown): QueueRejectionReason | null {
  if (err instanceof UnparseableEmailError) return "message_unparseable";
  if (err instanceof MailParseTimeoutError) return "message_parse_timeout";
  return null;
}

async function admitAndQueue(db: Db, input: PipelineInput): Promise<QueueInboundResult> {
  const { rawEmail, localPart } = input;

  // 1. Resolve alias
  const alias = await findAliasForInbound(db, {
    localPart,
    recipientDomain: input.recipientDomain,
  });
  if (!alias || alias.status !== "active" || !isAcceptedAlias(alias, input.acceptedFor)) {
    return { queued: false, result: { ok: false, reason: "alias_not_found" } };
  }

  // 2. Parse email
  const parsed = await parseEmail(rawEmail, rawEmail.length);

  // 3. Allow-rule check. Rules match the authenticated RFC5322 From identity,
  // not the claimed SMTP envelope sender supplied by the Worker.
  const envelopeFrom = normalizeEnvelopeSender(input.envelopeFrom);
  const allowRules = await listAllowRules(db, alias.id);
  let senderAuth;
  if (hasAuthenticatedRuleCandidate(allowRules, parsed.headerFromEmail, parsed.headerFromDomain)) {
    senderAuth = await authenticateSender(rawEmail, envelopeFrom);
  }
  const allowEvaluation = evaluateAllowRules(allowRules, senderAuth);
  let firstMail: FirstMail | null = null;
  let reason = allowEvaluation.allowed
    ? null
    : (allowEvaluation.reason ?? ("sender_not_allowed" as const));
  if (
    reason === "sender_not_allowed" &&
    !input.fromRecovery &&
    (await isFirstMailWindowOpen(db, alias.id))
  ) {
    // The alias waits for its first mail: any authenticated sender gets in once.
    senderAuth ??= await authenticateSender(rawEmail, envelopeFrom);
    if (senderAuth.status === "temperror") {
      reason = "sender_auth_temperror";
    } else {
      const sender = firstMailRuleFor(senderAuth);
      if (sender !== null) {
        firstMail = { sender, senderAuth };
        reason = null;
      }
    }
  }
  if (reason !== null) {
    return {
      queued: false,
      result: {
        ok: false,
        reason,
        ...(reason === "sender_not_allowed"
          ? {
              senderRejection: { aliasId: alias.id, headerFromDomain: parsed.headerFromDomain },
            }
          : {}),
      },
    };
  }

  return await queueAllowedInboundEmail(db, input, alias, parsed, envelopeFrom, firstMail);
}

/** A mail no allow rule matched, which needs the first-mail window. */
interface FirstMail {
  /** The rule to offer. */
  sender: string;
  senderAuth: SenderAuthResult;
}

async function queueAllowedInboundEmail(
  db: Db,
  input: PipelineInput,
  alias: NonNullable<Awaited<ReturnType<typeof findAliasForInbound>>>,
  parsed: Awaited<ReturnType<typeof parseEmail>>,
  envelopeFrom: string | null,
  firstMail: FirstMail | null,
): Promise<QueueInboundResult> {
  const { rawEmail } = input;

  const reservedAttachmentBytes = parsed.attachments.reduce(
    (sum, attachment) => sum + BigInt(attachment.sizeBytes ?? 0),
    0n,
  );
  // One month for the whole decision: limit check, counter increment, and the
  // caller's notification claim must agree even across a UTC month boundary.
  const month = usageMonthForDate();
  const queueResult = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${alias.createdBy})`);

    // Serialize per-alias queue decisions so the hourly cap cannot be exceeded
    // by concurrent requests racing between COUNT(*) and INSERT.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${alias.id}))`);

    // Read again under the owner's lock, which an account erasure takes too.
    const currentAlias = await findAliasById(tx, alias.id);
    if (currentAlias?.status !== "active" || currentAlias.createdBy !== alias.createdBy) {
      return { kind: "alias_not_found" as const };
    }

    // One plan for the quota check and the hourly cap, read under the locks
    // (this also covers recovery, which queues through here too).
    const inboundPlan = await resolveInboundPlan(tx, alias.createdBy);
    const inboundLimit = await checkInboundLimitForPlan(
      tx,
      inboundPlan,
      rawEmail.length,
      BigInt(rawEmail.length) + reservedAttachmentBytes,
      month,
    );
    if (!inboundLimit.ok) {
      // Quota-exhaustion rejections count as lost mail; per-message conditions
      // (size, rate, duplicate) do not. The route notifies after commit, so
      // the reminder it may send already sees this increment.
      if (isQuotaRejection(inboundLimit.code)) {
        await incrementUserUsageMonth(tx, {
          userId: alias.createdBy,
          month,
          rejectedCount: 1,
        });
      }
      return { kind: "inbound_limit" as const, limit: inboundLimit };
    }

    const dup = await isDuplicate(tx, {
      messageId: parsed.messageId,
      bodySha256: parsed.bodySha256,
      aliasId: alias.id,
      bodyDedupEnabled: alias.bodyDedupEnabled ?? false,
    });
    if (dup) {
      return { kind: "duplicate" as const };
    }

    // While this mail was authenticated the owner may have allowed its sender,
    // or another mail may have taken the window.
    let firstMailSender: string | null = null;
    if (
      firstMail !== null &&
      !evaluateAllowRules(await listAllowRules(tx, alias.id), firstMail.senderAuth).allowed
    ) {
      if (!(await isFirstMailWindowOpen(tx, alias.id))) {
        return { kind: "sender_not_allowed" as const };
      }
      firstMailSender = firstMail.sender;
    }

    // The hour is measured after the locks, which may have waited.
    if (await isOverHourlyCap(tx, alias.id, inboundPlan)) {
      return firstMailSender === null
        ? { kind: "rate_limited" as const }
        : { kind: "first_mail_deferred" as const };
    }

    const deliveryLogId = randomUUID();
    const deliveryLogMetadata = await prepareDeliveryLogMetadataWrite(deliveryLogId, {
      envelopeFrom: sanitizeAddressField(envelopeFrom),
      headerFrom: parsed.headerFrom,
      subject: parsed.subject,
    });

    // 5. Create delivery log — null means a concurrent pipeline beat us (race dedup)
    const deliveryLog = await createDeliveryLog(tx, {
      id: deliveryLogId,
      emailAddressId: alias.id,
      userId: alias.createdBy,
      messageIdHeader: parsed.messageId,
      bodySha256: parsed.bodySha256,
      bodyDedupApplied: alias.bodyDedupEnabled ?? false,
      envelopeFrom: deliveryLogMetadata.envelopeFrom,
      headerFrom: deliveryLogMetadata.headerFrom,
      subject: deliveryLogMetadata.subject,
      metadataCiphertext: deliveryLogMetadata.metadataCiphertext,
      metadataEncryptionMode: deliveryLogMetadata.metadataEncryptionMode,
      metadataWrappedDek: deliveryLogMetadata.metadataWrappedDek,
      metadataKekKeyId: deliveryLogMetadata.metadataKekKeyId,
      metadataEncryptedAt: deliveryLogMetadata.metadataEncryptedAt,
      rawSizeBytes: parsed.rawSizeBytes,
      rawEmailPath: input.rawEmailPath ?? null,
      rawEmailEncryptionMode: input.rawEmailEncryption?.encryptionMode ?? "none",
      rawEmailWrappedDek: input.rawEmailEncryption?.wrappedDek ?? null,
      rawEmailKekKeyId: input.rawEmailEncryption?.kekKeyId ?? null,
      rawEmailEncryptedAt: input.rawEmailEncryption?.encryptedAt ?? null,
      hasAttachments: parsed.attachments.length > 0,
      reservedAttachmentBytes,
      firstMailSender,
      finalStatus: "received",
    });
    if (!deliveryLog) {
      return { kind: "duplicate" as const };
    }

    // The alias lock keeps other mail out, so this is the one mail let in.
    if (firstMailSender !== null) await closeFirstMailWindow(tx, alias.id);

    // Hosted monthly usage is charged once the email is accepted into durable processing.
    // This intentionally counts later Telegram send failures because infrastructure was used.
    const usageAfterCharge = await incrementUserUsageMonth(tx, {
      userId: alias.createdBy,
      month,
      deliveredCount: 1,
    });
    await incrementUserStorageUsage(tx, alias.createdBy, {
      rawEmailBytes: BigInt(rawEmail.length),
      attachmentBytes: reservedAttachmentBytes,
    });

    return {
      kind: "queued" as const,
      deliveryLog,
      deliveredCount: usageAfterCharge.deliveredCount,
    };
  });

  if (queueResult.kind === "alias_not_found") {
    return { queued: false, result: { ok: false, reason: "alias_not_found" } };
  }

  if (queueResult.kind === "sender_not_allowed") {
    return {
      queued: false,
      result: {
        ok: false,
        reason: "sender_not_allowed",
        senderRejection: { aliasId: alias.id, headerFromDomain: parsed.headerFromDomain },
      },
    };
  }

  if (queueResult.kind === "duplicate") {
    return { queued: false, result: { ok: false, reason: "duplicate" } };
  }

  if (queueResult.kind === "rate_limited" || queueResult.kind === "first_mail_deferred") {
    return { queued: false, result: { ok: false, reason: queueResult.kind } };
  }

  if (queueResult.kind === "inbound_limit") {
    recordQuotaRejection(queueResult.limit.code);
    return {
      queued: false,
      result: { ok: false, reason: queueResult.limit.code, userId: alias.createdBy, month },
    };
  }

  return {
    queued: true,
    usage: { month, deliveredCount: queueResult.deliveredCount },
    job: {
      alias,
      parsed,
      deliveryLog: queueResult.deliveryLog,
      envelopeFrom,
      correlationId: input.correlationId,
    },
  };
}
