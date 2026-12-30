import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ATTEMPT_WAIT_BUDGET_MS,
  floodWaitMs,
  RETRY_TEXT_WAIT_BUDGET_MS,
  WaitBudget,
} from "../../../src/telegram/waitBudget.js";
import { SHUTDOWN_DEADLINE_MS } from "../../../src/startup/shutdown.js";

const failure = (retryAfter: number | null, code = 429) => ({
  code,
  description: "Too Many Requests",
  transient: true,
  migrateToChatId: null,
  retryAfter,
});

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

  it("finishes an early timer before releasing a paced retry, charging the budget once", async () => {
    const start = Date.now();
    const clock = vi.spyOn(performance, "now").mockImplementation(() => {
      const ms = Date.now() - start;
      return ms === 1000 ? 999.8 : ms;
    });
    try {
      const budget = new WaitBudget(1000);
      budget.noteFailure(failure(1));
      const waited = budget.wait(0);
      await vi.runAllTimersAsync();
      expect(await waited).toBe(true);
      expect(Date.now() - start).toBe(1001);
      expect(await budget.wait(1)).toBe(false);
    } finally {
      clock.mockRestore();
    }
  });

  it("extends a wait to the flood limit's end and charges the time once", async () => {
    const budget = new WaitBudget(5_000);
    const start = Date.now();
    budget.noteFailure(failure(4));
    // An earlier end or another kind of failure does not move it.
    budget.noteFailure(failure(2));
    budget.noteFailure(failure(null, 500));
    await vi.advanceTimersByTimeAsync(1_000);

    const wait = budget.wait(2_000);
    await vi.runAllTimersAsync();
    expect(await wait).toBe(true);
    expect(Date.now() - start).toBe(4_000);
    expect(await budget.wait(0)).toBe(true);

    const rest = budget.wait(2_000);
    await vi.runAllTimersAsync();
    expect(await rest).toBe(true);
    expect(Date.now() - start).toBe(6_000);
  });

  it("shares the flood limit, not the time, with the attempt's other budget", async () => {
    const attempt = new WaitBudget(20_000);
    const text = new WaitBudget(3_000, attempt);
    text.noteFailure(failure(10));
    expect(text.blocked).toBe(true);
    expect(attempt.blocked).toBe(false);
    expect(await text.wait(0)).toBe(false);

    const wait = attempt.wait(0);
    await vi.runAllTimersAsync();
    expect(await wait).toBe(true);
    expect(text.blocked).toBe(false);
  });
});

describe("floodWaitMs", () => {
  it.each([
    [null, 1000],
    [0, 1000],
    [7, 7000],
  ])("with retryAfter %s waits %i ms", (retryAfter, expected) => {
    expect(floodWaitMs(failure(retryAfter), 1000)).toBe(expected);
  });
});
