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

export class WaitBudget {
  private remainingMs: number;

  constructor(totalMs: number = ATTEMPT_WAIT_BUDGET_MS) {
    this.remainingMs = totalMs;
  }

  /** Waits and resolves true, or resolves false at once when the budget is too small. */
  async wait(ms: number): Promise<boolean> {
    if (ms > this.remainingMs) return false;
    this.remainingMs -= ms;
    await new Promise((resolve) => setTimeout(resolve, ms));
    return true;
  }
}

/** How long to wait after `failure`: Telegram's own figure when it gave a longer one, else `backoffMs`. */
export function floodWaitMs(failure: TelegramSendFailure, backoffMs: number): number {
  return Math.max(backoffMs, (failure.retryAfter ?? 0) * 1000);
}
