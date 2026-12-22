import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GrammyError, type Api } from "grammy";
import { CB_ALIAS_DETAIL } from "../../../src/telegram/callbacks.js";
import { getMessages } from "../../../src/i18n/index.js";
import { WaitBudget } from "../../../src/telegram/waitBudget.js";

const mockFindUserById = vi.fn();
const mockFindChatById = vi.fn();
vi.mock("../../../src/db/repos/users.js", () => ({
  findUserById: (...args: unknown[]): unknown => mockFindUserById(...args),
}));
vi.mock("../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));
const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }));
vi.mock("../../../src/utils/logger.js", () => ({ getLogger: () => mockLogger }));

const { buildDeadRouteNotice, sendDeadRouteNotice } =
  await import("../../../src/telegram/deadRouteNotice.js");

const LOCALES = ["en", "uk", "fr", "it"] as const;
const REASONS = ["topic_deleted", "chat_unreachable"] as const;
const alias = {
  id: "3f0e8a52-7f0a-4d1e-9a55-0f6a4f1f2b11",
  fullAddress: "alerts@mail.example.com",
  chatId: -100n,
  createdBy: 7n,
};

describe("buildDeadRouteNotice", () => {
  describe.each(LOCALES)("in %s", (locale) => {
    const m = getMessages(locale);

    it.each(REASONS)("names the alias, the chat and the way out for %s", (reason) => {
      const { text } = buildDeadRouteNotice(alias, "Team", reason, locale);
      expect(text).toContain("<code>alerts@mail.example.com</code>");
      expect(text).toContain("<b>Team</b>");
      expect(text).toContain("/listemail");
      expect(text).not.toContain("/settings");
      // The buttons it tells the owner to tap carry exactly these labels.
      expect(text).toContain(m.newemail.manageAliasButton);
      expect(text).toContain(m.aliasMenu.moveButton);
      expect(text).toContain(m.aliasMenu.resumeButton);
    });

    it("offers General only while the chat still exists", () => {
      const general = m.aliasMenu.topicGeneralButton;
      const text = (reason: (typeof REASONS)[number]): string =>
        buildDeadRouteNotice(alias, "Team", reason, locale).text;
      expect(text("topic_deleted")).toContain(general);
      expect(text("chat_unreachable")).not.toContain(general);
    });
  });

  it("gives each locale and reason its own text", () => {
    const texts = LOCALES.flatMap((locale) =>
      REASONS.map((reason) => buildDeadRouteNotice(alias, "Team", reason, locale).text),
    );
    expect(new Set(texts).size).toBe(LOCALES.length * REASONS.length);
  });

  it("links the alias card", () => {
    const { keyboard } = buildDeadRouteNotice(alias, "Team", "topic_deleted", "en");
    expect(keyboard.inline_keyboard).toEqual([
      [
        {
          text: getMessages("en").newemail.manageAliasButton,
          callback_data: CB_ALIAS_DETAIL.build(alias.id),
        },
      ],
    ]);
  });

  it("escapes the chat title, and does without one", () => {
    expect(buildDeadRouteNotice(alias, "<b>&", "topic_deleted", "en").text).toContain(
      "<b>&lt;b&gt;&amp;</b>",
    );
    expect(buildDeadRouteNotice(alias, null, "topic_deleted", "en").text).toContain(
      getMessages("en").senderIntent.aliasChat,
    );
  });
});

describe("sendDeadRouteNotice", () => {
  const sendMessage = vi.fn();
  const api = { sendMessage } as unknown as Api;

  const flood = (retryAfter: number): GrammyError =>
    new GrammyError(
      "Call to 'sendMessage' failed!",
      {
        ok: false,
        error_code: 429,
        description: `Too Many Requests: retry after ${retryAfter}`,
        parameters: { retry_after: retryAfter },
      },
      "sendMessage",
      {},
    );

  async function send(budget = new WaitBudget()): Promise<void> {
    const done = sendDeadRouteNotice({} as never, api, alias, "topic_deleted", budget);
    await vi.runAllTimersAsync();
    await done;
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    sendMessage.mockReset().mockResolvedValue({ message_id: 1 });
    mockFindUserById.mockResolvedValue({ id: 7n, locale: "uk" });
    mockFindChatById.mockResolvedValue({ id: -100n, title: "Team" });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends the owner's DM in their language", async () => {
    await send();
    const { text, keyboard } = buildDeadRouteNotice(alias, "Team", "topic_deleted", "uk");
    expect(sendMessage).toHaveBeenCalledExactlyOnceWith(
      "7",
      text,
      { parse_mode: "HTML", reply_markup: keyboard },
      expect.any(AbortSignal),
    );
  });

  it("falls back to English for an owner without a language", async () => {
    mockFindUserById.mockResolvedValue({ id: 7n, locale: null });
    await send();
    expect(sendMessage.mock.calls[0]?.[1]).toBe(
      buildDeadRouteNotice(alias, "Team", "topic_deleted", "en").text,
    );
  });

  it("tries once more after an explicit 429", async () => {
    sendMessage.mockRejectedValueOnce(flood(3));
    const start = Date.now();
    await send();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(Date.now() - start).toBe(3000);
    expect(mockLogger.warn).not.toHaveBeenCalled();
  });

  it.each([
    ["a second 429", () => sendMessage.mockRejectedValue(flood(1)), 2],
    ["a flood wait over the budget", () => sendMessage.mockRejectedValue(flood(60)), 1],
    ["a timeout", () => sendMessage.mockRejectedValue(new Error("aborted: timed out")), 1],
    ["a failed lookup", () => mockFindUserById.mockRejectedValue(new Error("db down")), 0],
  ])("logs %s and does not throw", async (_name, fail, sends) => {
    fail();
    await expect(send()).resolves.toBeUndefined();
    expect(sendMessage).toHaveBeenCalledTimes(sends);
    expect(mockLogger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ aliasId: alias.id }),
      "alias.dead_route.notice_failed",
    );
  });
});
