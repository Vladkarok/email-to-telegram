import type { TelegramSendFailure } from "./errorClassifier.js";

/**
 * The time one delivery attempt may spend waiting between Telegram calls,
 * shared by its text, photo and fallback sends. A flood wait can be minutes
 * long, while a shutdown gives a running attempt 25 s (SHUTDOWN_DEADLINE_MS),
 * so the budget stays below that with room for the sends themselves. A wait it
 * does not cover is refused at once: sending sooner than Telegram asked would
 * only be refused again.
 */
export const ATTEMPT_WAIT_BUDGET_MS = 20_000;

/**
 * What the text of a retry may wait: just the sender's own backoff. The retry
 * worker sends mail one by one and tries again on its next run, so waiting out
 * one chat's flood limit here would only hold up everyone else's retries.
 */
export const RETRY_TEXT_WAIT_BUDGET_MS = 3_000;

/** The wait after a 429 that names none, or a shorter one. */
const MIN_FLOOD_WAIT_MS = 1_000;

export class WaitBudget {
  private remainingMs: number;
  /** When Telegram accepts the next send again, on the `performance.now()` clock. */
  private readonly flood: { endsAt: number };

  /** `sharedWith`: another budget of the same attempt, for which the same flood limit holds. */
  constructor(totalMs: number = ATTEMPT_WAIT_BUDGET_MS, sharedWith?: WaitBudget) {
    this.remainingMs = totalMs;
    this.flood = sharedWith?.flood ?? { endsAt: 0 };
  }

  /** Call for every failed send that another one may follow: a 429 holds that one back. */
  noteFailure(failure: TelegramSendFailure): void {
    if (failure.code !== 429) return;
    const endsAt = performance.now() + floodWaitMs(failure, MIN_FLOOD_WAIT_MS);
    this.flood.endsAt = Math.max(this.flood.endsAt, endsAt);
  }

  /** What is left of the longest flood limit noted, in ms; 0 without one. */
  get floodLeftMs(): number {
    return this.floodRemainingMs();
  }

  /** True while the budget cannot cover the rest of a flood limit. */
  get blocked(): boolean {
    return this.floodRemainingMs() > this.remainingMs;
  }

  /**
   * Waits `ms`, or longer until a flood limit ends, and resolves true.
   * Resolves false at once when the budget is too small.
   */
  async wait(ms: number): Promise<boolean> {
    const waitMs = Math.max(ms, this.floodRemainingMs());
    if (waitMs > this.remainingMs) return false;
    if (waitMs <= 0) return true;
    this.remainingMs -= waitMs;
    // A timer may wake a fraction of a millisecond early. Finish this
    // wait before the chat gate checks the same monotonic clock again.
    const until = performance.now() + waitMs;
    let left = waitMs;
    do {
      await new Promise((resolve) => setTimeout(resolve, left));
      left = Math.ceil(until - performance.now());
    } while (left > 0);
    return true;
  }

  /** In whole milliseconds, as a timer takes them. */
  private floodRemainingMs(): number {
    return Math.max(0, Math.ceil(this.flood.endsAt - performance.now()));
  }
}

/** How long to wait after `failure`: Telegram's own figure when it gave a longer one, else `backoffMs`. */
export function floodWaitMs(failure: TelegramSendFailure, backoffMs: number): number {
  return Math.max(backoffMs, (failure.retryAfter ?? 0) * 1000);
}
