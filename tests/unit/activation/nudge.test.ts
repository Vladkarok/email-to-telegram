import { beforeEach, describe, expect, it, vi } from "vitest";
import { GrammyError, type Api } from "grammy";
import { getMessages } from "../../../src/i18n/index.js";

const mockFindCandidates = vi.fn();
const mockClaim = vi.fn();
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  findActivationNudgeCandidates: (...args: unknown[]): unknown => mockFindCandidates(...args),
  claimActivationNudge: (...args: unknown[]): unknown => mockClaim(...args),
}));
const mockIsHostedMode = vi.fn(() => true);
vi.mock("../../../src/hostedMode.js", () => ({
  isHostedMode: (): boolean => mockIsHostedMode(),
}));
const mockFindChatById = vi.fn();
vi.mock("../../../src/db/repos/chats.js", () => ({
  findChatById: (...args: unknown[]): unknown => mockFindChatById(...args),
}));
const mockCanManageAlias = vi.fn();
vi.mock("../../../src/telegram/authorization.js", () => ({
  canManageAlias: (...args: unknown[]): unknown => mockCanManageAlias(...args),
}));
vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => ({ error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() }),
}));

const { runActivationNudges } = await import("../../../src/activation/nudge.js");
const { metricsRegistry } = await import("../../../src/observability/metrics.js");

const ALIAS = "550e8400-e29b-41d4-a716-446655440000";
const db = {} as never;

function candidate(overrides: Record<string, unknown> = {}) {
  return {
    userId: 42n,
    locale: "en",
    aliasId: ALIAS,
    fullAddress: "inbox@mail.example",
    chatId: 42n,
    ruleCount: 0,
    ...overrides,
  };
}

function fakeApi() {
  const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
  return { api: { sendMessage } as unknown as Api, sendMessage };
}

type Sent = [
  string,
  string,
  { reply_markup: { inline_keyboard: Array<Array<{ callback_data: string }>> } },
];

function callbacks(call: Sent): string[] {
  return call[2].reply_markup.inline_keyboard.flat().map((b) => b.callback_data);
}

async function nudgeCount(result: string, rules: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_activation_nudges_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`result="${result}"`) && l.includes(`rules="${rules}"`));
  return Number(line?.split(" ").pop() ?? 0);
}

function forbidden(): GrammyError {
  return new GrammyError(
    "send failed",
    { ok: false, error_code: 403, description: "Forbidden: bot was blocked by the user" },
    "sendMessage",
    {},
  );
}

describe("runActivationNudges", () => {
  const en = getMessages("en");

  beforeEach(() => {
    vi.clearAllMocks();
    mockIsHostedMode.mockReturnValue(true);
    mockClaim.mockResolvedValue(true);
    mockCanManageAlias.mockResolvedValue(true);
    mockFindCandidates.mockResolvedValue([]);
  });

  it("does nothing outside hosted mode or without a bot API", async () => {
    mockIsHostedMode.mockReturnValue(false);
    await runActivationNudges(db, fakeApi().api);
    mockIsHostedMode.mockReturnValue(true);
    await runActivationNudges(db, null);

    expect(mockFindCandidates).not.toHaveBeenCalled();
  });

  it("no rule yet: asks who will send to it, in the user's DM", async () => {
    mockFindCandidates.mockResolvedValue([candidate()]);
    const before = await nudgeCount("sent", "none");
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    const call = sendMessage.mock.calls[0] as Sent;
    expect(call[0]).toBe("42");
    expect(call[2]).toMatchObject({ parse_mode: "HTML" });
    expect(mockClaim).toHaveBeenCalledWith(db, 42n, ALIAS);
    expect(call[1]).toBe(en.activationNudge.noRules("inbox@mail.example"));
    expect(callbacks(call)).toEqual([
      `si:${ALIAS}:o`,
      `si:${ALIAS}:g`,
      `si:${ALIAS}:a`,
      `am:${ALIAS}`,
    ]);
    expect(await nudgeCount("sent", "none")).toBe(before + 1);
  });

  it("with a rule: asks for a test and names the group the alias delivers to", async () => {
    mockFindCandidates.mockResolvedValue([
      candidate({ ruleCount: 2, chatId: -100n, locale: "uk" }),
    ]);
    mockFindChatById.mockResolvedValue({ id: -100n, title: "Ops & co" });
    const before = await nudgeCount("sent", "some");
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    const call = sendMessage.mock.calls[0] as Sent;
    expect(call[1]).toBe(
      getMessages("uk").activationNudge.withRules("inbox@mail.example", "<b>Ops &amp; co</b>"),
    );
    expect(callbacks(call)).toEqual([`rl:${ALIAS}`, `aa:${ALIAS}`, `am:${ALIAS}`]);
    expect(await nudgeCount("sent", "some")).toBe(before + 1);
  });

  it("an alias delivering to the DM says this chat", async () => {
    mockFindCandidates.mockResolvedValue([candidate({ ruleCount: 1 })]);
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    expect((sendMessage.mock.calls[0] as Sent)[1]).toBe(
      en.activationNudge.withRules("inbox@mail.example", en.senderIntent.thisChat),
    );
    expect(mockFindChatById).not.toHaveBeenCalled();
  });

  it("an unknown group title is not called this chat", async () => {
    mockFindCandidates.mockResolvedValue([candidate({ ruleCount: 1, chatId: -100n })]);
    mockFindChatById.mockResolvedValue(null);
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    expect((sendMessage.mock.calls[0] as Sent)[1]).toBe(
      en.activationNudge.withRules("inbox@mail.example", en.senderIntent.aliasChat),
    );
  });

  it("skips, without claiming, a user who can no longer manage the alias", async () => {
    mockFindCandidates.mockResolvedValue([candidate()]);
    mockCanManageAlias.mockResolvedValue(false);
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    expect(mockCanManageAlias).toHaveBeenCalledWith(db, api, 42, ALIAS, { fresh: true });
    expect(mockClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends nothing to a user another run claimed first", async () => {
    mockFindCandidates.mockResolvedValue([candidate()]);
    mockClaim.mockResolvedValue(false);
    const { api, sendMessage } = fakeApi();

    await runActivationNudges(db, api);

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("counts a blocked bot and other failures, and goes on to the next user", async () => {
    mockFindCandidates.mockResolvedValue([
      candidate({ userId: 1n }),
      candidate({ userId: 2n }),
      candidate({ userId: 3n }),
    ]);
    const blockedBefore = await nudgeCount("blocked", "none");
    const failedBefore = await nudgeCount("failed", "none");
    const { api, sendMessage } = fakeApi();
    sendMessage.mockRejectedValueOnce(forbidden()).mockRejectedValueOnce(new Error("timeout"));

    await runActivationNudges(db, api);

    expect(sendMessage).toHaveBeenCalledTimes(3);
    expect(mockClaim.mock.calls.map((c): unknown => c[1])).toEqual([1n, 2n, 3n]);
    expect(await nudgeCount("blocked", "none")).toBe(blockedBefore + 1);
    expect(await nudgeCount("failed", "none")).toBe(failedBefore + 1);
  });
});
