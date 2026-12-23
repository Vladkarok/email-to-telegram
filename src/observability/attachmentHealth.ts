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

let losses: AttachmentLoss[] = [];

/** One call per mail, however many attachments it lost. */
export function noteAttachmentsLost(recipientSide: boolean, nowMs: number = Date.now()): void {
  losses = losses.filter((loss) => nowMs - loss.atMs <= KEEP_MS);
  losses.push({ atMs: nowMs, recipientSide });
}

/** Mails that lost attachments within `windowMs`, up to 24 h. */
export function countMailsWithLostAttachments(
  windowMs: number,
  ignoreRecipientSide: boolean,
  nowMs: number = Date.now(),
): number {
  return losses.filter(
    (loss) => nowMs - loss.atMs <= windowMs && !(ignoreRecipientSide && loss.recipientSide),
  ).length;
}

export function resetAttachmentHealthForTests(): void {
  losses = [];
}
