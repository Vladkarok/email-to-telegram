import { describe, it, expect, vi, beforeEach } from "vitest";
import { Api, Context } from "grammy";
import type { Update } from "grammy/types";
import { FAKE_BOT_INFO } from "../../../helpers/fakeBotApi.js";
import { createMockCtx } from "../../../helpers/mockContext.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

const mockGetConfig = vi.fn(() => ({ appMode: "self-hosted" }));
vi.mock("../../../../src/config.js", () => ({
  getConfig: (): unknown => mockGetConfig(),
}));

const mockUpsertChat = vi.fn();
vi.mock("../../../../src/db/repos/chats.js", () => ({
  upsertChat: (...args: unknown[]): unknown => mockUpsertChat(...args),
}));

const mockFindUserById = vi.fn().mockResolvedValue(null);
const mockUpsertUser = vi.fn();
vi.mock("../../../../src/db/repos/users.js", () => ({
  upsertUser: (...args: unknown[]): unknown => mockUpsertUser(...args),
  findUserById: (...args: unknown[]): unknown => mockFindUserById(...args),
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

// Import after mocking
const { authMiddleware } = await import("../../../../src/telegram/middleware/auth.js");
const { clearPending, destroySessionStore, setPending } =
  await import("../../../../src/telegram/session.js");

const ALLOWED_USER = {
  id: 123456789n,
  username: "testuser",
  isAllowed: true,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const BLOCKED_USER = { ...ALLOWED_USER, isAllowed: false };

const GROUP = { id: -1001234567890, type: "supergroup" as const, title: "Team" };
const STRANGER = { id: 999, is_bot: false, first_name: "Stranger", username: "stranger" };

function groupMessage(text: string, fromId = STRANGER.id): NonNullable<Update["message"]> {
  const command = /^\/\w+(@\w+)?/.exec(text)?.[0];
  return {
    message_id: 5,
    date: Math.floor(Date.now() / 1000),
    chat: GROUP,
    from: { ...STRANGER, id: fromId },
    text,
    ...(command
      ? { entities: [{ type: "bot_command" as const, offset: 0, length: command.length }] }
      : {}),
  };
}

/** A real grammY context, so commands are matched as the bot matches them. */
function groupUpdate(update: Omit<Update, "update_id">): {
  ctx: Context;
  reply: ReturnType<typeof vi.fn>;
} {
  const ctx = new Context({ update_id: 1, ...update }, new Api("test"), FAKE_BOT_INFO);
  const reply = vi.fn().mockResolvedValue({ message_id: 99 });
  ctx.reply = reply as never;
  return { ctx, reply };
}

describe("authMiddleware", () => {
  const next = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    mockGetConfig.mockReturnValue({ appMode: "self-hosted" });
    mockUpsertChat.mockResolvedValue(undefined);
    mockEnsurePersonalOrganizationForUserWithOnboardingLimit.mockResolvedValue({
      id: "org-1",
      name: "Org",
      planCode: "free",
      subscriptionStatus: "free",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
  });

  it.each([
    ["hosted", null, false],
    ["hosted", BLOCKED_USER, true],
    ["self-hosted", BLOCKED_USER, false],
    ["self-hosted", ALLOWED_USER, true],
  ] as const)(
    "checks existing accounts for demo taps without provisioning (%s, case %#)",
    async (mode, user, allowed) => {
      mockGetConfig.mockReturnValue({ appMode: mode });
      mockFindUserById.mockResolvedValueOnce(user);
      const ctx = createMockCtx();
      Object.assign(ctx, {
        callbackQuery: { data: "demo:550e8400-e29b-41d4-a716-446655440000:0" },
      });
      await authMiddleware(ctx, next);
      expect(next).toHaveBeenCalledTimes(allowed ? 1 : 0);
      expect(ctx.answerCallbackQuery).toHaveBeenCalledTimes(allowed ? 0 : 1);
      expect(mockEnsurePersonalOrganizationForUserWithOnboardingLimit).not.toHaveBeenCalled();
      expect(mockUpsertUser).not.toHaveBeenCalled();
      expect(mockUpsertChat).not.toHaveBeenCalled();
    },
  );

  it("calls next() when user is allowed", async () => {
    mockUpsertUser.mockResolvedValue(ALLOWED_USER);
    const ctx = createMockCtx({ fromId: 123456789 });

    await authMiddleware(ctx, next);

    expect(next).toHaveBeenCalledOnce();
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it("replies with access denied and does not call next() when user is not allowed", async () => {
    mockUpsertUser.mockResolvedValue(BLOCKED_USER);
    const ctx = createMockCtx({ fromId: 999 });

    await authMiddleware(ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledOnce();
    expect((ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatch(
      /access denied|not authorized|not allowed/i,
    );
  });

  it("auto-onboards hosted users and does not require isAllowed", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted" });
    mockUpsertUser.mockResolvedValue(BLOCKED_USER);
    const ctx = createMockCtx({ chatType: "private", fromId: 999 });

    await authMiddleware(ctx, next);

    expect(mockEnsurePersonalOrganizationForUserWithOnboardingLimit).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 999n, username: "testuser" }),
    );
    expect(next).toHaveBeenCalledOnce();
    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it("in hosted mode: registers private DM after upserting the user", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted" });
    mockUpsertUser.mockResolvedValue(BLOCKED_USER);
    const ctx = createMockCtx({ chatType: "private", fromId: 999 });

    await authMiddleware(ctx, next);

    expect(mockUpsertChat).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        id: 999n,
        type: "private",
      }),
    );
    expect(next).toHaveBeenCalledOnce();
  });

  it("in hosted mode: does not register group chats from auth middleware", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted" });
    mockUpsertUser.mockResolvedValue(BLOCKED_USER);
    const { ctx } = groupUpdate({ message: groupMessage("/newemail") });

    await authMiddleware(ctx, next);

    expect(mockUpsertChat).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });

  it("in hosted mode: stops when onboarding is rate limited", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted" });
    mockUpsertUser.mockResolvedValue(BLOCKED_USER);
    mockEnsurePersonalOrganizationForUserWithOnboardingLimit.mockRejectedValue(
      new MockHostedOnboardingRateLimitError(),
    );
    const ctx = createMockCtx({ chatType: "private", fromId: 999 });

    await authMiddleware(ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockUpsertChat).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("Too many account"));
  });

  it("upserts user with correct id and username", async () => {
    mockUpsertUser.mockResolvedValue(ALLOWED_USER);
    const ctx = createMockCtx({ fromId: 123456789, username: "myuser", languageCode: "uk-UA" });

    await authMiddleware(ctx, next);

    expect(mockUpsertUser).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 123456789n, username: "myuser", locale: "uk" }),
    );
  });

  it("silently ignores messages without a from field", async () => {
    const ctx = createMockCtx();
    // @ts-expect-error — testing missing from
    ctx.from = undefined;

    await authMiddleware(ctx, next);

    expect(next).not.toHaveBeenCalled();
    expect(mockUpsertUser).not.toHaveBeenCalled();
  });

  describe("hosted mode, in a group", () => {
    const ensureUser = mockEnsurePersonalOrganizationForUserWithOnboardingLimit;

    beforeEach(() => {
      mockGetConfig.mockReturnValue({ appMode: "hosted" });
      destroySessionStore();
    });

    function expectIgnored(reply: ReturnType<typeof vi.fn>): void {
      expect(ensureUser).not.toHaveBeenCalled();
      expect(mockUpsertUser).not.toHaveBeenCalled();
      expect(mockUpsertChat).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
      expect(reply).not.toHaveBeenCalled();
    }

    function expectOnboarded(): void {
      expect(ensureUser).toHaveBeenCalledOnce();
      expect(ensureUser).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ id: 999n }),
      );
      expect(next).toHaveBeenCalledOnce();
    }

    it.each([
      ["a plain message", { message: groupMessage("good morning") }],
      ["a command in the middle of a message", { message: groupMessage("try /newemail") }],
      ["another bot's command", { message: groupMessage("/roll 20") }],
      ["our command sent to another bot", { message: groupMessage("/help@other_bot") }],
      ["an edited command", { edited_message: groupMessage("/newemail") }],
      [
        "a member joining",
        { message: { ...groupMessage(""), text: undefined, new_chat_members: [STRANGER] } },
      ],
    ])("ignores %s", async (_name, update) => {
      const { ctx, reply } = groupUpdate(update as Omit<Update, "update_id">);

      await authMiddleware(ctx, next);

      expectIgnored(reply);
    });

    it("ignores a plain message in a basic group too", async () => {
      const { ctx, reply } = groupUpdate({
        message: {
          ...groupMessage("hi"),
          chat: { id: -42, type: "group", title: "Small" },
        },
      });

      await authMiddleware(ctx, next);

      expectIgnored(reply);
    });

    it("never answers a busy conversation with the rate-limit warning", async () => {
      for (let i = 0; i < 40; i++) {
        const { ctx, reply } = groupUpdate({ message: groupMessage("chatting", 555) });
        await authMiddleware(ctx, next);
        expectIgnored(reply);
      }
      const { ctx } = groupUpdate({ message: groupMessage("/listemail", 555) });

      await authMiddleware(ctx, next);

      expect(next).toHaveBeenCalledOnce();
    });

    it.each(["/newemail", "/newemail shop", "/listemail@test_bot", "/settings@TEST_BOT"])(
      "onboards the sender of %s",
      async (text) => {
        const { ctx } = groupUpdate({ message: groupMessage(text) });

        await authMiddleware(ctx, next);

        expectOnboarded();
      },
    );

    it("onboards whoever taps a button", async () => {
      const { ctx } = groupUpdate({
        callback_query: {
          id: "cb-1",
          from: STRANGER,
          chat_instance: "ci-1",
          data: "cs",
          message: { message_id: 1, date: 0, chat: GROUP },
        },
      });

      await authMiddleware(ctx, next);

      expectOnboarded();
    });

    it("lets text through only while the sender's prompt is open in this group", async () => {
      const prompt = { action: "newemail", chatId: BigInt(GROUP.id), chatTitle: "Team" } as const;
      const send = async (fromId = STRANGER.id): Promise<void> => {
        vi.clearAllMocks();
        await authMiddleware(groupUpdate({ message: groupMessage("shop", fromId) }).ctx, next);
      };

      setPending(STRANGER.id, { ...prompt, promptChatId: GROUP.id });
      await send();
      expectOnboarded();
      await send(1000); // another member, while that prompt is open
      expect(ensureUser).not.toHaveBeenCalled();

      setPending(STRANGER.id, { ...prompt, promptChatId: STRANGER.id }); // open in the DM
      await send();
      expect(ensureUser).not.toHaveBeenCalled();

      clearPending(STRANGER.id);
      await send();
      expect(ensureUser).not.toHaveBeenCalled();
      expect(next).not.toHaveBeenCalled();
    });
  });

  it("in hosted mode: a plain DM message still sets up the account", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted" });
    const ctx = createMockCtx({ chatType: "private", fromId: 999, text: "hello" });

    await authMiddleware(ctx, next);

    expect(mockEnsurePersonalOrganizationForUserWithOnboardingLimit).toHaveBeenCalledOnce();
    expect(next).toHaveBeenCalledOnce();
  });

  it("self-hosted mode: a plain group message is still checked against the allowlist", async () => {
    mockUpsertUser.mockResolvedValueOnce(ALLOWED_USER).mockResolvedValueOnce(BLOCKED_USER);

    await authMiddleware(groupUpdate({ message: groupMessage("hi") }).ctx, next);
    expect(next).toHaveBeenCalledOnce();

    const { ctx, reply } = groupUpdate({ message: groupMessage("hi") });
    await authMiddleware(ctx, next);
    expect(next).toHaveBeenCalledOnce();
    expect(reply).toHaveBeenCalledWith(expect.stringMatching(/access denied/i));
  });
});
