import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Bot, Context, GrammyError, InlineKeyboard } from "grammy";
import { createMockCtx } from "../../helpers/mockContext.js";
import { getMessages } from "../../../src/i18n/index.js";

vi.mock("../../../src/db/repos/aliasActivation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/db/repos/aliasActivation.js")>()),
  closeFirstMailWindow: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

const mockGetPending = vi.fn();
const mockClearPending = vi.fn();
const mockSetPending = vi.fn();
const mockClearPendingOnMessage = vi.fn();
let realSession!: typeof import("../../../src/telegram/session.js");
vi.mock("../../../src/telegram/session.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../src/telegram/session.js")>();
  realSession = actual;
  return {
    ...actual,
    getPending: (...args: unknown[]): unknown => mockGetPending(...args),
    clearPending: (...args: unknown[]): unknown => mockClearPending(...args),
    setPending: (...args: unknown[]): unknown => mockSetPending(...args),
    clearPendingOnMessage: (...args: unknown[]): unknown => mockClearPendingOnMessage(...args),
    // The real matcher over the mocked store, as the real helper does.
    clearPendingIfOnMessage: (
      userId: number,
      tapped: Parameters<typeof actual.matchPendingOnMessage>[1],
      action?: Parameters<typeof actual.matchPendingOnMessage>[2],
    ): unknown => {
      const pending = actual.matchPendingOnMessage(
        mockGetPending(userId) as Parameters<typeof actual.matchPendingOnMessage>[0],
        tapped,
        action,
      );
      if (pending) mockClearPending(userId);
      return pending;
    },
  };
});

const mockCanManageAlias = vi.fn().mockResolvedValue(true);
const mockCanManageChat = vi.fn().mockResolvedValue(true);
const mockSendChatSelectionMenu = vi.fn().mockResolvedValue(undefined);
vi.mock("../../../src/telegram/menu/chatMenu.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/telegram/menu/chatMenu.js")>()),
  sendChatSelectionMenu: (...args: unknown[]): unknown => mockSendChatSelectionMenu(...args),
}));

/** As in production: /start registered the user's DM before any button. */
const DM_ONLY = [{ id: 123n, type: "private", title: "Test (DM)" }];
const mockGetAccessibleChats = vi.fn().mockResolvedValue(DM_ONLY);
vi.mock("../../../src/telegram/authorization.js", () => ({
  canManageAlias: (...args: unknown[]): unknown => mockCanManageAlias(...args),
  canManageChat: (...args: unknown[]): unknown => mockCanManageChat(...args),
  getAccessibleChats: (...args: unknown[]): unknown => mockGetAccessibleChats(...args),
}));

const mockHasActiveHostedOrganization = vi.fn().mockResolvedValue(true);
vi.mock("../../../src/billing/limits.js", () => ({
  hasActiveHostedUser: (...args: unknown[]): unknown => mockHasActiveHostedOrganization(...args),
}));

const mockFindAliasById = vi.fn();
const mockFindChatById = vi.fn();
const mockUpdateAliasStatus = vi.fn();
const mockUpdateAliasLabel = vi.fn();
const mockCountActiveAliasesByUser = vi.fn().mockResolvedValue(0);
vi.mock("../../../src/db/repos/aliases.js", () => ({
  countActiveAliasesByUser: (...args: unknown[]): unknown => mockCountActiveAliasesByUser(...args),
  findAliasById: (...args: unknown[]): unknown => mockFindAliasById(...args),
  updateAliasStatus: (...args: unknown[]): unknown => mockUpdateAliasStatus(...args),
  updateAliasLabel: (...args: unknown[]): unknown => mockUpdateAliasLabel(...args),
}));

const mockAddAllowRuleForAlias = vi.fn();
vi.mock("../../../src/telegram/commands/allow.js", () => ({
  allowHandler: vi.fn(),
  addAllowRuleForAlias: (...args: unknown[]): unknown => mockAddAllowRuleForAlias(...args),
}));

const mockSaveSenderIntent = vi.fn().mockResolvedValue(true);
vi.mock("../../../src/telegram/senderIntent.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/telegram/senderIntent.js")>()),
  saveSenderIntent: (...args: unknown[]): unknown => mockSaveSenderIntent(...args),
}));

// The mutation rules run on Postgres in tests/db/aliasOperations.pg.test.ts;
// the callbacks below pin only the toast and menu for each outcome. Pause,
// resume and label stay real, over the mocked alias repo.
const mockDeleteAliasAtVersion = vi.fn();
const mockSetAliasRenderMode = vi.fn();
const mockToggleAliasBodyDedup = vi.fn();
const mockToggleAliasPrivacyMode = vi.fn();
vi.mock("../../../src/aliases/settings.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/aliases/settings.js")>()),
  deleteAliasAtVersion: (...args: unknown[]): unknown => mockDeleteAliasAtVersion(...args),
  setAliasRenderMode: (...args: unknown[]): unknown => mockSetAliasRenderMode(...args),
  toggleAliasBodyDedup: (...args: unknown[]): unknown => mockToggleAliasBodyDedup(...args),
  toggleAliasPrivacyMode: (...args: unknown[]): unknown => mockToggleAliasPrivacyMode(...args),
}));

const mockSendAllowRulesMenu = vi.fn();
const mockEditAllowRulesMenu = vi.fn();
vi.mock("../../../src/telegram/menu/allowRulesMenu.js", () => ({
  sendAllowRulesMenu: (...args: unknown[]): unknown => mockSendAllowRulesMenu(...args),
  editAllowRulesMenu: (...args: unknown[]): unknown => mockEditAllowRulesMenu(...args),
}));

const mockCreateEmailAlias = vi.fn();
const mockPromptForEmailAliasName = vi.fn();
vi.mock("../../../src/telegram/commands/newemail.js", () => ({
  newemailHandler: vi.fn(),
  createEmailAlias: (...args: unknown[]): unknown => mockCreateEmailAlias(...args),
  promptForEmailAliasName: (...args: unknown[]): unknown => mockPromptForEmailAliasName(...args),
  buildQuickAllowKeyboard: (aliasId: string): InlineKeyboard =>
    new InlineKeyboard().text("✅ github.com", `qr:${aliasId}:github.com`),
  isNameRejection: (result: { kind: string }): boolean =>
    ["name_taken", "invalid_name"].includes(result.kind),
  forumTopicOf: (m?: { is_topic_message?: boolean; message_thread_id?: number }): bigint | null =>
    m?.is_topic_message && m.message_thread_id !== undefined ? BigInt(m.message_thread_id) : null,
}));
vi.mock("../../../src/telegram/commands/settings.js", () => ({
  settingsHandler: vi.fn(),
  buildAliasSettingsKeyboard: vi.fn(),
  buildAliasSettingsText: vi.fn(),
  rejectionNoticesMuteCallback: vi.fn(),
  rejectionNoticesSetCallback: vi.fn(),
}));
const mockSendAliasDetailMenu = vi.fn();
const mockEditAliasListMenu = vi.fn();
const mockEditAliasDetailMenu = vi.fn();
vi.mock("../../../src/telegram/menu/aliasMenu.js", () => ({
  editAliasListMenu: (...args: unknown[]): unknown => mockEditAliasListMenu(...args),
  editAliasDetailMenu: (...args: unknown[]): unknown => mockEditAliasDetailMenu(...args),
  sendAliasDetailMenu: (...args: unknown[]): unknown => mockSendAliasDetailMenu(...args),
  editAliasDeleteConfirmMenu: vi.fn(),
}));
vi.mock("../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));
const mockFindAllowRuleById = vi.fn();
const mockRemoveAllowRule = vi.fn();
const mockRemoveAllowRuleById = vi.fn();
const mockCountAllowRulesByAliasIds = vi.fn();
vi.mock("../../../src/db/repos/allowRules.js", () => ({
  findAllowRuleById: (...args: unknown[]): unknown => mockFindAllowRuleById(...args),
  removeAllowRule: (...args: unknown[]): unknown => mockRemoveAllowRule(...args),
  removeAllowRuleById: (...args: unknown[]): unknown => mockRemoveAllowRuleById(...args),
  countAllowRulesByAliasIds: (...args: unknown[]): unknown =>
    mockCountAllowRulesByAliasIds(...args),
}));
const mockWarn = vi.fn();
vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => ({ error: vi.fn(), warn: mockWarn, info: vi.fn(), debug: vi.fn() }),
}));
const mockAuthMiddleware = vi.fn(async (_ctx: unknown, next: () => Promise<void>) => next());
vi.mock("../../../src/telegram/middleware/auth.js", () => ({
  authMiddleware: (...args: unknown[]): unknown => mockAuthMiddleware(...args),
}));

const {
  createBot,
  logBotError,
  endPromptOnCommand,
  handlePendingTextMessage,
  assertHostedAliasReady,
  assertHostedChatReady,
} = await import("../../../src/telegram/bot.js");
const { newemailHandler } = await import("../../../src/telegram/commands/newemail.js");
const { ACCOUNT_COMMANDS } = await import("../../../src/telegram/groupInteraction.js");
const { destroySessionStore, markPromptEnded } = await import("../../../src/telegram/session.js");
const { metricsRegistry } = await import("../../../src/observability/metrics.js");

async function firstRunCount(step: "shown" | "tapped"): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString("email_to_telegram_first_run_total");
  const line = text.split("\n").find((l) => l.includes(`step="${step}"`));
  return Number(line?.split(" ").pop() ?? 0);
}

async function senderIntentCount(choice: string, step: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_sender_intent_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`choice="${choice}"`) && l.includes(`step="${step}"`));
  return Number(line?.split(" ").pop() ?? 0);
}

const mockAnswerCallbackQuery = vi
  .spyOn(Context.prototype, "answerCallbackQuery")
  .mockResolvedValue(true);
const mockEditMessageText = vi
  .spyOn(Context.prototype, "editMessageText")
  .mockResolvedValue({} as never);
