import { describe, it, expect, vi, beforeEach } from "vitest";
import { GrammyError } from "grammy";
import { createMockCtx } from "../../../helpers/mockContext.js";

type SendMessageMock = ReturnType<typeof vi.fn>;
const sendMessageOf = (ctx: { api: unknown }): SendMessageMock =>
  (ctx.api as { sendMessage: SendMessageMock }).sendMessage;

const mockFindAliasById = vi.fn();
vi.mock("../../../../src/db/repos/aliases.js", () => ({
  findAliasById: (...args: unknown[]): unknown => mockFindAliasById(...args),
}));

const mockMoveAliasWithCas = vi.fn();
vi.mock("../../../../src/db/repos/aliasRouting.js", () => ({
  moveAliasWithCas: (...args: unknown[]): unknown => mockMoveAliasWithCas(...args),
}));

const mockFindChatById = vi.fn();
vi.mock("../../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));

const mockGetAccessibleChats = vi.fn();
const mockCanManageAlias = vi.fn();
vi.mock("../../../../src/telegram/authorization.js", () => ({
  getAccessibleChats: (...args: unknown[]): unknown => mockGetAccessibleChats(...args),
  canManageAlias: (...args: unknown[]): unknown => mockCanManageAlias(...args),
}));

const mockCanActorUseMoveTarget = vi.fn();
vi.mock("../../../../src/telegram/moveTarget.js", () => ({
  canActorUseMoveTarget: (...args: unknown[]): unknown => mockCanActorUseMoveTarget(...args),
}));

// The move runs inside the TARGET chat's migration lock; pass the same handle
// through so the repo call still sees the test's db stub.
const mockWithChatMigrationLock = vi.fn(
  async (dbHandle: unknown, _chatId: bigint, work: (tx: unknown) => Promise<unknown>) =>
    work(dbHandle),
);
vi.mock("../../../../src/telegram/chatMigration.js", () => ({
  withChatMigrationLock: (...args: unknown[]): unknown =>
    mockWithChatMigrationLock(...(args as Parameters<typeof mockWithChatMigrationLock>)),
}));

vi.mock("../../../../src/utils/logger.js", () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

const { editMovePickerMenu, editMoveConfirmMenu, executeAliasMove } =
  await import("../../../../src/telegram/menu/moveMenu.js");

const ALIAS_ID = "550e8400-e29b-41d4-a716-446655440000";
const alias = {
  id: ALIAS_ID,
  fullAddress: "alerts@example.com",
  chatId: -100n,
  messageThreadId: null as bigint | null,
  createdBy: 7n,
  routingVersion: 3,
  status: "active",
};

const db = {} as never;

describe("editMovePickerMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindAliasById.mockResolvedValue(alias);
    mockGetAccessibleChats.mockResolvedValue([]);
  });

  function dmCtx(): ReturnType<typeof createMockCtx> {
    const ctx = createMockCtx({ chatType: "private" });
    // createMockCtx keys the chat id off the group by default; a real DM has
    // chat.id === from.id.
    (ctx.chat as { id: number }).id = ctx.from!.id;
    return ctx;
  }

  function pickerTargets(opts: unknown): { text: string; callback_data: string }[] {
    return (
      opts as { reply_markup: { inline_keyboard: { text: string; callback_data: string }[][] } }
    ).reply_markup.inline_keyboard
      .flat()
      .filter((b) => b.callback_data.startsWith("mt:"));
  }

  it("lists other manageable chats and carries the routing version", async () => {
    mockGetAccessibleChats.mockResolvedValue([
      { id: -100n, title: "Current", type: "supergroup" },
      { id: -200n, title: "Other Group", type: "supergroup" },
      { id: -300n, title: "News", type: "channel" },
    ]);
    const ctx = dmCtx();

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [, opts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    const buttons = pickerTargets(opts);
    const targets = buttons.map((b) => b.callback_data);

    // The alias's current chat is never offered as a target.
    expect(targets.some((d) => d.includes(":-100:"))).toBe(false);
    expect(targets).toContain(`mt:${ALIAS_ID}:-200:3`);
    // Channels are offered, with their own icon.
    expect(targets).toContain(`mt:${ALIAS_ID}:-300:3`);
    expect(buttons.find((b) => b.callback_data === `mt:${ALIAS_ID}:-300:3`)?.text).toContain("📢");
  });

  it("offers the actor's own DM when browsing FROM that DM", async () => {
    const ctx = dmCtx();

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [, opts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    const targets = pickerTargets(opts).map((b) => b.callback_data);
    expect(targets).toContain(`mt:${ALIAS_ID}:${ctx.from!.id}:3`);
  });

  it("from a group, sends the chat list to the DM and keeps it out of the group", async () => {
    mockGetAccessibleChats.mockResolvedValue([
      { id: -200n, title: "Secret Family Chat", type: "supergroup" },
    ]);
    const ctx = createMockCtx({});
    const actorId = ctx.from!.id;

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [dmChatId, dmText, dmOpts] = sendMessageOf(ctx).mock.calls[0] as [
      number,
      string,
      unknown,
    ];
    expect(dmChatId).toBe(actorId);
    expect(dmText).toContain("alerts@example.com");
    const dmTargets = pickerTargets(dmOpts);
    expect(dmTargets.some((b) => b.text.includes("Secret Family Chat"))).toBe(true);
    // The DM can prove itself live once the user taps there.
    expect(dmTargets.map((b) => b.callback_data)).toContain(`mt:${ALIAS_ID}:${actorId}:3`);

    const [groupText, groupOpts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    expect(groupText).not.toContain("Secret Family Chat");
    expect(groupText).toContain("private chat");
    expect(pickerTargets(groupOpts)).toEqual([]);
  });

  it("from a group, explains how to move when the DM cannot be reached", async () => {
    mockGetAccessibleChats.mockResolvedValue([
      { id: -200n, title: "Secret Family Chat", type: "supergroup" },
    ]);
    const ctx = createMockCtx({});
    sendMessageOf(ctx).mockRejectedValueOnce(
      new GrammyError(
        "Forbidden",
        { ok: false, error_code: 403, description: "Forbidden: bot can't initiate conversation" },
        "sendMessage",
        {},
      ),
    );
    (ctx as unknown as { me: { username: string } }).me = { username: "etg_bot" };

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [groupText, groupOpts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    expect(groupText).not.toContain("Secret Family Chat");
    expect(groupText).toContain("@etg_bot");
    expect(groupText).toContain("Move");
    expect(pickerTargets(groupOpts)).toEqual([]);
  });

  it("from a group, lets other send errors surface instead of blaming the user", async () => {
    const ctx = createMockCtx({});
    sendMessageOf(ctx).mockRejectedValueOnce(new Error("socket hang up"));

    await expect(editMovePickerMenu(ctx, db, ALIAS_ID)).rejects.toThrow("socket hang up");
    expect(ctx.editMessageText).not.toHaveBeenCalled();
  });

  it("offers one own-DM button when the DM is already an accessible chat", async () => {
    const ctx = dmCtx();
    const actorId = BigInt(ctx.from!.id);
    mockGetAccessibleChats.mockResolvedValue([{ id: actorId, title: "Arv", type: "private" }]);

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [text, opts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    const dmButtons = pickerTargets(opts).filter((b) => b.callback_data.includes(`:${actorId}:`));
    expect(dmButtons).toHaveLength(1);
    expect(text).toContain("Pick where");
  });

  it("says there is nowhere to move when the alias already lives in the only chat, the DM", async () => {
    const ctx = dmCtx();
    const actorId = BigInt(ctx.from!.id);
    mockFindAliasById.mockResolvedValue({ ...alias, chatId: actorId });
    mockGetAccessibleChats.mockResolvedValue([{ id: actorId, title: "Arv", type: "private" }]);

    await editMovePickerMenu(ctx, db, ALIAS_ID);

    const [text, opts] = ctx.editMessageText.mock.calls[0] as [string, unknown];
    expect(pickerTargets(opts)).toEqual([]);
    expect(text).toContain("No other chats");
  });
});

describe("editMoveConfirmMenu", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindAliasById.mockResolvedValue(alias);
    mockFindChatById.mockResolvedValue({ id: -200n, title: "Other Group", type: "supergroup" });
  });

  it("builds a confirm button that carries alias, target and version", async () => {
    const ctx = createMockCtx({});

    await editMoveConfirmMenu(ctx, db, ALIAS_ID, -200n, 3);

    const [text, opts] = ctx.editMessageText.mock.calls[0] as [
      string,
      { reply_markup: { inline_keyboard: { callback_data: string }[][] } },
    ];
    expect(text).toContain("Other Group");
    const data = opts.reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
    expect(data).toContain(`mc:${ALIAS_ID}:-200:3`);
  });
});

describe("executeAliasMove", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindAliasById.mockResolvedValue(alias);
    mockFindChatById.mockResolvedValue({ id: -200n, title: "Other Group", type: "supergroup" });
    mockCanManageAlias.mockResolvedValue(true);
    mockCanActorUseMoveTarget.mockResolvedValue({ ok: true });
    mockMoveAliasWithCas.mockResolvedValue({ ok: true, alias: { ...alias, chatId: -200n } });
    mockWithChatMigrationLock.mockImplementation(
      async (dbHandle: unknown, _chatId: bigint, work: (tx: unknown) => Promise<unknown>) =>
        work(dbHandle),
    );
  });

  it("holds the TARGET chat's migration lock across the move", async () => {
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockWithChatMigrationLock).toHaveBeenCalledWith(db, -200n, expect.any(Function));
  });

  it("refuses to land on a target the migration already deactivated", async () => {
    mockFindChatById.mockResolvedValue({
      id: -200n,
      title: "Gone",
      type: "supergroup",
      isActive: false,
    });
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockMoveAliasWithCas).not.toHaveBeenCalled();
  });

  it("re-checks the source alias FRESH before mutating", async () => {
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockCanManageAlias).toHaveBeenCalledWith(db, ctx.api, ctx.from!.id, ALIAS_ID, {
      fresh: true,
    });
  });

  it("passes the authorized version and pre-move route to the CAS move", async () => {
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockMoveAliasWithCas).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        aliasId: ALIAS_ID,
        expectedVersion: 3,
        newChatId: -200n,
        oldChatId: -100n,
        oldThreadId: null,
        aliasOwnerId: 7n,
        authzPath: "admin",
      }),
    );
    expect(ctx.editMessageText).toHaveBeenCalledWith(
      expect.stringContaining("Other Group"),
      expect.anything(),
    );
  });

  it("teaches how to set a topic when the target is a supergroup", async () => {
    // Default mockFindChatById already returns a supergroup.
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    const [text] = ctx.editMessageText.mock.calls[0] as [string];
    expect(text).toContain("Other Group");
    expect(text).toMatch(/topic/i);
    expect(text).toContain("/listemail");
  });

  it("does not add the topic hint when the target is a plain group", async () => {
    mockFindChatById.mockResolvedValue({ id: -200n, title: "Plain Group", type: "group" });
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    const [text] = ctx.editMessageText.mock.calls[0] as [string];
    expect(text).toContain("Plain Group");
    expect(text).not.toContain("/listemail");
  });

  it("denies when the mover lost access to the source alias", async () => {
    mockCanManageAlias.mockResolvedValue(false);
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockMoveAliasWithCas).not.toHaveBeenCalled();
  });

  it("explains the denial and mutates nothing when the target rejects", async () => {
    mockCanActorUseMoveTarget.mockResolvedValue({ ok: false, reason: "cannot_post" });
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(mockMoveAliasWithCas).not.toHaveBeenCalled();
    expect(ctx.editMessageText).toHaveBeenCalledWith(
      expect.stringContaining("cannot post"),
      expect.anything(),
    );
  });

  it("treats the actor's own id as a private target and passes the interaction chat", async () => {
    mockFindChatById.mockResolvedValue(null);
    const ctx = createMockCtx({ chatType: "private" });
    (ctx.chat as { id: number }).id = ctx.from!.id;

    await executeAliasMove(ctx, db, ALIAS_ID, BigInt(ctx.from!.id), 3);

    // interactionChatId is what lets the predicate accept an own-DM target.
    expect(mockCanActorUseMoveTarget).toHaveBeenCalledWith(
      ctx.api,
      expect.objectContaining({
        chatType: "private",
        actorId: ctx.from!.id,
        interactionChatId: BigInt(ctx.from!.id),
      }),
    );
  });

  it("reports a version conflict instead of claiming success", async () => {
    mockMoveAliasWithCas.mockResolvedValue({ ok: false, reason: "version_conflict" });
    const ctx = createMockCtx({});

    await executeAliasMove(ctx, db, ALIAS_ID, -200n, 3);

    expect(ctx.editMessageText).toHaveBeenCalledWith(
      expect.stringContaining("changed"),
      expect.anything(),
    );
  });
});
