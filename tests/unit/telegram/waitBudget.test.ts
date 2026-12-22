import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ATTEMPT_WAIT_BUDGET_MS,
  floodWaitMs,
  RETRY_TEXT_WAIT_BUDGET_MS,
  WaitBudget,
} from "../../../src/telegram/waitBudget.js";
import { SHUTDOWN_DEADLINE_MS } from "../../../src/startup/shutdown.js";

describe("WaitBudget", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fits inside the shutdown deadline", () => {
    // A retry can spend its text budget and then the attempt's.
    expect(ATTEMPT_WAIT_BUDGET_MS + RETRY_TEXT_WAIT_BUDGET_MS).toBeLessThan(SHUTDOWN_DEADLINE_MS);
  });

  it("waits the full time, and refuses a wait the rest does not cover at once", async () => {
    const budget = new WaitBudget(5_000);
    const start = Date.now();

    const first = budget.wait(3_000);
    await vi.runAllTimersAsync();
    expect(await first).toBe(true);
    expect(Date.now() - start).toBe(3_000);

    expect(await budget.wait(3_000)).toBe(false);
    expect(Date.now() - start).toBe(3_000);

    // A refused wait costs nothing.
    const last = budget.wait(2_000);
    await vi.runAllTimersAsync();
    expect(await last).toBe(true);
    expect(await budget.wait(1)).toBe(false);
  });
});

describe("floodWaitMs", () => {
  const failure = (retryAfter: number | null) => ({
    code: 429,
    description: "Too Many Requests",
    transient: true,
    migrateToChatId: null,
    retryAfter,
  });

  it.each([
    [null, 1000],
    [0, 1000],
    [7, 7000],
  ])("with retryAfter %s waits %i ms", (retryAfter, expected) => {
    expect(floodWaitMs(failure(retryAfter), 1000)).toBe(expected);
  });
});