const mockReply = vi.spyOn(Context.prototype, "reply").mockResolvedValue({} as never);
const mockDeleteMessage = vi.spyOn(Context.prototype, "deleteMessage").mockResolvedValue(true);
const mockEditReplyMarkup = vi
  .spyOn(Context.prototype, "editMessageReplyMarkup")
  .mockResolvedValue(true);

function buildCallbackUpdate(
  data: string,
  chat: { id: number; type: "private" | "group" | "supergroup" } = { id: 123, type: "private" },
  message: {
    date?: number;
    message_id?: number;
    message_thread_id?: number;
    is_topic_message?: boolean;
  } = {},
  fromId = 123,
) {
  return {
    update_id: 1,
    callback_query: {
      id: "cb-1",
      from: {
        id: fromId,
        is_bot: false,
        first_name: "Test",
      },
      chat_instance: "ci-1",
      data,
      message: {
        message_id: 1,
        date: 0,
        chat,
        ...message,
      },
    },
  };
}

function createInitializedBot() {
  const bot = createBot("test-token");
  bot.botInfo = {
    id: 999,
    is_bot: true,
    first_name: "Test Bot",
    username: "test_bot",
    can_join_groups: true,
    can_read_all_group_messages: false,
    supports_inline_queries: false,
  };
  return bot;
}

/** createMockCtx's default chat, and its DM with the default user. */
const GROUP_CHAT = -1001234567890;
const DM_CHAT = 123456789;

/** Backs the session mocks with one stored prompt, as the real store does. */
function useSessionStore(initial: unknown): { current: () => unknown } {
  let stored = initial;
  mockGetPending.mockImplementation(() => stored);
  mockSetPending.mockImplementation((_userId: number, pending: unknown) => {
    stored = pending;
  });
  mockClearPending.mockImplementation(() => {
    stored = undefined;
  });
  return { current: () => stored };
}

/** Backs the session mocks with the real multi-user session store. */
function useRealSessionStore(): void {
  mockGetPending.mockImplementation((userId: number) => realSession.getPending(userId));
  mockSetPending.mockImplementation((userId: number, pending: never) =>
    realSession.setPending(userId, pending),
  );
  mockClearPending.mockImplementation((userId: number) => realSession.clearPending(userId));
  mockClearPendingOnMessage.mockImplementation((chatId: number, messageId: number) =>
    realSession.clearPendingOnMessage(chatId, messageId),
  );
}

function markupEdits(ctx: ReturnType<typeof createMockCtx>): unknown[][] {
  return (ctx.api.editMessageReplyMarkup as ReturnType<typeof vi.fn>).mock.calls;
}

afterAll(() => {
  mockAnswerCallbackQuery.mockRestore();
  mockEditMessageText.mockRestore();
  mockReply.mockRestore();
  mockDeleteMessage.mockRestore();
});

