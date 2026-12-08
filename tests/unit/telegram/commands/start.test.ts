import { beforeEach, describe, it, expect, vi } from "vitest";
import type { InlineKeyboard } from "grammy";
import { helpHandler } from "../../../../src/telegram/commands/help.js";
import { createMockCtx } from "../../../helpers/mockContext.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

const mockLoadConfig = vi.fn(() => ({ appMode: "self-hosted" }));
vi.mock("../../../../src/config.js", () => ({
  loadConfig: (): unknown => mockLoadConfig(),
}));

const mockUpsertChat = vi.fn().mockResolvedValue(undefined);
vi.mock("../../../../src/db/repos/chats.js", () => ({
  upsertChat: (...args: unknown[]): unknown => mockUpsertChat(...args),
  findActiveChatsForUser: vi.fn().mockResolvedValue([]),
}));

const mockUpsertUser = vi.fn();
const mockFindUserById = vi.fn().mockResolvedValue(null);
vi.mock("../../../../src/db/repos/users.js", () => ({
  upsertUser: (...args: unknown[]): unknown => mockUpsertUser(...args),
  findUserById: (...args: unknown[]): unknown => mockFindUserById(...args),
}));

/** As in production: /start registers the user's DM before the check. */
const DM_ONLY = [{ id: 123456789n, type: "private" }];
const mockGetAccessibleChats = vi.fn().mockResolvedValue(DM_ONLY);
vi.mock("../../../../src/telegram/authorization.js", () => ({
  getAccessibleChats: (...args: unknown[]): unknown => mockGetAccessibleChats(...args),
}));

const mockEnsurePersonalOrganizationForUserWithOnboardingLimit = vi.fn();
class MockHostedOnboardingRateLimitError extends Error {}
vi.mock("../../../../src/abuse/hostedOnboarding.js", () => ({
  HOSTED_ONBOARDING_RATE_LIMIT_MESSAGE:
    "⚠️ Too many account setup attempts. Please try again later.",
  HostedOnboardingRateLimitError: MockHostedOnboardingRateLimitError,
  ensureUserWithOnboardingLimit: (...args: unknown[]): unknown =>
    mockEnsurePersonalOrganizationForUserWithOnboardingLimit(...args),
}));

const mockCountActiveAliasesByUser = vi.fn().mockResolvedValue(0);
vi.mock("../../../../src/db/repos/aliases.js", () => ({
  countActiveAliasesByUser: (...args: unknown[]): unknown => mockCountActiveAliasesByUser(...args),
}));

const mockSendChatSelectionMenu = vi.fn().mockResolvedValue(undefined);
vi.mock("../../../../src/telegram/menu/chatMenu.js", () => ({
  sendChatSelectionMenu: (...args: unknown[]): unknown => mockSendChatSelectionMenu(...args),
}));

const { startHandler } = await import("../../../../src/telegram/commands/start.js");
const { metricsRegistry } = await import("../../../../src/observability/metrics.js");

async function shownCount(): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString("email_to_telegram_first_run_total");
  const line = text
    .split("\n")
    .find((l) => l.includes('step="shown"'));
  return Number(line?.split(" ").pop() ?? 0);
}

