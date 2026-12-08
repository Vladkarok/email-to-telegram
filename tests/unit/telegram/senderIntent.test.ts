import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockCtx } from "../../helpers/mockContext.js";
import { getMessages } from "../../../src/i18n/index.js";

const mockAddAllowRuleForOwner = vi.fn();
vi.mock("../../../src/aliases/allowRules.js", () => ({
  addAllowRuleForOwner: (...args: unknown[]): unknown => mockAddAllowRuleForOwner(...args),
}));
const mockReplyForLimit = vi.fn();
vi.mock("../../../src/telegram/commands/allow.js", () => ({
  replyForAllowRuleLimitFailure: (...args: unknown[]): unknown => mockReplyForLimit(...args),
}));

const mockBounceAwaitsResend = vi.fn().mockResolvedValue(false);
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  bounceAwaitsResend: (...args: unknown[]): unknown => mockBounceAwaitsResend(...args),
}));
const mockRemoveAllowRule = vi.fn();
vi.mock("../../../src/db/repos/allowRules.js", () => ({
  removeAllowRule: (...args: unknown[]): unknown => mockRemoveAllowRule(...args),
}));
const mockFindChatById = vi.fn();
vi.mock("../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));

const { parseSenderIntentAnswer, saveSenderIntent } =
  await import("../../../src/telegram/senderIntent.js");
const { metricsRegistry } = await import("../../../src/observability/metrics.js");

const en = getMessages("en");
const ALIAS = {
  id: "550e8400-e29b-41d4-a716-446655440000",
  localPart: "alerts",
  fullAddress: "alerts@mail.example",
  createdBy: 7n,
  // createMockCtx's DM with its default user: the answer comes from the delivery chat.
  chatId: 123456789n,
};
const db = {} as never;

async function savedCount(choice: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_sender_intent_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`choice="${choice}"`) && l.includes(`step="saved"`));
  return Number(line?.split(" ").pop() ?? 0);
}

function lastReply(ctx: ReturnType<typeof createMockCtx>) {
  const calls = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls;
  const [text, opts] = calls[calls.length - 1] as [
    string,
    { reply_markup?: { inline_keyboard: Array<Array<{ callback_data: string }>> } },
  ];
  return { text, callbacks: opts.reply_markup?.inline_keyboard.flat().map((b) => b.callback_data) };
}

describe("parseSenderIntentAnswer", () => {
  it("own and gmail take one exact address, never a domain", () => {
    for (const intent of ["own", "gmail"] as const) {
      expect(parseSenderIntentAnswer(intent, "Me@Gmail.com")).toEqual({
        normalized: "me@gmail.com",
        matchType: "exact_email",
      });
      expect(parseSenderIntentAnswer(intent, "gmail.com")).toBeNull();
    }
  });

  it("app takes a domain or an address", () => {
    expect(parseSenderIntentAnswer("app", "github.com")?.matchType).toBe("domain");
    expect(parseSenderIntentAnswer("app", "noreply@github.com")?.matchType).toBe("exact_email");
    expect(parseSenderIntentAnswer("app", "not a domain")).toBeNull();
  });
});

