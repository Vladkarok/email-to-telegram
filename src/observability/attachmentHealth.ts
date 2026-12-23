/**
 * In-memory record of delivered mail whose photos were lost, for the uptime
 * check. The database keeps no trace of such a loss: the log is `delivered`.
 */
interface AttachmentLoss {
  atMs: number;
  recipientSide: boolean;
}

/** Longest window anyone asks about; older losses are dropped. */
const KEEP_MS = 24 * 60 * 60 * 1000;

/** By delivery log: a mail that loses photos in several steps is one mail. */
const losses = new Map<string, AttachmentLoss>();

export function noteAttachmentsLost(
  deliveryLogId: string,
  recipientSide: boolean,
  nowMs: number = Date.now(),
): void {
  for (const [id, loss] of losses) if (nowMs - loss.atMs > KEEP_MS) losses.delete(id);
  const earlier = losses.get(deliveryLogId);
  losses.set(deliveryLogId, {
    atMs: nowMs,
    recipientSide: recipientSide && (earlier?.recipientSide ?? true),
  });
}

/** Mails that lost attachments within `windowMs`, up to 24 h. */
export function countMailsWithLostAttachments(
  windowMs: number,
  ignoreRecipientSide: boolean,
  nowMs: number = Date.now(),
): number {
  return [...losses.values()].filter(
    (loss) => nowMs - loss.atMs <= windowMs && !(ignoreRecipientSide && loss.recipientSide),
  ).length;
}

export function resetAttachmentHealthForTests(): void {
  losses.clear();
}