describe("pending text flow", () => {
  const next = vi.fn().mockResolvedValue(undefined);

  beforeEach(() => {
    vi.clearAllMocks();
    destroySessionStore(); // forgets ended prompts between tests
    mockHasActiveHostedOrganization.mockResolvedValue(true);
    mockCanManageChat.mockResolvedValue(true);
    mockCanManageAlias.mockResolvedValue(true);
    mockFindChatById.mockResolvedValue({
      id: -1001234567890n,
      title: "Alerts",
      organizationId: "org-1",
    });
    mockGetPending.mockReturnValue({
      action: "allowrule",
      aliasId: "alias-1",
      aliasLocalPart: "alerts",
      promptChatId: GROUP_CHAT,
    });
    mockFindAliasById.mockResolvedValue({
      id: "alias-1",
      localPart: "alerts",
      createdBy: 123456789n,
    });
    mockAddAllowRuleForAlias.mockResolvedValue(true);
    mockCreateEmailAlias.mockResolvedValue(undefined);
    mockUpdateAliasStatus.mockResolvedValue(true);
    mockUpdateAliasLabel.mockResolvedValue(true);
    mockRemoveAllowRuleById.mockResolvedValue(true);
  });

  it("leaves text from another chat to the other handlers", async () => {
    mockGetPending.mockReturnValue({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: 123456789,
    });
    const ctx = createMockCtx({ text: "hello all" });

    await handlePendingTextMessage(ctx, next);

    expect(next).toHaveBeenCalled();
    expect(mockCreateEmailAlias).not.toHaveBeenCalled();
    expect(mockClearPending).not.toHaveBeenCalled();
  });

  it("keeps the name prompt open after a name the user can fix, and counts the next try as a retry", async () => {
    const pending = {
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: DM_CHAT,
      promptMessageId: 42,
    };
    const session = useSessionStore(pending);
    mockCreateEmailAlias.mockResolvedValueOnce({ kind: "name_taken" });
    const ctx = createMockCtx({ chatType: "private", text: "alerts" });

    await handlePendingTextMessage(ctx, next);

    expect(session.current()).toMatchObject({ ...pending, rejections: 1 });
    expect(markupEdits(ctx)).toEqual([]);

    mockCreateEmailAlias.mockResolvedValueOnce({ kind: "created", alias: {} });
    const retry = createMockCtx({ chatType: "private", text: "alerts-2" });

    await handlePendingTextMessage(retry, next);

    expect(mockCreateEmailAlias).toHaveBeenLastCalledWith(
      retry,
      "alerts-2",
      -1001234567890n,
      null,
      "Alerts",
      { attempt: "retry", canRetry: true },
    );
    expect(session.current()).toBeUndefined();
    // The prompt's Auto name / Cancel buttons go once the alias exists.
    expect(markupEdits(retry)).toEqual([[DM_CHAT, 42, { reply_markup: undefined }]]);
  });

  it("ends the name prompt after a turned-down name in a group", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
      promptMessageId: 42,
    });
    mockCreateEmailAlias.mockResolvedValueOnce({ kind: "name_taken" });
    const ctx = createMockCtx({ text: "alerts" });

    await handlePendingTextMessage(ctx, next);

    expect(mockCreateEmailAlias).toHaveBeenCalledWith(
      ctx,
      "alerts",
      -1001234567890n,
      null,
      "Alerts",
      { attempt: "first", canRetry: false },
    );
    expect(session.current()).toBeUndefined();
    expect(markupEdits(ctx)).toEqual([[GROUP_CHAT, 42, { reply_markup: undefined }]]);
  });

  it("ends the prompt, never leaving it in flight, when creation throws", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: DM_CHAT,
      promptMessageId: 42,
    });
    mockCreateEmailAlias.mockRejectedValueOnce(new Error("db down"));
    const ctx = createMockCtx({ chatType: "private", text: "alerts" });

    await expect(handlePendingTextMessage(ctx, next)).rejects.toThrow("db down");

    expect(session.current()).toBeUndefined();
    expect(markupEdits(ctx)).toEqual([[DM_CHAT, 42, { reply_markup: undefined }]]);
  });

  it("closes the name prompt after three turned-down names", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: DM_CHAT,
      promptMessageId: 42,
      rejections: 2,
      retryUntil: Date.now() + 60_000,
    });
    mockCreateEmailAlias.mockResolvedValueOnce({ kind: "invalid_name" });
    const ctx = createMockCtx({ chatType: "private", text: "bad name" });

    await handlePendingTextMessage(ctx, next);

    expect(session.current()).toBeUndefined();
    expect(markupEdits(ctx)).toEqual([[DM_CHAT, 42, { reply_markup: undefined }]]);
  });

  it("lets text through once a turned-down prompt has waited past its retry window", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
      rejections: 1,
      retryUntil: Date.now() - 1,
    });

    await handlePendingTextMessage(createMockCtx({ text: "thanks" }), next);

    expect(mockCreateEmailAlias).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
    expect(session.current()).toBeUndefined();
  });

  it("ignores a second message while a name is being created", async () => {
    useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
      inFlight: true,
    });

    await handlePendingTextMessage(createMockCtx({ text: "alerts" }), next);

    expect(mockCreateEmailAlias).not.toHaveBeenCalled();
  });

  it("does not reopen the name prompt when it was cancelled or replaced while creating", async () => {
    const other = { action: "alias_label", aliasId: "alias-1", promptChatId: 1 };
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: DM_CHAT,
    });
    mockCreateEmailAlias.mockImplementationOnce(() => {
      mockSetPending(123456789, other);
      return Promise.resolve({ kind: "name_taken" });
    });

    await handlePendingTextMessage(createMockCtx({ chatType: "private", text: "alerts" }), next);

    expect(session.current()).toBe(other);
  });

  it("stays closed when Cancel lands while a name is being created", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: DM_CHAT,
    });
    mockCreateEmailAlias.mockImplementationOnce(() => {
      mockClearPending(123456789);
      return Promise.resolve({ kind: "name_taken" });
    });

    await handlePendingTextMessage(createMockCtx({ chatType: "private", text: "alerts" }), next);

    expect(session.current()).toBeUndefined();
    expect(mockSetPending).toHaveBeenCalledTimes(1); // only the in-flight mark
  });

  it("ends the prompt and its buttons when a command is sent in its chat", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
      promptMessageId: 42,
    });
    const ctx = createMockCtx({ text: "/listemail" });

    await handlePendingTextMessage(ctx, next);

    expect(next).toHaveBeenCalled();
    expect(session.current()).toBeUndefined();
    expect(markupEdits(ctx)).toEqual([[GROUP_CHAT, 42, { reply_markup: undefined }]]);
  });

  it("leaves the prompt alone when a command is sent in another chat", async () => {
    const pending = { action: "allowrule", aliasId: "alias-1", promptChatId: 1 };
    const session = useSessionStore(pending);

    await handlePendingTextMessage(createMockCtx({ text: "/listemail" }), next);

    expect(next).toHaveBeenCalled();
    expect(session.current()).toBe(pending);
  });

  it("ends the allow-rule prompt after an invalid value in a group", async () => {
    const session = useSessionStore({
      action: "allowrule",
      aliasId: "alias-1",
      aliasLocalPart: "alerts",
      promptChatId: GROUP_CHAT,
    });

    await handlePendingTextMessage(createMockCtx({ text: "not a domain" }), next);

    expect(session.current()).toBeUndefined();
  });

  it("keeps the allow-rule prompt open after an invalid value in a DM", async () => {
    const session = useSessionStore({
      action: "allowrule",
      aliasId: "alias-1",
      aliasLocalPart: "alerts",
      promptChatId: DM_CHAT,
    });
    const ctx = createMockCtx({ chatType: "private", text: "not a domain" });

    await handlePendingTextMessage(ctx, next);

    expect(session.current()).toMatchObject({ rejections: 1 });
    expect(mockAddAllowRuleForAlias).not.toHaveBeenCalled();
    const en = getMessages("en");
    expect(ctx.reply).toHaveBeenCalledWith(
      `${en.allowCommand.invalidFormat}\n\n${en.allowCommand.retryHint}`,
      { parse_mode: "HTML" },
    );
  });

  it("closes the allow-rule prompt when a quick pick adds the rule", async () => {
    const aliasId = "550e8400-e29b-41d4-a716-446655440000";
    mockGetPending.mockReturnValue({
      action: "allowrule",
      aliasId,
      aliasLocalPart: "alerts",
      promptChatId: 123,
    });
    mockFindAliasById.mockResolvedValue({ id: aliasId, localPart: "alerts", createdBy: 123n });
    mockEditAllowRulesMenu.mockResolvedValue(undefined);
    const bot = createInitializedBot();

    await bot.handleUpdate(buildCallbackUpdate(`qr:${aliasId}:github.com`) as never);

    expect(mockAddAllowRuleForAlias).toHaveBeenCalled();
    // Whoever has a prompt on the tapped message, not the tapper's prompt elsewhere.
    expect(mockClearPendingOnMessage).toHaveBeenCalledWith(123, 1);
    expect(mockClearPending).not.toHaveBeenCalled();
  });

  describe("menus in a group never show the tapper's chat list", () => {
    const group = { id: -1001234567890, type: "supergroup" } as const;

    it.each([
      ["cs", "Back to the chat list"],
      ["nc:123", "Cancel on the name prompt"],
      ["nc", "Cancel on a prompt sent before the button named its opener"],
    ])("%s (%s) removes the message instead", async (data) => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(data, group) as never);

      expect(mockDeleteMessage).toHaveBeenCalledOnce();
      expect(mockEditMessageText).not.toHaveBeenCalled();
    });

    it("only the prompt's opener can cancel it", async () => {
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("nc:456", group) as never);

      expect(mockDeleteMessage).not.toHaveBeenCalled();
      expect(mockClearPending).not.toHaveBeenCalled();
    });

    it("cs and legacy nc need someone who manages the group", async () => {
      mockCanManageChat.mockResolvedValue(false);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("cs", group) as never);
      await bot.handleUpdate(buildCallbackUpdate("nc", group) as never);

      expect(mockDeleteMessage).not.toHaveBeenCalled();
    });

    it("nc clears only the name prompt on the tapped message", async () => {
      const bot = createInitializedBot();
      const elsewhere = { action: "newemail", chatId: 5n, chatTitle: "DM", promptChatId: 123 };
      const otherKind = { action: "allowrule", aliasId: "a", promptChatId: group.id };
      const laterPrompt = {
        action: "newemail",
        chatId: BigInt(group.id),
        chatTitle: "Group",
        promptChatId: group.id,
        promptMessageId: 2,
      };
      for (const pending of [elsewhere, otherKind, laterPrompt]) {
        mockGetPending.mockReturnValue(pending);
        await bot.handleUpdate(buildCallbackUpdate("nc:123", group) as never);
      }
      expect(mockClearPending).not.toHaveBeenCalled();

      mockGetPending.mockReturnValue({ ...laterPrompt, promptMessageId: 1 });
      await bot.handleUpdate(buildCallbackUpdate("nc:123", group) as never);
      expect(mockClearPending).toHaveBeenCalledWith(123);
    });
  });

  describe("a command ends the prompt in its chat", () => {
    it("ends it before the command runs and passes the command on", async () => {
      const store = useSessionStore({
        action: "newemail",
        chatId: 123n,
        promptChatId: GROUP_CHAT,
        promptMessageId: 42,
      });
      const ctx = createMockCtx({ text: "/start" });

      await endPromptOnCommand(ctx, next);

      expect(store.current()).toBeUndefined();
      expect(markupEdits(ctx)).toHaveLength(1);
      expect(next).toHaveBeenCalled();
    });

    it("leaves a prompt in another chat alone", async () => {
      const store = useSessionStore({
        action: "newemail",
        chatId: 123n,
        promptChatId: DM_CHAT,
        promptMessageId: 42,
      });
      const ctx = createMockCtx({ text: "/start" });

      await endPromptOnCommand(ctx, next);

      expect(store.current()).toBeDefined();
      expect(next).toHaveBeenCalled();
    });

    it("runs before /start, which is handled before auth", async () => {
      const store = useSessionStore({
        action: "newemail",
        chatId: 123n,
        promptChatId: 123,
        promptMessageId: 42,
      });
      const bot = createInitializedBot();

      await bot
        .handleUpdate({
          update_id: 2,
          message: {
            message_id: 5,
            date: Math.floor(Date.now() / 1000),
            chat: { id: 123, type: "private", first_name: "Test" },
            from: { id: 123, is_bot: false, first_name: "Test" },
            text: "/start",
            entities: [{ type: "bot_command", offset: 0, length: 6 }],
          },
        } as never)
        .catch(() => {}); // /start itself needs config this suite does not load

      expect(store.current()).toBeUndefined();
    });
  });

  describe("fa: first-run Create button", () => {
    it("in a DM drops the button and sends the name prompt for that DM", async () => {
      mockFindChatById.mockResolvedValueOnce({ id: 123n, title: "Test (DM)" });
      const tappedBefore = await firstRunCount("tapped");
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockCanManageChat).toHaveBeenCalled();
      expect(mockAnswerCallbackQuery).toHaveBeenCalled();
      expect(mockEditReplyMarkup).toHaveBeenCalledWith();
      expect(mockPromptForEmailAliasName).toHaveBeenCalledWith(
        expect.anything(),
        123n,
        "Test (DM)",
        null,
        "reply",
      );
      expect(await firstRunCount("tapped")).toBe(tappedBefore + 1);
    });

    it("ignores a second tap while that DM's prompt is open", async () => {
      mockGetPending.mockReturnValueOnce({ action: "newemail", chatId: 123n, promptChatId: 123 });
      const tappedBefore = await firstRunCount("tapped");
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalled();
      expect(mockPromptForEmailAliasName).not.toHaveBeenCalled();
      expect(mockEditReplyMarkup).not.toHaveBeenCalled();
      expect(await firstRunCount("tapped")).toBe(tappedBefore);
    });

    it("prompts again when the open prompt's retry window has closed", async () => {
      mockGetPending.mockReturnValueOnce({
        action: "newemail",
        chatId: 123n,
        promptChatId: 123,
        rejections: 1,
        retryUntil: Date.now() - 1000,
      });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockPromptForEmailAliasName).toHaveBeenCalled();
    });

    it("keeps the button when the prompt could not be sent", async () => {
      mockPromptForEmailAliasName.mockRejectedValueOnce(new Error("telegram down"));
      const tappedBefore = await firstRunCount("tapped");
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never).catch(() => {});

      expect(mockEditReplyMarkup).not.toHaveBeenCalled();
      expect(await firstRunCount("tapped")).toBe(tappedBefore);
    });

    it("still prompts when another kind of prompt is pending in the DM", async () => {
      mockGetPending.mockReturnValueOnce({
        action: "allowrule",
        aliasId: "a-1",
        promptChatId: 123,
      });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockPromptForEmailAliasName).toHaveBeenCalled();
    });

    it("an old welcome tapped after the user made an alias opens the chat list", async () => {
      mockCountActiveAliasesByUser.mockResolvedValueOnce(1);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockPromptForEmailAliasName).not.toHaveBeenCalled();
      expect(mockSendChatSelectionMenu).toHaveBeenCalled();
      expect(mockEditReplyMarkup).toHaveBeenCalledWith();
    });

    it("an old welcome tapped after the user joined a group opens the chat list", async () => {
      mockGetAccessibleChats.mockResolvedValueOnce([
        ...DM_ONLY,
        { id: BigInt(GROUP_CHAT), type: "supergroup", title: "Team" },
      ]);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockPromptForEmailAliasName).not.toHaveBeenCalled();
      expect(mockSendChatSelectionMenu).toHaveBeenCalled();
    });

    it("in a group only answers the tap", async () => {
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate("fa", { id: GROUP_CHAT, type: "supergroup" }) as never,
      );

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith();
      expect(mockCanManageChat).not.toHaveBeenCalled();
      expect(mockPromptForEmailAliasName).not.toHaveBeenCalled();
    });

    it("goes through the hosted account guard", async () => {
      mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("fa") as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
        expect.stringMatching(/hosted account inactive/i),
      );
      expect(mockPromptForEmailAliasName).not.toHaveBeenCalled();
    });
  });

  describe("ns: Auto name", () => {
    const group = { id: -1001234567890, type: "supergroup" } as const;

    it("creates the alias in the prompt's forum topic", async () => {
      mockGetPending.mockReturnValue({
        action: "newemail",
        chatId: BigInt(group.id),
        chatTitle: "Group",
        messageThreadId: 77n,
        promptChatId: group.id,
        promptMessageId: 1,
        rejections: 2,
      });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);

      expect(mockClearPending).toHaveBeenCalledWith(123);
      expect(mockCreateEmailAlias).toHaveBeenCalledWith(
        expect.anything(),
        "",
        BigInt(group.id),
        77n,
        "Alerts",
        { attempt: "retry" },
      );
    });

    it("takes no topic from a DM menu managing a group", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate(
          `ns:${group.id}`,
          { id: 123, type: "private" },
          { message_thread_id: 9, is_topic_message: true },
        ) as never,
      );

      expect(mockCreateEmailAlias).toHaveBeenCalledWith(
        expect.anything(),
        "",
        BigInt(group.id),
        null,
        "Alerts",
        { attempt: "first" },
      );
    });

    it("ends the opener's prompt when someone else uses its Auto name", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);

      expect(mockClearPendingOnMessage).toHaveBeenCalledWith(group.id, 1);
    });

    it("ignores a tap that arrives after a typed name already ended the prompt", async () => {
      const session = useSessionStore({
        action: "newemail",
        chatId: BigInt(group.id),
        chatTitle: "Group",
        promptChatId: DM_CHAT,
        promptMessageId: 1,
      });
      mockCreateEmailAlias.mockResolvedValueOnce({ kind: "created", alias: {} });
      await handlePendingTextMessage(createMockCtx({ chatType: "private", text: "alerts" }), next);
      expect(session.current()).toBeUndefined();
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate(`ns:${group.id}`, { id: DM_CHAT, type: "private" }) as never,
      );

      expect(mockCreateEmailAlias).toHaveBeenCalledTimes(1);
    });

    it("makes one alias from two taps on the same Auto name button", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);
      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);

      expect(mockCreateEmailAlias).toHaveBeenCalledTimes(1);
    });

    it("ignores an Auto name tap that arrives after Cancel", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("nc:123", group) as never);
      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);

      expect(mockCreateEmailAlias).not.toHaveBeenCalled();
    });

    it("ignores the tap while a typed name from the same prompt is being created", async () => {
      mockGetPending.mockReturnValue({
        action: "newemail",
        chatId: BigInt(group.id),
        chatTitle: "Group",
        promptChatId: group.id,
        promptMessageId: 1,
        inFlight: true,
      });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ns:${group.id}`, group) as never);

      expect(mockCreateEmailAlias).not.toHaveBeenCalled();
      expect(mockClearPending).not.toHaveBeenCalled();
    });

    it("falls back to the button's own topic when no prompt is open", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate(`ns:${group.id}`, group, {
          message_thread_id: 88,
          is_topic_message: true,
        }) as never,
      );

      expect(mockClearPending).not.toHaveBeenCalled();
      expect(mockCreateEmailAlias).toHaveBeenCalledWith(
        expect.anything(),
        "",
        BigInt(group.id),
        88n,
        "Alerts",
        { attempt: "first" },
      );
    });

    it("ignores a reply thread id outside a forum topic", async () => {
      mockGetPending.mockReturnValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate(`ns:${group.id}`, group, { message_thread_id: 5 }) as never,
      );

      expect(mockCreateEmailAlias).toHaveBeenCalledWith(
        expect.anything(),
        "",
        BigInt(group.id),
        null,
        "Alerts",
        { attempt: "first" },
      );
    });
  });

  it("creates a pending alias when the hosted account is active", async () => {
    mockGetPending.mockReturnValue({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
    });
    const ctx = createMockCtx({ text: "alerts" });

    await handlePendingTextMessage(ctx, next);

    expect(mockCanManageChat).toHaveBeenCalled();
    expect(mockCreateEmailAlias).toHaveBeenCalledWith(
      ctx,
      "alerts",
      -1001234567890n,
      null,
      "Alerts",
      { attempt: "first", canRetry: false },
    );
  });

  it("shows the hosted account message before chat auth when pending alias creation has no active org", async () => {
    mockGetPending.mockReturnValue({
      action: "newemail",
      chatId: -1001234567890n,
      chatTitle: "Alerts",
      promptChatId: GROUP_CHAT,
    });
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const ctx = createMockCtx({ text: "alerts" });

    await handlePendingTextMessage(ctx, next);

    expect(mockCanManageChat).not.toHaveBeenCalled();
    expect(mockCreateEmailAlias).not.toHaveBeenCalled();
    expect((ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatch(
      /account|not ready|active/i,
    );
  });

  it("blocks the callback newemail entrypoint when the hosted account is inactive", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const ctx = {
      answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
    };

    await expect(assertHostedChatReady(ctx as never, -1001234567890n)).resolves.toBe(false);

    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith(
      expect.stringMatching(/hosted account inactive/i),
    );
  });

  it("wires the cn callback through the hosted account guard before chat auth", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const bot = createInitializedBot();

    await bot.handleUpdate(buildCallbackUpdate("cn:-1001234567890") as never);

    expect(mockCanManageChat).not.toHaveBeenCalled();
    expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
      expect.stringMatching(/hosted account inactive/i),
    );
  });

  it("wires the ns callback through the hosted account guard before chat auth", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const bot = createInitializedBot();

    await bot.handleUpdate(buildCallbackUpdate("ns:-1001234567890") as never);

    expect(mockCanManageChat).not.toHaveBeenCalled();
    expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
      expect.stringMatching(/hosted account inactive/i),
    );
  });

  it("sends the allow-rules menu on successful pending allow-rule creation", async () => {
    // Reset is required because preceding tests use mockResolvedValueOnce(false)
    // queues that vi.clearAllMocks() doesn't drain.
    mockHasActiveHostedOrganization.mockReset();
    mockHasActiveHostedOrganization.mockResolvedValue(true);
    const ctx = createMockCtx({ text: "github.com" });

    await handlePendingTextMessage(ctx, next);

    expect(mockAddAllowRuleForAlias).toHaveBeenCalled();
    expect(mockSendAllowRulesMenu).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      "alias-1",
    );
  });

  it("sends the updated alias management menu after setting a pending label", async () => {
    mockGetPending.mockReturnValue({
      action: "alias_label",
      aliasId: "alias-1",
      promptChatId: 123456789,
      promptMessageId: 42,
    });
    mockFindAliasById.mockResolvedValue({
      id: "alias-1",
      localPart: "alerts",
      fullAddress: "alerts@example.com",
      organizationId: "org-1",
    });
    const ctx = createMockCtx({ chatType: "private", text: "alerts due" });

    await handlePendingTextMessage(ctx, next);

    expect(mockUpdateAliasLabel).toHaveBeenCalledWith(expect.anything(), "alias-1", "alerts due");
    const editMarkupCalls = (ctx.api.editMessageReplyMarkup as ReturnType<typeof vi.fn>).mock.calls;
    expect(editMarkupCalls).toContainEqual([
      123456789,
      42,
      {
        reply_markup: undefined,
      },
    ]);
    expect(mockSendAliasDetailMenu).toHaveBeenCalledWith(ctx, expect.anything(), "alias-1");
    expect(ctx.reply).not.toHaveBeenCalledWith(
      expect.stringMatching(/Label set/i),
      expect.anything(),
    );
  });

  it("keeps the pending label flow active when the label is invalid", async () => {
    mockGetPending.mockReturnValue({
      action: "alias_label",
      aliasId: "alias-1",
      promptChatId: 123456789,
      promptMessageId: 42,
    });
    const ctx = createMockCtx({ chatType: "private", text: "   " });

    await handlePendingTextMessage(ctx, next);

    expect(mockClearPending).not.toHaveBeenCalled();
    expect(mockUpdateAliasLabel).not.toHaveBeenCalled();
    expect(mockSendAliasDetailMenu).not.toHaveBeenCalled();
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringMatching(/cannot be empty/i));
  });

  it("does not reopen the menu when quota/inactive-org helper rejects the rule", async () => {
    mockAddAllowRuleForAlias.mockImplementation(
      async (ctx: { reply: (text: string) => Promise<void> }) => {
        await ctx.reply("⛔ alias is not attached to an active hosted account.");
        return false;
      },
    );
    const ctx = createMockCtx({ text: "github.com" });

    await handlePendingTextMessage(ctx, next);

    expect(mockSendAllowRulesMenu).not.toHaveBeenCalled();
    expect((ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatch(
      /active hosted account/i,
    );
  });

  it("shows the hosted account message before alias auth when the alias org is inactive", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const ctx = createMockCtx({ text: "github.com" });

    await handlePendingTextMessage(ctx, next);

    expect(mockCanManageAlias).not.toHaveBeenCalled();
    expect(mockAddAllowRuleForAlias).not.toHaveBeenCalled();
    expect((ctx.reply as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatch(
      /active hosted account/i,
    );
  });

  it("blocks the callback allow-rule entrypoint when the hosted account is inactive", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const ctx = {
      answerCallbackQuery: vi.fn().mockResolvedValue(undefined),
    };

    await expect(assertHostedAliasReady(ctx as never, "alias-1")).resolves.toBe(false);

    expect(ctx.answerCallbackQuery).toHaveBeenCalledWith(
      expect.stringMatching(/hosted account inactive/i),
    );
  });

  it("wires the aa callback through the hosted account guard before alias auth", async () => {
    mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
    const bot = createInitializedBot();

    await bot.handleUpdate(buildCallbackUpdate("aa:550e8400-e29b-41d4-a716-446655440000") as never);

    expect(mockCanManageAlias).not.toHaveBeenCalled();
    expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
      expect.stringMatching(/hosted account inactive/i),
    );
  });

  it.each([
    ["aa", "add-rule"],
    ["ale", "label"],
  ])("the %s (%s) prompt says to reply in a group, not in a DM", async (prefix) => {
    const id = "550e8400-e29b-41d4-a716-446655440000";
    mockFindAliasById.mockResolvedValue({
      id,
      localPart: "alerts",
      fullAddress: "alerts@mail.example",
      label: null,
    });
    const hint = getMessages("en").common.groupReplyHint;
    const bot = createInitializedBot();

    await bot.handleUpdate(
      buildCallbackUpdate(`${prefix}:${id}`, { id: -100123, type: "supergroup" }) as never,
    );
    await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${id}`) as never);

    const texts = mockEditMessageText.mock.calls.map((c) => c[0] as string);
    expect(texts[0]?.endsWith(`\n\n${hint}`)).toBe(true);
    expect(texts[1]).not.toContain(hint);
  });

  it("shows quick allow buttons when starting add-rule flow from the menu", async () => {
    mockFindAliasById.mockResolvedValue({
      id: "550e8400-e29b-41d4-a716-446655440000",
      localPart: "alerts",
      fullAddress: "alerts@tgmail.example.com",
      organizationId: "org-1",
    });
    const bot = createInitializedBot();

    await bot.handleUpdate(buildCallbackUpdate("aa:550e8400-e29b-41d4-a716-446655440000") as never);

    expect(mockAnswerCallbackQuery).toHaveBeenCalled();
    const [text, opts] = mockEditMessageText.mock.calls[0] as [
      string,
      {
        reply_markup?: { inline_keyboard?: Array<Array<{ text: string; callback_data: string }>> };
      },
    ];
    expect(text).toContain("alerts@tgmail.example.com");
    const buttons = opts.reply_markup?.inline_keyboard?.flat() ?? [];
    expect(
      buttons.some(
        (button) => button.callback_data === "qr:550e8400-e29b-41d4-a716-446655440000:github.com",
      ),
    ).toBe(true);
  });

  describe("dr: delete allow rule callback", () => {
    const ruleId = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
    const rule = {
      id: ruleId,
      emailAddressId: "550e8400-e29b-41d4-a716-446655440000",
      matchValue: "github.com",
    };

    it("answers with access denied, not the removed toast, when the caller lost access", async () => {
      mockFindAllowRuleById.mockResolvedValue(rule);
      mockCanManageAlias.mockResolvedValue(false);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`dr:${ruleId}`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(expect.stringMatching(/access denied/i));
      expect(mockRemoveAllowRuleById).not.toHaveBeenCalled();
      expect(mockEditAllowRulesMenu).not.toHaveBeenCalled();
    });

    it("runs the fresh access check, deletes by rule id, then answers the removed toast", async () => {
      mockFindAllowRuleById.mockResolvedValue(rule);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`dr:${ruleId}`) as never);

      expect(mockCanManageAlias).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        123,
        rule.emailAddressId,
        { fresh: true },
      );
      expect(mockRemoveAllowRuleById).toHaveBeenCalledWith(expect.anything(), ruleId);
      expect(mockCanManageAlias.mock.invocationCallOrder[0]).toBeLessThan(
        mockRemoveAllowRuleById.mock.invocationCallOrder[0],
      );
      expect(mockAnswerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Rule removed.");
      expect(mockEditAllowRulesMenu).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        rule.emailAddressId,
      );
    });

    it("toasts rule not found when the rule was already deleted before the delete landed", async () => {
      mockFindAllowRuleById.mockResolvedValue(rule);
      mockRemoveAllowRuleById.mockResolvedValue(false);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`dr:${ruleId}`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Rule not found.");
      expect(mockEditAllowRulesMenu).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        rule.emailAddressId,
      );
    });

    it("answers rule not found without an access check when the rule is gone", async () => {
      mockFindAllowRuleById.mockResolvedValue(undefined);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`dr:${ruleId}`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledTimes(1);
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Rule not found.");
      expect(mockCanManageAlias).not.toHaveBeenCalled();
      expect(mockRemoveAllowRuleById).not.toHaveBeenCalled();
    });
  });

  describe("alias menu mutation callbacks", () => {
    const aliasId = "550e8400-e29b-41d4-a716-446655440000";
    const alias = { id: aliasId, chatId: -1001234567890n, bodyDedupEnabled: true };

    describe.each([
      ["adc", `adc:${aliasId}:3`, mockDeleteAliasAtVersion, { kind: "not_found" }],
      ["set_mode", `set_mode:${aliasId}:html`, mockSetAliasRenderMode, { kind: "invalid_mode" }],
      [
        "toggle_body_dedup",
        `toggle_body_dedup:${aliasId}`,
        mockToggleAliasBodyDedup,
        { kind: "not_found" },
      ],
      [
        "toggle_privacy_mode",
        `toggle_privacy_mode:${aliasId}`,
        mockToggleAliasPrivacyMode,
        { kind: "not_found" },
      ],
    ] as const)("%s: the fresh access check", (_, data, mutation, outcome) => {
      it("refuses a caller who lost access without touching the alias", async () => {
        mockCanManageAlias.mockResolvedValue(false);
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(data) as never);

        expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
          expect.stringMatching(/access denied/i),
        );
        expect(mutation).not.toHaveBeenCalled();
      });

      it("asks for fresh rights before the change", async () => {
        mutation.mockResolvedValue(outcome);
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(data) as never);

        expect(mockCanManageAlias).toHaveBeenCalledWith(
          expect.anything(),
          expect.anything(),
          123,
          aliasId,
          { fresh: true },
        );
        expect(mockCanManageAlias.mock.invocationCallOrder[0]).toBeLessThan(
          mutation.mock.invocationCallOrder[0],
        );
      });
    });

    it("adc: a confirmed delete toasts Deleted and reopens the chat's alias list", async () => {
      mockDeleteAliasAtVersion.mockResolvedValue({ kind: "deleted", alias });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`adc:${aliasId}:3`) as never);

      expect(mockDeleteAliasAtVersion).toHaveBeenCalledWith(expect.anything(), {
        aliasId,
        expectedVersion: 3,
      });
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Deleted.");
      expect(mockEditAliasListMenu).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        alias.chatId,
        "Alerts",
      );
    });

    it("adc: a stale confirmation answers without a toast and explains the change", async () => {
      mockDeleteAliasAtVersion.mockResolvedValue({ kind: "routing_changed" });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`adc:${aliasId}:3`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith();
      expect(mockReply).toHaveBeenCalledWith(getMessages("en").aliasActions.routingChanged, {
        parse_mode: "HTML",
      });
      expect(mockEditAliasListMenu).not.toHaveBeenCalled();
    });

    it("adc: a missing alias toasts Alias not found", async () => {
      mockDeleteAliasAtVersion.mockResolvedValue({ kind: "not_found" });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`adc:${aliasId}:3`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Alias not found.");
      expect(mockReply).not.toHaveBeenCalled();
    });

    it("set_mode: an unsupported mode toasts Invalid mode and re-renders nothing", async () => {
      mockSetAliasRenderMode.mockResolvedValue({ kind: "invalid_mode" });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`set_mode:${aliasId}:markdown`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Invalid mode");
      expect(mockFindAliasById).not.toHaveBeenCalled();
    });

    it("set_mode: a supported mode toasts it and re-renders the settings", async () => {
      mockSetAliasRenderMode.mockResolvedValue({ kind: "updated", mode: "html" });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`set_mode:${aliasId}:html`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("✅ Mode set to html");
      expect(mockEditMessageText).toHaveBeenCalledOnce();
    });

    it.each([
      ["toggle_body_dedup", mockToggleAliasBodyDedup, "Body dedup enabled"],
      ["toggle_privacy_mode", mockToggleAliasPrivacyMode, "Privacy mode enabled"],
    ] as const)("%s: toasts the value written, then re-renders", async (cb, toggle, toast) => {
      toggle.mockResolvedValue({ kind: "toggled", enabled: true });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`${cb}:${aliasId}`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(toast);
      expect(mockFindAliasById).toHaveBeenCalledOnce();
      expect(mockEditMessageText).toHaveBeenCalledOnce();
    });

    it.each([
      ["toggle_body_dedup", mockToggleAliasBodyDedup],
      ["toggle_privacy_mode", mockToggleAliasPrivacyMode],
    ] as const)("%s: a missing alias toasts Alias not found", async (cb, toggle) => {
      toggle.mockResolvedValue({ kind: "not_found" });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`${cb}:${aliasId}`) as never);

      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith("Alias not found.");
      expect(mockEditMessageText).not.toHaveBeenCalled();
    });
  });

  describe("aa / ale: a prompt is registered only once it is on screen", () => {
    const ALIAS = "550e8400-e29b-41d4-a716-446655440000";
    const notModified = (): GrammyError =>
      new GrammyError(
        "edit failed",
        { ok: false, error_code: 400, description: "Bad Request: message is not modified" },
        "editMessageText",
        {},
      );

    beforeEach(() => {
      mockGetPending.mockReturnValue(undefined);
      mockFindAliasById.mockResolvedValue({
        id: ALIAS,
        localPart: "alerts",
        fullAddress: "alerts@mail.example",
        label: null,
        status: "active",
      });
    });

    describe.each([
      ["aa", "allowrule"],
      ["ale", "alias_label"],
    ] as const)("%s", (prefix, action) => {
      it("leaves no prompt behind when the message could not be edited", async () => {
        mockEditMessageText.mockRejectedValueOnce(new Error("message to edit not found"));
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(mockEditMessageText).toHaveBeenCalledOnce();
        expect(mockSetPending).not.toHaveBeenCalled();
        expect(mockClearPendingOnMessage).not.toHaveBeenCalled();
      });

      it("registers the prompt on the tapped message after the edit", async () => {
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(mockSetPending).toHaveBeenCalledWith(
          123,
          expect.objectContaining({
            action,
            aliasId: ALIAS,
            promptChatId: 123,
            promptMessageId: 1,
          }),
        );
        expect(mockEditMessageText.mock.invocationCallOrder[0]).toBeLessThan(
          mockSetPending.mock.invocationCallOrder[0],
        );
        // One prompt per message: another member's open answer on it ends first.
        expect(mockClearPendingOnMessage).toHaveBeenCalledWith(123, 1);
        expect(mockClearPendingOnMessage.mock.invocationCallOrder[0]).toBeLessThan(
          mockSetPending.mock.invocationCallOrder[0],
        );
      });

      it("still registers the prompt when the edit is refused as not modified", async () => {
        mockEditMessageText.mockRejectedValueOnce(notModified());
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(mockSetPending).toHaveBeenCalledWith(123, expect.objectContaining({ action }));
      });
    });
  });

  describe("na / alx: Cancel ends only the prompt on its own message", () => {
    const ALIAS = "550e8400-e29b-41d4-a716-446655440000";

    describe.each([
      ["na", "allowrule", { aliasLocalPart: "alerts" }, mockEditAllowRulesMenu],
      ["alx", "alias_label", {}, mockEditAliasDetailMenu],
    ] as const)("%s", (prefix, action, extra, redraw) => {
      const prompt = (at: { promptChatId: number; promptMessageId?: number }): unknown => ({
        action,
        aliasId: ALIAS,
        ...extra,
        ...at,
      });

      it.each([
        ["on a newer message in the same chat", prompt({ promptChatId: 123, promptMessageId: 2 })],
        ["in another chat", prompt({ promptChatId: -100123, promptMessageId: 1 })],
        [
          "of another kind on a newer message",
          {
            action: "newemail",
            chatId: 5n,
            chatTitle: "DM",
            promptChatId: 123,
            promptMessageId: 2,
          },
        ],
      ])("a stale tap leaves the user's prompt %s open", async (_, newer) => {
        const store = useSessionStore(newer);
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(store.current()).toBe(newer);
        expect(mockClearPending).not.toHaveBeenCalled();
        // The tapped message itself is still redrawn, and any prompt on it ends.
        expect(redraw).toHaveBeenCalledWith(expect.anything(), expect.anything(), ALIAS);
        expect(mockClearPendingOnMessage).toHaveBeenCalledWith(123, 1);
      });

      it("ends the prompt shown on the tapped message", async () => {
        const store = useSessionStore(prompt({ promptChatId: 123, promptMessageId: 1 }));
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(store.current()).toBeUndefined();
        expect(mockClearPending).toHaveBeenCalledWith(123);
      });

      it("does not clear a newer buttonless /newemail retry (no promptMessageId)", async () => {
        const buttonlessRetry = {
          action: "newemail",
          chatId: 123n,
          chatTitle: "DM",
          promptChatId: 123,
          rejections: 1,
        };
        const store = useSessionStore(buttonlessRetry);
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(store.current()).toBe(buttonlessRetry);
        expect(mockClearPending).not.toHaveBeenCalled();
      });

      it("clears another member's prompt on the tapped message while keeping the tapper's own prompt on another message", async () => {
        useRealSessionStore();
        const group = { id: GROUP_CHAT, type: "supergroup" } as const;
        realSession.setPending(123, {
          action,
          aliasId: ALIAS,
          ...(action === "allowrule" ? { aliasLocalPart: "alerts" } : {}),
          promptChatId: group.id,
          promptMessageId: 1,
        } as never);
        const otherPrompt = {
          action: "alias_label" as const,
          aliasId: ALIAS,
          promptChatId: group.id,
          promptMessageId: 2,
        };
        realSession.setPending(456, otherPrompt);
        const bot = createInitializedBot();

        await bot.handleUpdate(
          buildCallbackUpdate(`${prefix}:${ALIAS}`, group, { message_id: 1 }, 456) as never,
        );

        expect(realSession.getPending(123)).toBeUndefined();
        expect(realSession.getPending(456)).toEqual(otherPrompt);
      });
    });

    it("nc does not clear a newer buttonless /newemail retry", async () => {
      const group = { id: GROUP_CHAT, type: "supergroup" } as const;
      const buttonlessRetry = {
        action: "newemail",
        chatId: BigInt(group.id),
        chatTitle: "Group",
        promptChatId: group.id,
        rejections: 1,
      };
      const store = useSessionStore(buttonlessRetry);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate("nc:123", group) as never);

      expect(store.current()).toBe(buttonlessRetry);
      expect(mockClearPending).not.toHaveBeenCalled();
    });

    it("aa -> na -> qr refuses the queued quick pick, while aa -> na -> aa -> qr works again", async () => {
      useRealSessionStore();
      mockFindAliasById.mockResolvedValue({
        id: ALIAS,
        localPart: "alerts",
        fullAddress: "alerts@mail.example",
        label: null,
      });
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`aa:${ALIAS}`) as never);
      await bot.handleUpdate(buildCallbackUpdate(`na:${ALIAS}`) as never);
      await bot.handleUpdate(buildCallbackUpdate(`qr:${ALIAS}:github.com`) as never);

      expect(mockAddAllowRuleForAlias).not.toHaveBeenCalled();

      await bot.handleUpdate(buildCallbackUpdate(`aa:${ALIAS}`) as never);
      await bot.handleUpdate(buildCallbackUpdate(`qr:${ALIAS}:github.com`) as never);

      expect(mockAddAllowRuleForAlias).toHaveBeenCalledTimes(1);
      expect(mockAddAllowRuleForAlias).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        expect.objectContaining({ id: ALIAS }),
        "github.com",
      );
    });

    it("clears an open prompt when another group admin replaces or closes its message (alc, mx, am)", async () => {
      useRealSessionStore();
      const group = { id: GROUP_CHAT, type: "supergroup" } as const;
      mockFindAliasById.mockResolvedValue({
        id: ALIAS,
        localPart: "alerts",
        fullAddress: "alerts@mail.example",
        label: "Ops",
      });
      const bot = createInitializedBot();

      // Admin A opens ale -> Admin B's queued alc replaces the message
      await bot.handleUpdate(
        buildCallbackUpdate(`ale:${ALIAS}`, group, { message_id: 10 }, 123) as never,
      );
      expect(realSession.getPending(123)?.action).toBe("alias_label");
      await bot.handleUpdate(
        buildCallbackUpdate(`alc:${ALIAS}`, group, { message_id: 10 }, 456) as never,
      );
      expect(realSession.getPending(123)).toBeUndefined();

      // Admin A opens ale -> Admin B (menu opener) closes the message with mx
      await bot.handleUpdate(
        buildCallbackUpdate(`ale:${ALIAS}`, group, { message_id: 11 }, 123) as never,
      );
      expect(realSession.getPending(123)?.action).toBe("alias_label");
      await bot.handleUpdate(
        buildCallbackUpdate("mx:456", group, { message_id: 11 }, 456) as never,
      );
      expect(realSession.getPending(123)).toBeUndefined();

      // Admin A opens aa -> Admin B's queued am replaces the message
      await bot.handleUpdate(
        buildCallbackUpdate(`aa:${ALIAS}`, group, { message_id: 12 }, 123) as never,
      );
      expect(realSession.getPending(123)?.action).toBe("allowrule");
      await bot.handleUpdate(
        buildCallbackUpdate(`am:${ALIAS}`, group, { message_id: 12 }, 456) as never,
      );
      expect(realSession.getPending(123)).toBeUndefined();
    });
  });

  describe("ap / ar / alc: alias detail buttons share the command's operations", () => {
    const ALIAS = "550e8400-e29b-41d4-a716-446655440000";
    const en = getMessages("en");
    const aliasIn = (status: string): unknown => ({
      id: ALIAS,
      status,
      fullAddress: "alerts@mail.example",
    });

    it("ap pauses an active alias and redraws the menu", async () => {
      mockFindAliasById.mockResolvedValue(aliasIn("active"));
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ap:${ALIAS}`) as never);

      expect(mockUpdateAliasStatus).toHaveBeenCalledWith(expect.anything(), ALIAS, "paused");
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(en.aliasActions.pausedToast);
      expect(mockEditAliasDetailMenu).toHaveBeenCalledWith(
        expect.anything(),
        expect.anything(),
        ALIAS,
      );
    });

    it("ap on an alias already paused writes nothing and shows the same state", async () => {
      mockFindAliasById.mockResolvedValue(aliasIn("paused"));
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ap:${ALIAS}`) as never);

      expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(en.aliasActions.pausedToast);
      expect(mockEditAliasDetailMenu).toHaveBeenCalledOnce();
    });

    it("ar resumes a paused alias and redraws the menu", async () => {
      mockFindAliasById.mockResolvedValue(aliasIn("paused"));
      mockCountAllowRulesByAliasIds.mockResolvedValue(new Map());
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`ar:${ALIAS}`) as never);

      expect(mockUpdateAliasStatus).toHaveBeenCalledWith(expect.anything(), ALIAS, "active");
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(en.aliasActions.resumedToast);
      expect(mockEditAliasDetailMenu).toHaveBeenCalledOnce();
    });

    it.each([["ap"], ["ar"], ["alc"]])(
      "%s on a missing alias toasts Alias not found and does not redraw the menu",
      async (prefix) => {
        mockFindAliasById.mockResolvedValue(null);
        mockUpdateAliasLabel.mockResolvedValue(false);
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`${prefix}:${ALIAS}`) as never);

        expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(en.common.aliasNotFoundShort);
        expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
        expect(mockEditAliasDetailMenu).not.toHaveBeenCalled();
      },
    );

    it("alc clears the label", async () => {
      mockFindAliasById.mockResolvedValue(aliasIn("active"));
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`alc:${ALIAS}`) as never);

      expect(mockUpdateAliasLabel).toHaveBeenCalledWith(expect.anything(), ALIAS, null);
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(en.label.clearedToast);
    });
  });

  describe("alias demo", () => {
    const en = getMessages("en");
    const group = { id: -200, type: "supergroup" } as const;
    const topic = { date: 1, is_topic_message: true, message_thread_id: 17 };
    const alias = {
      id: "",
      fullAddress: "alerts@demo.example",
      createdBy: 123n,
      chatId: -200n,
      status: "active",
      routingVersion: 3,
      messageThreadId: 17n,
      renderMode: "html",
    };
    beforeEach(() => {
      alias.id = randomUUID();
      mockFindAliasById.mockResolvedValue(alias);
    });
    function update(message = topic, from = 123) {
      return buildCallbackUpdate(`demo:${alias.id}:3`, group, message, from);
    }
    async function count(result: "sent" | "failed") {
      const metric = await metricsRegistry.getSingleMetricAsString(
        "email_to_telegram_alias_demo_total",
      );
      return Number(
        metric
          .split("\n")
          .find((line) => line.includes(`result="${result}"`))
          ?.split(" ")
          .pop(),
      );
    }

    it("shows one example on a double tap and leaves the current prompt alone", async () => {
      const bot = createInitializedBot();
      const before = await count("sent");
      await bot.handleUpdate(update() as never);
      await bot.handleUpdate(update() as never);
      expect(mockCanManageChat).toHaveBeenCalledWith(expect.anything(), 123, -200n, {
        fresh: true,
      });
      expect(mockReply).toHaveBeenCalledTimes(1);
      expect(mockReply).toHaveBeenCalledWith(
        expect.stringContaining(en.aliasDemo.subject),
        expect.objectContaining({ parse_mode: "HTML" }),
      );
      expect(mockAnswerCallbackQuery).toHaveBeenLastCalledWith({
        text: en.common.tooManyRequests,
        show_alert: true,
      });
      expect(await count("sent")).toBe(before + 1);
      expect(mockEditMessageText).not.toHaveBeenCalled();
      expect(mockClearPendingOnMessage).not.toHaveBeenCalled();
      expect(mockClearPending).not.toHaveBeenCalled();
    });

    it.each([
      "other admin",
      "different topic",
      "inaccessible",
      "moved",
      "paused",
      "revoked",
    ] as const)("rejects %s without sending", async (reason) => {
      const message = { ...topic };
      if (reason === "different topic") message.message_thread_id++;
      if (reason === "inaccessible") message.date = 0;
      if (reason === "moved")
        mockFindAliasById
          .mockResolvedValueOnce(alias)
          .mockResolvedValueOnce({ ...alias, routingVersion: 4 });
      if (reason === "paused") mockFindAliasById.mockResolvedValue({ ...alias, status: "paused" });
      if (reason === "revoked") mockCanManageChat.mockResolvedValue(false);
      const bot = createInitializedBot();
      await bot.handleUpdate(update(message, reason === "other admin" ? 456 : 123) as never);
      expect(mockReply).not.toHaveBeenCalled();
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith(
        expect.objectContaining({ show_alert: true }),
      );
    });

    it("uses the current privacy setting even if it changed during authorization", async () => {
      mockFindAliasById
        .mockResolvedValueOnce(alias)
        .mockResolvedValueOnce({ ...alias, privacyModeEnabled: true });
      await createInitializedBot().handleUpdate(update() as never);
      const [text, opts] = mockReply.mock.calls[0];
      expect(text).toBe(`<code>${alias.fullAddress}</code>\n\n${en.aliasDemo.privacy}`);
      expect(opts?.parse_mode).toBe("HTML");
      expect(opts?.reply_markup).toMatchObject({
        inline_keyboard: [[{ copy_text: { text: alias.fullAddress } }]],
      });
    });

    it("reports an unconfirmed send once and leaves the payload out of the warning", async () => {
      const before = await count("failed");
      mockReply.mockRejectedValueOnce(new Error(alias.fullAddress));
      await createInitializedBot().handleUpdate(update() as never);
      expect(mockReply).toHaveBeenCalledTimes(1);
      expect(mockAnswerCallbackQuery).toHaveBeenCalledWith({
        text: en.aliasDemo.failed,
        show_alert: true,
      });
      expect(mockWarn).toHaveBeenCalledWith(
        { aliasId: alias.id, code: null, errorClass: "other" },
        "alias.demo_failed",
      );
      expect(await count("failed")).toBe(before + 1);
    });

    it("a late callback answer cannot turn a sent example into a failed send", async () => {
      const sent = await count("sent");
      const failed = await count("failed");
      mockAnswerCallbackQuery.mockRejectedValueOnce(new Error("offline"));
      await expect(createInitializedBot().handleUpdate(update() as never)).rejects.toThrow(
        "offline",
      );
      expect(await count("sent")).toBe(sent + 1);
      expect(await count("failed")).toBe(failed);
      expect(mockReply).toHaveBeenCalledTimes(1);
    });
  });

  describe("si: who will send to this address", () => {
    const ALIAS = "550e8400-e29b-41d4-a716-446655440000";
    const en = getMessages("en");
    type Markup = { inline_keyboard?: Array<Array<{ text: string; callback_data: string }>> };

    beforeEach(() => {
      mockFindAliasById.mockResolvedValue({
        id: ALIAS,
        localPart: "alerts",
        fullAddress: "alerts@mail.example",
        createdBy: 123n,
      });
    });

    it.each([
      ["o", "own", en.senderIntent.ownPrompt("alerts@mail.example")],
      ["g", "gmail", en.senderIntent.gmailPrompt("alerts@mail.example")],
      ["a", "app", en.senderIntent.appPrompt("alerts@mail.example")],
    ])(
      "%s opens the %s prompt on the tapped message, full address kept",
      async (code, intent, prompt) => {
        const pickedBefore = await senderIntentCount(intent, "picked");
        const bot = createInitializedBot();

        await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:${code}`) as never);

        expect(mockSetPending).toHaveBeenCalledWith(123, {
          action: "allowrule",
          aliasId: ALIAS,
          aliasLocalPart: "alerts",
          intent,
          promptChatId: 123,
          promptMessageId: 1,
        });
        const [text, opts] = mockEditMessageText.mock.calls[0] as [
          string,
          { reply_markup?: Markup },
        ];
        expect(text).toBe(prompt);
        expect(opts.reply_markup?.inline_keyboard).toEqual([
          [{ text: en.senderIntent.backButton, callback_data: `sb:${ALIAS}` }],
        ]);
        expect(await senderIntentCount(intent, "picked")).toBe(pickedBefore + 1);
      },
    );

    it("a tap that left before the prompt on that message was answered opens nothing", async () => {
      markPromptEnded(123, 1);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:o`) as never);

      expect(mockSetPending).not.toHaveBeenCalled();
      expect(mockEditMessageText).not.toHaveBeenCalled();
    });

    it("opens nothing if the prompt ended while editMessageText was in flight", async () => {
      mockEditMessageText.mockImplementationOnce((() => {
        markPromptEnded(123, 1);
        return Promise.resolve({});
      }) as never);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:o`) as never);

      expect(mockSetPending).not.toHaveBeenCalled();
    });

    it("a double tap shows and counts the prompt once", async () => {
      mockGetPending.mockReturnValue({
        action: "allowrule",
        aliasId: ALIAS,
        intent: "own",
        promptChatId: 123,
        promptMessageId: 1,
      });
      const pickedBefore = await senderIntentCount("own", "picked");
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:o`) as never);

      expect(mockEditMessageText).not.toHaveBeenCalled();
      expect(mockSetPending).not.toHaveBeenCalled();
      expect(await senderIntentCount("own", "picked")).toBe(pickedBefore);
    });

    it("opens no prompt when the message could not be edited", async () => {
      mockEditMessageText.mockRejectedValueOnce(new Error("message to edit not found"));
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:a`) as never);

      expect(mockSetPending).not.toHaveBeenCalled();
    });

    it("an edit refused as not modified still opens the prompt", async () => {
      mockEditMessageText.mockRejectedValueOnce(
        new GrammyError(
          "edit failed",
          {
            ok: false,
            error_code: 400,
            description: "Bad Request: message is not modified",
          },
          "editMessageText",
          {},
        ),
      );
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:a`) as never);

      expect(mockSetPending).toHaveBeenCalledWith(123, expect.objectContaining({ intent: "app" }));
    });

    it("ends another member's open answer on the same message", async () => {
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:g`) as never);

      expect(mockClearPendingOnMessage).toHaveBeenCalledWith(123, 1);
      expect(mockClearPendingOnMessage.mock.invocationCallOrder[0]).toBeLessThan(
        mockSetPending.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it("in a group, the prompt says to answer with a reply", async () => {
      const bot = createInitializedBot();

      await bot.handleUpdate(
        buildCallbackUpdate(`si:${ALIAS}:a`, { id: -100123, type: "supergroup" }) as never,
      );

      const [text] = mockEditMessageText.mock.calls[0] as [string];
      expect(text).toBe(
        `${en.senderIntent.appPrompt("alerts@mail.example")}\n\n${en.common.groupReplyHint}`,
      );
    });

    it("checks the hosted account before opening a prompt", async () => {
      mockHasActiveHostedOrganization.mockResolvedValueOnce(false);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`si:${ALIAS}:o`) as never);

      expect(mockSetPending).not.toHaveBeenCalled();
      expect(mockEditMessageText).not.toHaveBeenCalled();
    });

    it("Back ends the prompt on that message and asks the question again", async () => {
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`sb:${ALIAS}`) as never);

      expect(mockClearPendingOnMessage).toHaveBeenCalledWith(123, 1);
      const [text, opts] = mockEditMessageText.mock.calls[0] as [string, { reply_markup?: Markup }];
      expect(text).toBe(en.senderIntent.question("alerts@mail.example"));
      expect(opts.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data)).toEqual([
        `sf:${ALIAS}`,
        `si:${ALIAS}:o`,
        `si:${ALIAS}:g`,
        `si:${ALIAS}:a`,
        `am:${ALIAS}`,
      ]);
    });

    it("Back tapped after the prompt was answered changes nothing", async () => {
      markPromptEnded(123, 1);
      const bot = createInitializedBot();

      await bot.handleUpdate(buildCallbackUpdate(`sb:${ALIAS}`) as never);

      expect(mockClearPendingOnMessage).not.toHaveBeenCalled();
      expect(mockEditMessageText).not.toHaveBeenCalled();
    });

    function intentPrompt(intent: string): Record<string, unknown> {
      return {
        action: "allowrule",
        aliasId: ALIAS,
        aliasLocalPart: "alerts",
        intent,
        promptChatId: DM_CHAT,
        promptMessageId: 42,
      };
    }

    it.each(["own", "gmail"])(
      "%s: a domain is not an address; the prompt stays open for another try",
      async (intent) => {
        const session = useSessionStore(intentPrompt(intent));
        const ctx = createMockCtx({ chatType: "private", text: "proton.me" });

        await handlePendingTextMessage(ctx, next);

        expect(mockSaveSenderIntent).not.toHaveBeenCalled();
        expect(mockAddAllowRuleForAlias).not.toHaveBeenCalled();
        expect(session.current()).toMatchObject({ intent, rejections: 1 });
        expect(ctx.reply).toHaveBeenCalledWith(
          `${en.senderIntent.invalidEmail}\n\n${en.allowCommand.retryHint}`,
          { parse_mode: "HTML" },
        );
      },
    );

    it("a turned-down answer in a group puts the question back instead of no buttons", async () => {
      const session = useSessionStore({ ...intentPrompt("gmail"), promptChatId: GROUP_CHAT });
      const ctx = createMockCtx({ text: "gmail.com" });
      const editText = vi.fn().mockResolvedValue({});
      (ctx.api as unknown as { editMessageText: typeof editText }).editMessageText = editText;

      await handlePendingTextMessage(ctx, next);

      expect(session.current()).toBeUndefined();
      expect(markupEdits(ctx)).toEqual([]);
      const [chatId, messageId, text, opts] = editText.mock.calls[0] as [
        number,
        number,
        string,
        { reply_markup?: Markup },
      ];
      expect([chatId, messageId, text]).toEqual([
        GROUP_CHAT,
        42,
        en.senderIntent.question("alerts@mail.example"),
      ]);
      expect(opts.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data)).toEqual([
        `sf:${ALIAS}`,
        `si:${ALIAS}:o`,
        `si:${ALIAS}:g`,
        `si:${ALIAS}:a`,
        `am:${ALIAS}`,
      ]);
      expect(ctx.reply).toHaveBeenCalledWith(en.senderIntent.invalidEmail, { parse_mode: "HTML" });
    });

    it("own: an address ends the prompt and is saved through the intent", async () => {
      const session = useSessionStore(intentPrompt("own"));
      const ctx = createMockCtx({ chatType: "private", text: " Me@Proton.me " });

      await handlePendingTextMessage(ctx, next);

      expect(session.current()).toBeUndefined();
      expect(markupEdits(ctx)).toEqual([[DM_CHAT, 42, { reply_markup: undefined }]]);
      expect(mockSaveSenderIntent).toHaveBeenCalledWith(
        ctx,
        expect.anything(),
        expect.objectContaining({ id: ALIAS }),
        "own",
        { normalized: "me@proton.me", matchType: "exact_email" },
      );
      expect(mockAddAllowRuleForAlias).not.toHaveBeenCalled();
      expect(mockSendAllowRulesMenu).not.toHaveBeenCalled();
    });

    it("an answer stopped by the rule limit puts the question back", async () => {
      useSessionStore(intentPrompt("gmail"));
      mockSaveSenderIntent.mockResolvedValueOnce(false);
      const ctx = createMockCtx({ chatType: "private", text: "me@gmail.com" });
      const editText = vi.fn().mockResolvedValue({});
      (ctx.api as unknown as { editMessageText: typeof editText }).editMessageText = editText;

      await handlePendingTextMessage(ctx, next);

      expect(editText).toHaveBeenCalledWith(
        DM_CHAT,
        42,
        en.senderIntent.question("alerts@mail.example"),
        expect.objectContaining({ parse_mode: "HTML" }),
      );
    });

    it("app: a domain is a valid answer", async () => {
      useSessionStore(intentPrompt("app"));
      const ctx = createMockCtx({ chatType: "private", text: "github.com" });

      await handlePendingTextMessage(ctx, next);

      expect(mockSaveSenderIntent).toHaveBeenCalledWith(
        ctx,
        expect.anything(),
        expect.objectContaining({ id: ALIAS }),
        "app",
        { normalized: "github.com", matchType: "domain" },
      );
    });
  });
});

describe("free text outside a prompt", () => {
  type Keyboard = { inline_keyboard: Array<Array<{ text: string; callback_data: string }>> };

  beforeEach(() => {
    vi.clearAllMocks();
    destroySessionStore();
    mockGetPending.mockReset().mockReturnValue(undefined);
    mockAnswerCallbackQuery.mockResolvedValue(true);
    mockEditMessageText.mockResolvedValue({} as never);
    mockReply.mockResolvedValue({} as never);
    mockCanManageChat.mockResolvedValue(true);
    mockHasActiveHostedOrganization.mockResolvedValue(true);
    mockFindChatById.mockResolvedValue({ id: 123n, title: "Test (DM)" });
  });

  async function send(
    text: string,
    {
      chat = { id: 123, type: "private" },
      languageCode,
      bot = createInitializedBot(),
    }: {
      chat?: { id: number; type: "private" | "group" | "supergroup" };
      languageCode?: string;
      bot?: Bot;
    } = {},
  ): Promise<void> {
    const command = /^\/\w+/.exec(text)?.[0];
    bot.api.config.use(() => Promise.resolve({ ok: true, result: true } as never));
    await bot.handleUpdate({
      update_id: 3,
      message: {
        message_id: 7,
        date: Math.floor(Date.now() / 1000),
        chat,
        from: { id: 123, is_bot: false, first_name: "Test", language_code: languageCode },
        text,
        ...(command
          ? { entities: [{ type: "bot_command", offset: 0, length: command.length }] }
          : {}),
      },
    } as never);
  }

  function sentButtons(): Array<{ text: string; callback_data: string }> {
    const options = mockReply.mock.calls[0]?.[1] as { reply_markup: Keyboard };
    return options.reply_markup.inline_keyboard.flat();
  }

  it.each(["en", "uk", "fr", "it"] as const)("in a DM answers in %s with buttons", async (l) => {
    await send("hello?", { languageCode: l });

    const messages = getMessages(l);
    expect(mockReply).toHaveBeenCalledOnce();
    expect(mockReply.mock.calls[0]?.[0]).toBe(messages.freeText.hint);
    expect(sentButtons()).toEqual([
      { text: messages.chatMenu.newEmailButton, callback_data: "cn:123" },
      { text: messages.chatMenu.listEmailsButton, callback_data: "cl:123" },
      { text: messages.freeText.allChatsButton, callback_data: "cs" },
    ]);
  });

  it("answers a burst of messages once, and the next message after it again", async () => {
    vi.useFakeTimers();
    try {
      const bot = createInitializedBot();
      for (const part of ["one", "two", "three"]) await send(part, { bot });
      expect(mockReply).toHaveBeenCalledOnce();

      vi.advanceTimersByTime(6_000);
      await send("four", { bot });
      expect(mockReply).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("every button reaches its handler", async () => {
    await send("hello?");
    const [create, list, chats] = sentButtons();
    const tap = (data: string): Promise<void> =>
      createInitializedBot().handleUpdate(buildCallbackUpdate(data) as never);

    await tap(create.callback_data);
    expect(mockPromptForEmailAliasName).toHaveBeenCalledWith(
      expect.anything(),
      123n,
      "Test (DM)",
      null,
      "edit",
    );
    await tap(list.callback_data);
    expect(mockEditAliasListMenu).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      123n,
      "Test (DM)",
    );
    mockEditMessageText.mockClear();
    mockGetAccessibleChats.mockResolvedValueOnce([]);
    await tap(chats.callback_data);
    expect(mockEditMessageText).toHaveBeenCalledWith(getMessages("en").chatMenu.noChatsEdit);
  });

  it.each(["group", "supergroup"] as const)("stays silent in a %s", async (type) => {
    await send("hello all", { chat: { id: GROUP_CHAT, type } });

    expect(mockReply).not.toHaveBeenCalled();
  });

  it("leaves commands to their handlers, and unknown ones unanswered", async () => {
    await send("/newemail");
    expect(newemailHandler).toHaveBeenCalledOnce();

    await send("/nosuchcommand");
    expect(mockReply).not.toHaveBeenCalled();
  });

  it("leaves an answer to the open prompt", async () => {
    mockCreateEmailAlias.mockResolvedValue({ kind: "created" });
    useSessionStore({ action: "newemail", chatId: 123n, chatTitle: "DM", promptChatId: 123 });

    await send("shop");

    expect(mockCreateEmailAlias).toHaveBeenCalledOnce();
    expect(mockReply).not.toHaveBeenCalled();
  });

  it("answers in the DM while a prompt is open in a group, and keeps that prompt", async () => {
    const session = useSessionStore({
      action: "newemail",
      chatId: BigInt(GROUP_CHAT),
      chatTitle: "Team",
      promptChatId: GROUP_CHAT,
    });

    await send("hello?");

    expect(mockReply).toHaveBeenCalledOnce();
    expect(session.current()).toBeDefined();
  });

  const closedPrompt = (promptChatId: number) => ({
    action: "newemail",
    chatId: 123n,
    chatTitle: "DM",
    promptChatId,
    rejections: 1,
    retryUntil: Date.now() - 1,
  });

  it("ends a prompt past its retry window, then answers in a DM", async () => {
    const session = useSessionStore(closedPrompt(123));

    await send("thanks");

    expect(session.current()).toBeUndefined();
    expect(mockCreateEmailAlias).not.toHaveBeenCalled();
    expect(mockReply).toHaveBeenCalledOnce();
    expect(mockReply.mock.calls[0]?.[0]).toBe(getMessages("en").freeText.hint);
  });

  it("ends a prompt past its retry window silently in a group", async () => {
    const session = useSessionStore(closedPrompt(GROUP_CHAT));

    await send("thanks", { chat: { id: GROUP_CHAT, type: "supergroup" } });

    expect(session.current()).toBeUndefined();
    expect(mockReply).not.toHaveBeenCalled();
  });

  it("sends nothing to a user the auth middleware stopped", async () => {
    mockAuthMiddleware.mockImplementationOnce(() => Promise.resolve());

    await send("hello?");

    expect(mockReply).not.toHaveBeenCalled();
  });
});

describe("ACCOUNT_COMMANDS", () => {
  it("lists every command registered after auth", () => {
    const command = vi.spyOn(Bot.prototype, "command");
    createBot("test-token");
    const registered = command.mock.calls.map(([name]) => name);
    command.mockRestore();

    const preAuth = ["start", "privacy", "delete_me", "export_me"];
    expect(registered.sort()).toEqual([...preAuth, ...ACCOUNT_COMMANDS].sort());
  });
});

describe("logBotError", () => {
  const notModified = new GrammyError(
    "edit failed",
    { ok: false, error_code: 400, description: "Bad Request: message is not modified" },
    "editMessageText",
    {},
  );

  it("keeps a not-modified edit out of the error level", () => {
    const log = { debug: vi.fn(), error: vi.fn() };
    logBotError(log as never, { error: notModified, ctx: { update: {} } });
    expect(log.error).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledTimes(1);
  });

  it("logs any other failure as an error", () => {
    const log = { debug: vi.fn(), error: vi.fn() };
    logBotError(log as never, { error: new Error("boom"), ctx: { update: { update_id: 1 } } });
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ update: { update_id: 1 } }),
      "Bot error",
    );
  });
});