describe("saveSenderIntent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddAllowRuleForOwner.mockResolvedValue({ kind: "added" });
    mockBounceAwaitsResend.mockResolvedValue(false);
    mockFindChatById.mockResolvedValue({ id: ALIAS.chatId, title: "Test (DM)" });
  });

  it("own: allows that one address and asks for a test from it", async () => {
    const before = await savedCount("own");
    const ctx = createMockCtx({ chatType: "private" });
    const answer = { normalized: "me@proton.me", matchType: "exact_email" } as const;

    await expect(saveSenderIntent(ctx, db, ALIAS, "own", answer)).resolves.toBe(true);

    expect(mockAddAllowRuleForOwner.mock.calls).toEqual([[db, ALIAS, answer]]);
    const reply = lastReply(ctx);
    expect(reply.text).toBe(
      en.senderIntent.ownSaved("alerts@mail.example", "me@proton.me", "this chat"),
    );
    expect(reply.callbacks).toEqual([`aa:${ALIAS.id}`, `am:${ALIAS.id}`]);
    // The answer came from the delivery chat: no lookup, "this chat".
    expect(mockFindChatById).not.toHaveBeenCalled();
    expect(await savedCount("own")).toBe(before + 1);
  });

  it("gmail: allows the address and google.com, never all of gmail.com", async () => {
    const ctx = createMockCtx({ chatType: "private" });
    const answer = { normalized: "me@gmail.com", matchType: "exact_email" } as const;

    await saveSenderIntent(ctx, db, ALIAS, "gmail", answer);

    expect(mockAddAllowRuleForOwner.mock.calls.map((c): unknown => c[2])).toEqual([
      answer,
      { normalized: "google.com", matchType: "domain" },
    ]);
    expect(lastReply(ctx).text).toBe(
      en.senderIntent.gmailSaved("alerts@mail.example", "me@gmail.com", "this chat"),
    );
  });

  it("a rule that already exists counts as saved", async () => {
    mockAddAllowRuleForOwner.mockResolvedValue({ kind: "duplicate" });
    const ctx = createMockCtx({ chatType: "private" });

    await expect(
      saveSenderIntent(ctx, db, ALIAS, "app", { normalized: "github.com", matchType: "domain" }),
    ).resolves.toBe(true);

    expect(lastReply(ctx).text).toBe(
      en.senderIntent.appSaved("alerts@mail.example", "github.com", "this chat"),
    );
  });

  it("the plan's rule limit on google.com takes back the Gmail address too", async () => {
    const limit = { ok: false, code: "allow_rule_limit", limit: 10, used: 10 };
    mockAddAllowRuleForOwner
      .mockResolvedValueOnce({ kind: "added" })
      .mockResolvedValueOnce({ kind: "limit", limit });
    const before = await savedCount("gmail");
    const ctx = createMockCtx({ chatType: "private" });

    await expect(
      saveSenderIntent(ctx, db, ALIAS, "gmail", {
        normalized: "me@gmail.com",
        matchType: "exact_email",
      }),
    ).resolves.toBe(false);

    expect(mockRemoveAllowRule).toHaveBeenCalledWith(db, {
      emailAddressId: ALIAS.id,
      matchValue: "me@gmail.com",
    });
    expect(mockReplyForLimit).toHaveBeenCalledWith(ctx, "alerts@mail.example", limit);
    expect(ctx.reply).not.toHaveBeenCalled();
    expect(await savedCount("gmail")).toBe(before);
  });

  it("a rule the user already had is not taken back on the limit", async () => {
    const limit = { ok: false, code: "allow_rule_limit", limit: 10, used: 10 };
    mockAddAllowRuleForOwner
      .mockResolvedValueOnce({ kind: "duplicate" })
      .mockResolvedValueOnce({ kind: "limit", limit });
    const ctx = createMockCtx({ chatType: "private" });

    await saveSenderIntent(ctx, db, ALIAS, "gmail", {
      normalized: "me@gmail.com",
      matchType: "exact_email",
    });

    expect(mockRemoveAllowRule).not.toHaveBeenCalled();
  });

  it("names the delivery chat when the answer came from another chat", async () => {
    mockFindChatById.mockResolvedValueOnce({ id: -100n, title: "Ops <team>" });
    const ctx = createMockCtx({ chatType: "private" });

    await saveSenderIntent(ctx, db, { ...ALIAS, chatId: -100n }, "own", {
      normalized: "me@proton.me",
      matchType: "exact_email",
    });

    expect(lastReply(ctx).text).toBe(
      en.senderIntent.ownSaved("alerts@mail.example", "me@proton.me", "<b>Ops &lt;team&gt;</b>"),
    );
  });

  it("adds the resend hint after a recent bounce, only when a rule was added", async () => {
    mockBounceAwaitsResend.mockResolvedValue(true);
    const app = { normalized: "github.com", matchType: "domain" } as const;
    const ctx = createMockCtx({ chatType: "private" });

    await saveSenderIntent(ctx, db, ALIAS, "app", app);

    expect(lastReply(ctx).text).toBe(
      `${en.senderIntent.appSaved("alerts@mail.example", "github.com", "this chat")}\n\n${en.allowCommand.resendHint}`,
    );

    mockAddAllowRuleForOwner.mockResolvedValue({ kind: "duplicate" });
    const again = createMockCtx({ chatType: "private" });
    await saveSenderIntent(again, db, ALIAS, "app", app);

    expect(lastReply(again).text).toBe(
      en.senderIntent.appSaved("alerts@mail.example", "github.com", "this chat"),
    );
  });

  it("escapes the address and the sender", async () => {
    const ctx = createMockCtx({ chatType: "private" });

    await saveSenderIntent(ctx, db, { ...ALIAS, fullAddress: "a<b@x.example" }, "app", {
      normalized: "x<y.example",
      matchType: "domain",
    });

    expect(lastReply(ctx).text).toBe(
      en.senderIntent.appSaved("a&lt;b@x.example", "x&lt;y.example", "this chat"),
    );
  });
});