describe("/start command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockLoadConfig.mockReturnValue({ appMode: "self-hosted" });
    mockUpsertUser.mockResolvedValue({
      id: 123456789n,
      username: "testuser",
      isAllowed: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    mockEnsurePersonalOrganizationForUserWithOnboardingLimit.mockResolvedValue({
      id: "org-1",
      name: "Org",
      planCode: "free",
      subscriptionStatus: "free",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it("first run in a DM: one message with the privacy line and one Create button", async () => {
    const shownBefore = await shownCount();
    const ctx = createMockCtx({ chatType: "private" });
    await startHandler(ctx);
    expect(await shownCount()).toBe(shownBefore + 1);
    expect(mockUpsertChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 123456789n, type: "private" }),
    );
    expect(mockCountActiveAliasesByUser).toHaveBeenCalledWith(expect.anything(), 123456789n);
    expect(mockSendChatSelectionMenu).not.toHaveBeenCalled();
    const calls = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    const [text, options] = calls[0] as [string, { reply_markup: InlineKeyboard }];
    expect(text).toMatch(/^Welcome!/);
    expect(text).toContain("/privacy");
    expect(options.reply_markup.inline_keyboard).toEqual([
      [{ text: "📧 Create my first address", callback_data: "fa" }],
    ]);
  });

  it("first run uses the language picked with /language", async () => {
    mockFindUserById.mockResolvedValueOnce({ id: 123456789n, locale: "fr" });
    const ctx = createMockCtx({ chatType: "private", languageCode: "en" });
    await startHandler(ctx);
    const [text] = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0] as [string];
    expect(text).toMatch(/^Bienvenue/);
  });

  it("no alias but a group to manage: chat menu, not the first-run welcome", async () => {
    mockGetAccessibleChats.mockResolvedValueOnce([
      { id: 123456789n, type: "private" },
      { id: -100123n, type: "supergroup" },
    ]);
    const ctx = createMockCtx({ chatType: "private" });
    await startHandler(ctx);
    expect(mockSendChatSelectionMenu).toHaveBeenCalled();
    expect(String((ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0])).not.toMatch(
      /^Welcome!/,
    );
  });

  it("returning user with an alias: chat menu, then the privacy line", async () => {
    mockCountActiveAliasesByUser.mockResolvedValueOnce(2);
    const shownBefore = await shownCount();
    const ctx = createMockCtx({ chatType: "private" });
    await startHandler(ctx);
    expect(await shownCount()).toBe(shownBefore);
    expect(mockSendChatSelectionMenu).toHaveBeenCalledWith(ctx, expect.anything(), {
      welcome: true,
    });
    const calls = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls;
    expect(calls).toHaveLength(1);
    expect(String(calls[0]?.[0])).toContain("/privacy");
  });

  it("in hosted mode: onboards user and registers DM chat", async () => {
    mockLoadConfig.mockReturnValue({ appMode: "hosted" });
    const ctx = createMockCtx({ chatType: "private", fromId: 123456789, languageCode: "uk" });

    await startHandler(ctx);

    expect(mockEnsurePersonalOrganizationForUserWithOnboardingLimit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 123456789n, locale: "uk" }),
    );
    expect(mockUpsertUser).not.toHaveBeenCalled();
    expect(mockUpsertChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 123456789n, type: "private" }),
    );
  });

  it("in hosted mode: stops when onboarding is rate limited", async () => {
    mockLoadConfig.mockReturnValue({ appMode: "hosted" });
    mockEnsurePersonalOrganizationForUserWithOnboardingLimit.mockRejectedValue(
      new MockHostedOnboardingRateLimitError(),
    );
    const ctx = createMockCtx({ chatType: "private", fromId: 123456789 });

    await startHandler(ctx);

    expect(mockUpsertChat).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("Too many account"));
  });

  it("in group chat: redirects to DM with button", async () => {
    const ctx = createMockCtx({ chatType: "supergroup" });
    await startHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("private chat"),
      expect.objectContaining({ reply_markup: expect.anything() as unknown }),
    );
  });
});

describe("/help command", () => {
  it("replies with /start as primary entry point", async () => {
    const ctx = createMockCtx();
    await helpHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("/start"),
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("mentions allow rules", async () => {
    const ctx = createMockCtx();
    await helpHandler(ctx);
    const text = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as unknown;
    expect(String(text)).toContain("/allow");
  });

  it("explains how to test the html render mode", async () => {
    const ctx = createMockCtx();
    await helpHandler(ctx);
    const text = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as unknown;
    expect(String(text)).toContain("use Gmail or mail-client formatting buttons");
    expect(String(text)).toContain("browser view link");
  });

  it("includes the operational-use disclaimer", async () => {
    const ctx = createMockCtx();
    await helpHandler(ctx);
    const text = (ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as unknown;
    expect(String(text)).toContain("not for secrets or regulated/confidential data");
    expect(String(text)).toContain("Do not rely on Telegram forwarding as your only life-safety");
  });
});
