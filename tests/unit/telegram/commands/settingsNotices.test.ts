import { beforeEach, describe, expect, it, vi } from "vitest";
import type { CallbackQueryContext, Context } from "grammy";
import { createMockCtx } from "../../../helpers/mockContext.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("../../../../src/utils/logger.js", () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
}));

const mockGetEnabled = vi.fn();
const mockSetEnabled = vi.fn();
vi.mock("../../../../src/db/repos/users.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../src/db/repos/users.js")>()),
  findUserById: vi.fn().mockResolvedValue(null),
  getRejectionNoticesEnabled: (...args: unknown[]): unknown => mockGetEnabled(...args),
  setRejectionNoticesEnabled: (...args: unknown[]): unknown => mockSetEnabled(...args),
}));

const mockUpdateBodyDedup = vi.fn();
vi.mock("../../../../src/db/repos/aliases.js", () => ({
  updateAliasRenderMode: vi.fn(),
  updateAliasBodyDedup: (...args: unknown[]): unknown => mockUpdateBodyDedup(...args),
  updateAliasPrivacyMode: vi.fn(),
}));

const mockResolve = vi.fn();
vi.mock("../../../../src/telegram/aliasResolver.js", () => ({
  resolveManageableAlias: (...args: unknown[]): unknown => mockResolve(...args),
  aliasResolutionError: (): string => "not found",
}));

const { settingsHandler, rejectionNoticesMuteCallback, rejectionNoticesSetCallback } =
  await import("../../../../src/telegram/commands/settings.js");
const { CB_ACTIVATION_ALLOW, CB_ACTIVATION_RULES, CB_REJECTION_NOTICES_MUTE } =
  await import("../../../../src/telegram/callbacks.js");
const { metricsRegistry, resetMetricsForTests } =
  await import("../../../../src/observability/metrics.js");

const ALIAS_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "AbCdEfGhIjKlMnOpQrSt_-";
const USER = 555;

type Button = { text: string; callback_data: string };

function lastKeyboard(fn: ReturnType<typeof vi.fn>): Button[][] {
  const options = fn.mock.calls.at(-1)?.[1] as { reply_markup: { inline_keyboard: Button[][] } };
  return options.reply_markup.inline_keyboard;
}

