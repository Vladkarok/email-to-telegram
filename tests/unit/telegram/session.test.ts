import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getPending,
  setPending,
  clearPending,
  startSessionSweep,
  destroySessionStore,
  afterRejection,
  retryWindowClosed,
  clearPendingOnMessage,
  clearPendingIfOnMessage,
  matchPendingOnMessage,
  markPromptEnded,
  promptEnded,
  PROMPT_RETRY_WINDOW_MS,
  type PendingAllowRule,
} from "../../../src/telegram/session.js";

describe("session", () => {
  it("returns undefined when no pending action is set", () => {
    expect(getPending(1)).toBeUndefined();
  });

  it("returns the pending action after setPending", () => {
    setPending(10, { action: "newemail", chatId: -100n, chatTitle: "My Group" });
    const p = getPending(10);
    expect(p?.action).toBe("newemail");
    if (p?.action === "newemail") {
      expect(p.chatId).toBe(-100n);
      expect(p.chatTitle).toBe("My Group");
    }
  });

  it("clears pending after clearPending", () => {
    setPending(20, { action: "newemail", chatId: -200n, chatTitle: "X" });
    clearPending(20);
    expect(getPending(20)).toBeUndefined();
  });

  it("clearPending is a no-op when nothing is pending", () => {
    expect(() => clearPending(9999)).not.toThrow();
  });

  it("stores PendingAllowRule action", () => {
    setPending(30, { action: "allowrule", aliasId: "abc-123", aliasLocalPart: "alerts" });
    const p = getPending(30);
    expect(p?.action).toBe("allowrule");
    if (p?.action === "allowrule") {
      expect(p.aliasId).toBe("abc-123");
      expect(p.aliasLocalPart).toBe("alerts");
    }
  });

  it("isolates sessions per userId", () => {
    setPending(40, { action: "newemail", chatId: -400n, chatTitle: "A" });
    setPending(41, { action: "newemail", chatId: -410n, chatTitle: "B" });
    expect(getPending(40)?.action).toBe("newemail");
    expect(getPending(41)?.action).toBe("newemail");
    clearPending(40);
    expect(getPending(40)).toBeUndefined();
    expect(getPending(41)).toBeDefined();
  });

  describe("TTL eviction", () => {
    beforeEach(() => {
      vi.useFakeTimers();
      destroySessionStore();
    });

    afterEach(() => {
      destroySessionStore();
      vi.useRealTimers();
    });

    it("evicts an expired session on read", () => {
      setPending(50, { action: "newemail", chatId: -500n, chatTitle: "Z" });
      vi.advanceTimersByTime(31 * 60 * 1000); // past 30-minute TTL
      expect(getPending(50)).toBeUndefined();
    });

    it("startSessionSweep registers one timer idempotently and destroySessionStore clears both timer and state", () => {
      expect(vi.getTimerCount()).toBe(0);

      startSessionSweep();
      expect(vi.getTimerCount()).toBe(1);

      startSessionSweep();
      expect(vi.getTimerCount()).toBe(1);

      setPending(60, { action: "newemail", chatId: -600n, chatTitle: "W" });
      destroySessionStore();

      expect(vi.getTimerCount()).toBe(0);
      expect(getPending(60)).toBeUndefined();
    });

    it("destroySessionStore clears state when sweep was never started", () => {
      setPending(70, { action: "newemail", chatId: -700n, chatTitle: "V" });
      destroySessionStore();
      expect(vi.getTimerCount()).toBe(0);
      expect(getPending(70)).toBeUndefined();
    });
  });
});

