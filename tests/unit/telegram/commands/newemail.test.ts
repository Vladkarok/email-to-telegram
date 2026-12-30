/**
 * The /newemail command around alias creation: authorization, the naming
 * dialog, the input handed to createAliasForChat, and the reply for each
 * creation outcome. The creation rules themselves run on Postgres in
 * tests/db/aliasOperations.pg.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { createMockCtx } from "../../../helpers/mockContext.js";
import { getMessages } from "../../../../src/i18n/index.js";
import type { AliasCreationResult } from "../../../../src/aliases/creation.js";
import type { EmailAddress } from "../../../../src/db/schema.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

const mockFindChatById = vi.fn().mockResolvedValue({ title: "Test Chat", type: "supergroup" });
vi.mock("../../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));

const mockSetPending = vi.fn();
const mockClearPending = vi.fn();
vi.mock("../../../../src/telegram/session.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/telegram/session.js")>()),
  getPending: vi.fn().mockReturnValue(undefined),
  clearPending: (...args: unknown[]): unknown => mockClearPending(...args),
  setPending: (...args: unknown[]): unknown => mockSetPending(...args),
}));

const CONFIG = { appMode: "self-hosted", mailDomain: "tgmail.example.com" };
vi.mock("../../../../src/config.js", () => ({ getConfig: (): unknown => CONFIG }));

const mockCanManageChat = vi.fn().mockResolvedValue(true);
vi.mock("../../../../src/telegram/authorization.js", () => ({
  canManageChat: (...args: unknown[]): unknown => mockCanManageChat(...args),
}));

const mockHasActiveHostedUser = vi.fn().mockResolvedValue(true);
vi.mock("../../../../src/billing/limits.js", () => ({
  hasActiveHostedUser: (...args: unknown[]): unknown => mockHasActiveHostedUser(...args),
}));

const mockCreateAliasForChat = vi.fn();
vi.mock("../../../../src/aliases/creation.js", () => ({
  createAliasForChat: (...args: unknown[]): unknown => mockCreateAliasForChat(...args),
}));

const { newemailHandler, createEmailAlias, replyForAliasCreation, buildQuickAllowKeyboard } =
  await import("../../../../src/telegram/commands/newemail.js");
const { metricsRegistry, resetMetricsForTests } =
  await import("../../../../src/observability/metrics.js");

const en = getMessages("en");
const ALIAS_ID = "550e8400-e29b-41d4-a716-446655440000";
const CREATED: AliasCreationResult = {
  kind: "created",
  alias: {
    id: ALIAS_ID,
    fullAddress: "alerts@tgmail.example.com",
    routingVersion: 0,
    createdBy: 123456789n,
    chatId: -1001234567890n,
    messageThreadId: null,
  } as EmailAddress,
};

type ReplyCall = [
  string,
  { reply_markup?: { inline_keyboard: Array<Array<Record<string, string>>> } }?,
];

function replies(ctx: ReturnType<typeof createMockCtx>): ReplyCall[] {
  return ctx.reply.mock.calls as ReplyCall[];
}

beforeEach(() => {
  vi.clearAllMocks();
  mockHasActiveHostedUser.mockResolvedValue(true);
  mockCanManageChat.mockResolvedValue(true);
  mockFindChatById.mockResolvedValue({ title: "Test Chat", type: "supergroup" });
  mockCreateAliasForChat.mockResolvedValue(CREATED);
});

describe("/newemail command", () => {
  it("starts the naming dialog when no name is provided", async () => {
    const ctx = createMockCtx({ commandMatch: "" });

    await newemailHandler(ctx);

    expect(mockCreateAliasForChat).not.toHaveBeenCalled();
    // Set once the prompt is on screen, with its chat and message.
    expect(mockSetPending).toHaveBeenCalledOnce();
    expect(mockSetPending).toHaveBeenCalledWith(123456789, {
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Test Chat",
      messageThreadId: null,
      promptChatId: -1001234567890,
      promptMessageId: 99,
    });
    // In a group the answer must be a reply, or a bot in privacy mode never sees it.
    expect(ctx.reply).toHaveBeenCalledWith(
      `${en.newemail.prompt("Test Chat")}\n\n${en.common.groupReplyHint}`,
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("asks for a plain answer in a DM", async () => {
    const ctx = createMockCtx({ commandMatch: "", chatType: "private" });

    await newemailHandler(ctx);

    const [text] = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(text).not.toContain(en.common.groupReplyHint);
  });

  it("shows the hosted account error before the chat check", async () => {
    mockHasActiveHostedUser.mockResolvedValueOnce(false);
    const ctx = createMockCtx({ commandMatch: "alerts" });

    await newemailHandler(ctx);

    expect(mockCanManageChat).not.toHaveBeenCalled();
    expect(mockCreateAliasForChat).not.toHaveBeenCalled();
    expect(replies(ctx)[0]?.[0]).toBe(en.common.hostedAccountInactive);
  });

  it("denies a user who cannot manage the chat, checking freshly", async () => {
    mockCanManageChat.mockResolvedValueOnce(false);
    const ctx = createMockCtx({ commandMatch: "alerts" });

    await newemailHandler(ctx);

    expect(mockCanManageChat).toHaveBeenCalledWith(expect.anything(), 123456789, -1001234567890n, {
      fresh: true,
    });
    expect(mockCreateAliasForChat).not.toHaveBeenCalled();
    expect(replies(ctx)[0]?.[0]).toBe(en.common.accessDenied);
  });

  it("creates in the current chat and topic as the acting user", async () => {
    const ctx = createMockCtx({ commandMatch: "alerts", chatId: -1009999999, messageThreadId: 42 });

    await newemailHandler(ctx);

    expect(mockCreateAliasForChat).toHaveBeenCalledWith(
      expect.anything(),
      { createdBy: 123456789n, chatId: -1009999999n, threadId: 42n, requestedName: "alerts" },
      CONFIG,
    );
    const [[text, opts]] = replies(ctx);
    expect(text).toBe(
      en.newemail.created("alerts@tgmail.example.com", en.newemail.deliveringTo("Test Chat"), 15),
    );
    expect(opts?.reply_markup?.inline_keyboard.flat().map((b) => b.callback_data)).toContain(
      `am:${ALIAS_ID}`,
    );
  });

  it("replies to a refused creation in the user's language", async () => {
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "name_taken" });
    const ctx = createMockCtx({ commandMatch: "alerts", languageCode: "uk" });

    await newemailHandler(ctx);

    expect(replies(ctx)).toEqual([[getMessages("uk").newemail.nameTaken]]);
  });

  it("opens the name prompt after a turned-down name, so the next message is another try", async () => {
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "invalid_name" });
    const ctx = createMockCtx({ chatType: "private", commandMatch: "my alerts" });

    await newemailHandler(ctx);

    expect(mockSetPending).toHaveBeenCalledWith(123456789, {
      action: "newemail",
      chatId: 123456789n,
      chatTitle: "Test Chat",
      messageThreadId: null,
      promptChatId: 123456789,
      rejections: 1,
      retryUntil: expect.any(Number) as unknown,
    });
    expect(replies(ctx)).toEqual([[`${en.newemail.invalidName}\n\n${en.newemail.retryHint}`]]);
  });

  it("opens no prompt after a turned-down name in a group", async () => {
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "invalid_name" });
    const ctx = createMockCtx({ commandMatch: "my alerts" });

    await newemailHandler(ctx);

    expect(mockSetPending).not.toHaveBeenCalled();
    expect(replies(ctx)).toEqual([[en.newemail.invalidName]]);
  });

  it("takes a forum topic, but not a reply thread, as the alias topic", async () => {
    await newemailHandler(
      createMockCtx({ commandMatch: "alerts", messageThreadId: 7, isTopicMessage: false }),
    );

    expect(mockCreateAliasForChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ threadId: null }),
      CONFIG,
    );
  });

  it("opens no prompt after a refusal the user cannot fix with another name", async () => {
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "rate_limited" });

    await newemailHandler(createMockCtx({ commandMatch: "alerts" }));

    expect(mockSetPending).not.toHaveBeenCalled();
  });

  it("asks for an automatic name when the name is empty", async () => {
    const ctx = createMockCtx();

    await createEmailAlias(ctx, "", 123n, null, "Test Chat");

    expect(mockCreateAliasForChat).toHaveBeenCalledWith(
      expect.anything(),
      { createdBy: 123456789n, chatId: 123n, threadId: null, requestedName: null },
      CONFIG,
    );
  });

  it("counts each attempt by result and by first try or retry, and returns the result", async () => {
    resetMetricsForTests();
    const ctx = createMockCtx();
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "name_taken" });
    await expect(createEmailAlias(ctx, "alerts", 123n, null, "Test Chat")).resolves.toEqual({
      kind: "name_taken",
    });
    await createEmailAlias(ctx, "alerts-2", 123n, null, "Test Chat", { attempt: "retry" });
    mockCreateAliasForChat.mockResolvedValueOnce({ kind: "rate_limited" });
    await createEmailAlias(ctx, "alerts-3", 123n, null, "Test Chat", { attempt: "retry" });

    expect(await attempts("rejected", "first")).toBe(1);
    expect(await attempts("created", "retry")).toBe(1);
    expect(await attempts("failed", "retry")).toBe(1);
    expect(await attempts("created", "first")).toBe(0);
  });
});

async function attempts(result: string, attempt: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_alias_name_attempts_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`result="${result}"`) && l.includes(`attempt="${attempt}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

describe("creation result replies", () => {
  async function replyFor(result: AliasCreationResult): Promise<ReplyCall[]> {
    const ctx = createMockCtx();
    await replyForAliasCreation(ctx, result, "Test Chat", "en");
    return replies(ctx);
  }

  it.each([
    ["name_too_long", en.newemail.nameTooLong],
    ["invalid_name", en.newemail.invalidName],
    ["name_cooldown", en.newemail.nameCooldown],
    ["chat_migrated", en.newemail.chatUnavailable],
    ["domain_unavailable", en.newemail.sharedDomainUnavailable],
    ["name_taken", en.newemail.nameTaken],
    ["no_unique_name", en.newemail.uniqueNameFailed],
  ] as const)("%s replies with its message", async (kind, text) => {
    expect(await replyFor({ kind })).toEqual([[text]]);
  });

  it("impersonation replies with the guard's message", async () => {
    expect(await replyFor({ kind: "impersonation" })).toEqual([
      [
        "⛔ This alias name impersonates a reserved mailbox or a well-known brand. Please pick something else.",
      ],
    ]);
  });

  it("the weekly limit names the day the next alias can be created and links the rules", async () => {
    const nextAt = new Date("2026-12-28T00:00:00.000Z");
    const [[text, opts]] = await replyFor({ kind: "weekly_limit", limit: 5, nextAt });
    expect(text).toContain("You can create the next one on December 28.");
    expect(text).toContain('/hosted/acceptable-use/">Acceptable use rules</a>');
    expect(opts).toMatchObject({ parse_mode: "HTML" });
  });

  it("rate_limited replies with the throttle message", async () => {
    expect(await replyFor({ kind: "rate_limited" })).toEqual([
      ["⚠️ Too many alias creation attempts. Please try again later."],
    ]);
  });

  it("the alias limit names the operator, with no upgrade, without a billing provider", async () => {
    Object.assign(CONFIG, { appMode: "hosted", billingProvider: "none" });
    try {
      const [[text, opts]] = await replyFor({
        kind: "limit",
        limit: { ok: false, code: "alias_limit", limit: 3, used: 3 },
      });

      expect(text).toBe(
        en.newemail.aliasLimitReached(3, 3, en.quotaNotice.higherLimitsContact("support")),
      );
      expect(opts?.reply_markup).toBeUndefined();
    } finally {
      Object.assign(CONFIG, { appMode: "self-hosted", billingProvider: undefined });
    }
  });

  it("the alias limit names the operator, with no upgrade, in donation mode", async () => {
    Object.assign(CONFIG, {
      appMode: "hosted",
      billingProvider: "donation",
      supportContact: "@operator",
    });
    try {
      const [[text, opts]] = await replyFor({
        kind: "limit",
        limit: { ok: false, code: "alias_limit", limit: 3, used: 3 },
      });

      expect(text).toBe(
        en.newemail.aliasLimitReached(3, 3, en.quotaNotice.higherLimitsContact("@operator")),
      );
      expect(text).not.toMatch(/upgrade/i);
      expect(opts?.reply_markup).toBeUndefined();
    } finally {
      Object.assign(CONFIG, {
        appMode: "self-hosted",
        billingProvider: undefined,
        supportContact: undefined,
      });
    }
  });

  it("a missing hosted user is the hosted account error", async () => {
    expect(
      await replyFor({ kind: "limit", limit: { ok: false, code: "subscription_inactive" } }),
    ).toEqual([[en.common.hostedAccountInactive]]);
  });

  it("any other limit code is the generic unavailable reply", async () => {
    expect(
      await replyFor({ kind: "limit", limit: { ok: false, code: "monthly_email_limit" } }),
    ).toEqual([[en.common.aliasCreationUnavailable]]);
  });

  it("created shows the address, the chat and that it waits for a first mail", async () => {
    const [[text, opts]] = await replyFor(CREATED);

    expect(text).toBe(
      en.newemail.created("alerts@tgmail.example.com", en.newemail.deliveringTo("Test Chat"), 15),
    );
    expect(text).toContain("For the next 15 minutes it accepts one mail");
    const keyboard = opts?.reply_markup?.inline_keyboard ?? [];
    expect(keyboard.map((row) => row.map((b) => b.text))).toEqual([
      [en.aliasDemo.copy, en.aliasDemo.show],
      [en.firstMail.waitAgainButton(15)],
      [en.firstMail.nameSenderButton],
      [en.newemail.manageAliasButton],
    ]);
    expect(keyboard[0][0]).toEqual({
      text: en.aliasDemo.copy,
      copy_text: { text: "alerts@tgmail.example.com" },
    });
    // Copy runs on the client. Callbacks carry the alias UUID, never the local part.
    expect(keyboard.flat().map((b) => b.callback_data)).toEqual([
      undefined,
      `demo:${ALIAS_ID}:0`,
      `sf:${ALIAS_ID}`,
      `sb:${ALIAS_ID}`,
      `am:${ALIAS_ID}`,
    ]);
    // No quick pick that would let every Gmail user in.
    expect(JSON.stringify(keyboard)).not.toContain("gmail.com");
  });

  it.each([256, 257])("keeps the creation reply usable at %i characters", async (length) => {
    if (CREATED.kind !== "created") throw new Error("expected an alias");
    const fullAddress = "a@" + "b".repeat(length - 2);
    const [[text, opts]] = await replyFor({
      kind: "created",
      alias: { ...CREATED.alias, fullAddress },
    });
    expect(text).toContain(fullAddress);
    const row = opts?.reply_markup?.inline_keyboard[0] ?? [];
    expect(row.some((button) => "copy_text" in button)).toBe(length === 256);
    expect(row.some((button) => button.callback_data === `demo:${ALIAS_ID}:0`)).toBe(true);
  });

  it("the add-rule quick picks have no gmail.com", () => {
    const keyboard = buildQuickAllowKeyboard(ALIAS_ID, "en").inline_keyboard;

    expect(keyboard.flat().map((b) => ("callback_data" in b ? b.callback_data : ""))).toEqual([
      `qr:${ALIAS_ID}:google.com`,
      `qr:${ALIAS_ID}:github.com`,
      `aa:${ALIAS_ID}`,
    ]);
  });

  it("created without a chat title has no delivery note", async () => {
    const ctx = createMockCtx();
    await replyForAliasCreation(ctx, CREATED, undefined, "en");

    expect(replies(ctx)[0]?.[0]).toBe(en.newemail.created("alerts@tgmail.example.com", "", 15));
  });
});