async function muteCount(via: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_rejection_notice_mutes_total",
  );
  const line = text.split("\n").find((l) => l.includes(`via="${via}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

function callbackCtx(opts: {
  match: string[];
  chatType?: "private" | "supergroup";
  keyboard?: Button[][];
}) {
  const c = createMockCtx({ fromId: USER, chatType: opts.chatType ?? "private" }) as ReturnType<
    typeof createMockCtx
  > & { editMessageReplyMarkup: ReturnType<typeof vi.fn> };
  (c as unknown as { match: string[] }).match = opts.match;
  c.editMessageReplyMarkup = vi.fn().mockResolvedValue(true);
  if (opts.keyboard) {
    (c as unknown as { callbackQuery: unknown }).callbackQuery = {
      id: "q",
      data: opts.match[0],
      message: { message_id: 7, reply_markup: { inline_keyboard: opts.keyboard } },
    };
  }
  return c;
}

describe("/settings: account setting for rejected-sender notices", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMetricsForTests();
    mockGetEnabled.mockResolvedValue(true);
    mockSetEnabled.mockResolvedValue(true);
  });

  it("bare /settings in a DM shows the usage, the state and a toggle", async () => {
    const ctx = createMockCtx({ fromId: USER, chatType: "private", commandMatch: "" });
    await settingsHandler(ctx);
    expect(mockGetEnabled).toHaveBeenCalledWith(expect.anything(), BigInt(USER));
    const [text] = ctx.reply.mock.calls[0] as [string];
    expect(text).toContain("/settings notices &lt;on|off&gt;");
    expect(text).toContain("Notices about rejected senders: <b>on</b>");
    expect(lastKeyboard(ctx.reply)).toEqual([
      [{ text: "✓ Notices about rejected senders", callback_data: "rjn:off" }],
    ]);
  });

  it("shows the off state with a toggle that turns them on", async () => {
    mockGetEnabled.mockResolvedValue(false);
    const ctx = createMockCtx({ fromId: USER, chatType: "private", commandMatch: "" });
    await settingsHandler(ctx);
    expect(ctx.reply.mock.calls[0][0]).toContain("Notices about rejected senders: <b>off</b>");
    expect(lastKeyboard(ctx.reply)).toEqual([
      [{ text: "○ Notices about rejected senders", callback_data: "rjn:on" }],
    ]);
  });

  it("bare /settings in a group shows only the usage", async () => {
    const ctx = createMockCtx({ fromId: USER, chatType: "supergroup", commandMatch: "" });
    await settingsHandler(ctx);
    expect(mockGetEnabled).not.toHaveBeenCalled();
    expect(ctx.reply.mock.calls[0][0]).not.toContain("Notices about rejected senders");
    expect(ctx.reply.mock.calls[0][1]).not.toHaveProperty("reply_markup");
  });

  it.each([
    ["off", false],
    ["on", true],
  ])("/settings notices %s sets it for the sender", async (arg, enabled) => {
    const ctx = createMockCtx({ fromId: USER, commandMatch: `notices ${arg}` });
    await settingsHandler(ctx);
    expect(mockSetEnabled).toHaveBeenCalledWith(expect.anything(), BigInt(USER), enabled);
    expect(mockResolve).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(
      `✅ Notices about rejected senders set to <b>${arg}</b>.`,
      { parse_mode: "HTML" },
    );
    expect(await muteCount("settings")).toBe(enabled ? 0 : 1);
  });

  it("an alias named notices keeps its own settings", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-1", fullAddress: "notices@example.com" },
    });
    const ctx = createMockCtx({ fromId: USER, commandMatch: "notices dedup on" });
    await settingsHandler(ctx);
    expect(mockSetEnabled).not.toHaveBeenCalled();
    expect(mockUpdateBodyDedup).toHaveBeenCalledWith(expect.anything(), "uuid-1", true);
  });

  it("the toggle sets the state it names and redraws the message", async () => {
    const ctx = callbackCtx({ match: ["rjn:off", "off"] });
    await rejectionNoticesSetCallback(ctx as unknown as CallbackQueryContext<Context>);
    expect(mockSetEnabled).toHaveBeenCalledWith(expect.anything(), BigInt(USER), false);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith("Notices about rejected senders disabled");
    const [text] = ctx.editMessageText.mock.calls[0] as [string];
    expect(text).toContain("Notices about rejected senders: <b>off</b>");
    expect(lastKeyboard(ctx.editMessageText)).toEqual([
      [{ text: "○ Notices about rejected senders", callback_data: "rjn:on" }],
    ]);
    expect(await muteCount("settings")).toBe(1);
  });

  it("the toggle does nothing outside a DM", async () => {
    const ctx = callbackCtx({ match: ["rjn:off", "off"], chatType: "supergroup" });
    await rejectionNoticesSetCallback(ctx as unknown as CallbackQueryContext<Context>);
    expect(mockSetEnabled).not.toHaveBeenCalled();
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith();
  });
});

describe("Turn off these notices", () => {
  const keyboard: Button[][] = [
    [{ text: "Allow github.com", callback_data: CB_ACTIVATION_ALLOW.build(ALIAS_ID, TOKEN) }],
    [{ text: "📋 Allow Rules", callback_data: CB_ACTIVATION_RULES.build(ALIAS_ID) }],
    [{ text: "Turn off these notices", callback_data: CB_REJECTION_NOTICES_MUTE }],
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    resetMetricsForTests();
  });

  it("turns the setting off for the user who tapped and drops only its button", async () => {
    mockSetEnabled.mockResolvedValue(true);
    const ctx = callbackCtx({ match: [CB_REJECTION_NOTICES_MUTE], keyboard });
    await rejectionNoticesMuteCallback(ctx as unknown as CallbackQueryContext<Context>);
    expect(mockSetEnabled).toHaveBeenCalledWith(expect.anything(), BigInt(USER), false);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith(
      "Notices about rejected senders are off. Turn them back on in /settings.",
    );
    const [arg] = ctx.editMessageReplyMarkup.mock.calls[0] as [
      { reply_markup: { inline_keyboard: Button[][] } },
    ];
    expect(arg.reply_markup.inline_keyboard).toEqual(keyboard.slice(0, 2));
    expect(await muteCount("notice")).toBe(1);
  });

  it("is idempotent: a second tap sets off again and counts no new mute", async () => {
    mockSetEnabled.mockResolvedValue(false);
    const ctx = callbackCtx({ match: [CB_REJECTION_NOTICES_MUTE], keyboard });
    await rejectionNoticesMuteCallback(ctx as unknown as CallbackQueryContext<Context>);
    expect(mockSetEnabled).toHaveBeenCalledWith(expect.anything(), BigInt(USER), false);
    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith(
      "Notices about rejected senders are off. Turn them back on in /settings.",
    );
    expect(await muteCount("notice")).toBe(0);
  });

  it("leaves the keyboard alone when the message is not available", async () => {
    mockSetEnabled.mockResolvedValue(true);
    const ctx = callbackCtx({ match: [CB_REJECTION_NOTICES_MUTE] });
    await rejectionNoticesMuteCallback(ctx as unknown as CallbackQueryContext<Context>);
    expect(mockSetEnabled).toHaveBeenCalledTimes(1);
    expect(ctx.editMessageReplyMarkup).not.toHaveBeenCalled();
  });
});