describe("prompt retries", () => {
  const prompt: PendingAllowRule = {
    action: "allowrule",
    aliasId: "a",
    aliasLocalPart: "alerts",
    promptChatId: 1,
  };

  it("keeps a prompt open for two more tries within the window, then closes it", () => {
    const first = afterRejection(prompt, 1_000);
    expect(first).toEqual({ ...prompt, rejections: 1, retryUntil: 1_000 + PROMPT_RETRY_WINDOW_MS });
    const second = afterRejection(first!, 2_000);
    expect(second).toMatchObject({ rejections: 2, retryUntil: 2_000 + PROMPT_RETRY_WINDOW_MS });
    expect(afterRejection(second!, 3_000)).toBeUndefined();
  });

  it("counts the window only after a turned-down answer", () => {
    expect(retryWindowClosed(prompt, Number.MAX_SAFE_INTEGER)).toBe(false);
    const reopened = afterRejection(prompt, 0)!;
    expect(retryWindowClosed(reopened, PROMPT_RETRY_WINDOW_MS)).toBe(false);
    expect(retryWindowClosed(reopened, PROMPT_RETRY_WINDOW_MS + 1)).toBe(true);
  });
});

describe("clearPendingOnMessage", () => {
  it("ends only the prompts shown on that message", () => {
    setPending(31, { action: "alias_label", aliasId: "a", promptChatId: -5, promptMessageId: 7 });
    setPending(32, { action: "alias_label", aliasId: "b", promptChatId: -5, promptMessageId: 8 });
    setPending(33, { action: "alias_label", aliasId: "c", promptChatId: -6, promptMessageId: 7 });

    clearPendingOnMessage(-5, 7);

    expect(getPending(31)).toBeUndefined();
    expect(getPending(32)).toBeDefined();
    expect(getPending(33)).toBeDefined();
  });
});

describe("ended prompts", () => {
  it("remembers an ended prompt message for ten minutes", () => {
    markPromptEnded(-7, 3, 0);
    expect(promptEnded(-7, 3, 10 * 60 * 1000)).toBe(true);
    expect(promptEnded(-7, 3, 10 * 60 * 1000 + 1)).toBe(false);
    expect(promptEnded(-7, 4, 0)).toBe(false);
  });

  describe("a prompt on the tapped message", () => {
    const allowRule: PendingAllowRule = {
      action: "allowrule",
      aliasId: "a1",
      aliasLocalPart: "alerts",
      promptChatId: -7,
      promptMessageId: 3,
    };

    it("matches only the same chat and message", () => {
      expect(matchPendingOnMessage(allowRule, { chatId: -7, messageId: 3 })).toBe(allowRule);
      expect(matchPendingOnMessage(allowRule, { chatId: -7, messageId: 4 })).toBeUndefined();
      expect(matchPendingOnMessage(allowRule, { chatId: -8, messageId: 3 })).toBeUndefined();
      expect(matchPendingOnMessage(allowRule, { chatId: -7 })).toBeUndefined();
      expect(matchPendingOnMessage(undefined, { chatId: -7, messageId: 3 })).toBeUndefined();
    });

    it("matches only the asked kind of prompt", () => {
      const at = { chatId: -7, messageId: 3 };
      expect(matchPendingOnMessage(allowRule, at, "allowrule")).toBe(allowRule);
      expect(matchPendingOnMessage(allowRule, at, "alias_label")).toBeUndefined();
    });

    it("matches a prompt from before prompts knew their message anywhere in its chat", () => {
      const legacy = { action: "newemail", chatId: -7n, chatTitle: "G", promptChatId: -7 } as const;
      expect(matchPendingOnMessage(legacy, { chatId: -7, messageId: 9 })).toBe(legacy);
      expect(matchPendingOnMessage(legacy, { chatId: -8, messageId: 9 })).toBeUndefined();
    });

    it("clears the user's prompt only when it is the one on the tapped message", () => {
      setPending(70, allowRule);

      expect(clearPendingIfOnMessage(70, { chatId: -7, messageId: 4 })).toBeUndefined();
      expect(clearPendingIfOnMessage(70, { chatId: -7, messageId: 3 }, "alias_label")).toBe(
        undefined,
      );
      expect(getPending(70)).toBe(allowRule);

      expect(clearPendingIfOnMessage(70, { chatId: -7, messageId: 3 }, "allowrule")).toBe(
        allowRule,
      );
      expect(getPending(70)).toBeUndefined();
    });
  });
});
