import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import type { SenderAuthResult } from "../../../src/email/authenticateSender.js";
import type {
  ActivationGateRow,
  ActivationRevalidationRow,
} from "../../../src/db/repos/aliasActivation.js";

vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
vi.mock("../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));
vi.mock("../../../src/telegram/api.js", () => ({ getApi: vi.fn(() => null) }));

const mockReadGate = vi.fn();
const mockClaim = vi.fn();
const mockSetDomain = vi.fn();
const mockRevalidate = vi.fn();
const mockAck = vi.fn();
const mockWorkingClaim = vi.fn();
vi.mock("../../../src/db/repos/aliasActivation.js", () => ({
  readActivationGate: (...args: unknown[]): unknown => mockReadGate(...args),
  claimActivationNotice: (...args: unknown[]): unknown => mockClaim(...args),
  claimWorkingAliasNotice: (...args: unknown[]): unknown => mockWorkingClaim(...args),
  setActivationDomain: (...args: unknown[]): unknown => mockSetDomain(...args),
  readActivationRevalidation: (...args: unknown[]): unknown => mockRevalidate(...args),
  recordActivationNoticeSent: (...args: unknown[]): unknown => mockAck(...args),
}));
const mockTransactionBounds = vi.fn();
/** Runs while a transaction "waits" for its pool client, before its work starts. */
const checkout = { wait: (): Promise<void> => Promise.resolve() };
vi.mock("../../../src/activation/transaction.js", () => ({
  withBoundedTransaction: async (
    db: unknown,
    bounds: unknown,
    work: (tx: unknown) => Promise<unknown>,
  ) => {
    mockTransactionBounds(bounds);
    await checkout.wait();
    return work(db);
  },
}));

const {
  buildActivationNotice,
  buildRejectionNotice,
  senderDomainHash,
  isWorkingAliasRejection,
  createNoticeRunner,
  generateActivationToken,
  isStillEligible,
  oneTapDomainFor,
  passesActivationGate,
  usableFromDomain,
  admitPreflightNoRules,
  admitRawSenderRejection,
  setActivationNoticeQueue,
  getActivationNoticeQueue,
  shutdownActivationNotices,
} = await import("../../../src/activation/notice.js");
const { ActivationNoticeQueue } = await import("../../../src/activation/noticeQueue.js");
const { NOTICE_BOUNDS } = await import("../../../src/activation/bounds.js");
const { CB_ACTIVATION_ALLOW, CB_ACTIVATION_RULES, CB_FIRST_MAIL_OPEN, CB_REJECTION_NOTICES_MUTE } =
  await import("../../../src/telegram/callbacks.js");
const { getMessages } = await import("../../../src/i18n/index.js");
const { metricsRegistry, resetMetricsForTests } =
  await import("../../../src/observability/metrics.js");

const ALIAS_ID = "11111111-1111-4111-8111-111111111111";
const TOKEN = "AbCdEfGhIjKlMnOpQrSt_-";
const OWNER = 42n;

function gateRow(overrides: Partial<ActivationGateRow> = {}): ActivationGateRow {
  return {
    aliasId: ALIAS_ID,
    status: "active",
    ownerId: OWNER,
    chatId: OWNER,
    routingVersion: 3,
    recentlyCreated: true,
    working: false,
    ownerNeverAccepted: false,
    // Off here: the rejected-sender notice of a working alias has its own tests below.
    rejectionNoticesEnabled: false,
    ...overrides,
  };
}

function revalidation(
  overrides: Partial<ActivationRevalidationRow> = {},
): ActivationRevalidationRow {
  return {
    status: "active",
    ownerId: OWNER,
    chatId: OWNER,
    routingVersion: 3,
    fullAddress: "inbox@mail.example.com",
    ownerLocale: "en",
    token: TOKEN,
    domain: null,
    working: false,
    rejectionNoticesEnabled: false,
    ...overrides,
  };
}

function pass(domain = "github.com"): SenderAuthResult {
  return {
    headerFromEmail: `noreply@${domain}`,
    headerFromDomain: domain,
    dkimPassDomains: [domain],
    dmarcPass: true,
    authenticatedDomains: [domain],
    status: "pass",
    reason: "authenticated",
  };
}

interface Sent {
  chatId: string;
  text: string;
  buttons: Array<{ text: string; callback_data: string }>;
  options: Record<string, unknown>;
  signal: unknown;
}

function makeApi(impl?: () => Promise<unknown>) {
  const sent: Sent[] = [];
  const sendMessage = vi.fn(
    async (chatId: string, text: string, options: Record<string, unknown>, signal: unknown) => {
      if (impl) await impl();
      const markup = options["reply_markup"] as {
        inline_keyboard: Array<Array<{ text: string; callback_data: string }>>;
      };
      sent.push({ chatId, text, buttons: markup.inline_keyboard.flat(), options, signal });
      return { message_id: 1 };
    },
  );
  return { api: { sendMessage } as unknown as Api, sendMessage, sent };
}

async function run(
  request: Parameters<InstanceType<typeof ActivationNoticeQueue>["admit"]>[0],
  opts: {
    api?: Api | null;
    authenticate?: (raw: Buffer, envelopeFrom: string | null) => Promise<SenderAuthResult>;
    bounds?: Partial<typeof NOTICE_BOUNDS>;
    now?: () => number;
  } = {},
) {
  const bounds = { ...NOTICE_BOUNDS, ...opts.bounds };
  const runner = createNoticeRunner({
    getDb: () => ({}) as never,
    getApi: () => (opts.api === undefined ? null : opts.api),
    authenticate: opts.authenticate ?? (() => Promise.resolve(pass())),
    generateToken: () => TOKEN,
    bounds,
  });
  const queue = new ActivationNoticeQueue(runner, bounds, opts.now);
  current.queue = queue;
  queue.admit(request);
  await queue.whenIdle();
}

/** The queue `run()` is driving, so a mock can shut it down mid-job. */
const current: { queue: InstanceType<typeof ActivationNoticeQueue> | null } = { queue: null };

/** Begins shutdown without waiting: the signal fires synchronously. */
function beginShutdown(): void {
  void current.queue!.shutdown(10);
}

function rawRequest(overrides: Record<string, unknown> = {}) {
  return {
    stage: "raw" as const,
    aliasId: ALIAS_ID,
    headerFromDomain: "github.com",
    envelopeFrom: "bounce@github.com",
    rawMime: Buffer.from("From: noreply@github.com\r\n\r\nbody"),
    ...overrides,
  };
}

async function noticeCount(stage: string, result: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_activation_notices_total",
  );
  const line = text
    .split("\n")
    .find((l) => l.includes(`stage="${stage}"`) && l.includes(`result="${result}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

describe("policy", () => {
  it("gate: active, not working, and new or owned by someone who never had mail accepted", () => {
    expect(passesActivationGate(gateRow())).toBe(true);
    expect(
      passesActivationGate(gateRow({ recentlyCreated: false, ownerNeverAccepted: true })),
    ).toBe(true);
    expect(passesActivationGate(gateRow({ recentlyCreated: false }))).toBe(false);
    expect(passesActivationGate(gateRow({ working: true }))).toBe(false);
    expect(passesActivationGate(gateRow({ status: "paused" }))).toBe(false);
    expect(passesActivationGate(gateRow({ status: "deleted", ownerNeverAccepted: true }))).toBe(
      false,
    );
  });

  it("usable From domain: a valid ASCII domain, lowercased", () => {
    expect(usableFromDomain("GitHub.COM")).toBe("github.com");
    expect(usableFromDomain("mail.github.com")).toBe("mail.github.com");
    expect(usableFromDomain("localhost")).toBeNull();
    expect(usableFromDomain("bücher.de")).toBeNull();
    expect(usableFromDomain("a@b.com")).toBeNull();
    expect(usableFromDomain("")).toBeNull();
    expect(usableFromDomain(null)).toBeNull();
    expect(usableFromDomain(`${"a".repeat(250)}.com`)).toBeNull();
  });

  it("one-tap only on an authenticated pass of exactly the header From domain", () => {
    expect(oneTapDomainFor(pass(), "github.com")).toBe("github.com");
    expect(oneTapDomainFor(pass(), "GitHub.com")).toBe("github.com");
    expect(oneTapDomainFor({ ...pass(), status: "fail" }, "github.com")).toBeNull();
    expect(oneTapDomainFor({ ...pass(), status: "temperror" }, "github.com")).toBeNull();
    expect(oneTapDomainFor({ ...pass(), authenticatedDomains: [] }, "github.com")).toBeNull();
    expect(
      oneTapDomainFor({ ...pass(), authenticatedDomains: ["example.org"] }, "github.com"),
    ).toBeNull();
    expect(oneTapDomainFor(pass("example.org"), "github.com")).toBeNull();
  });

  it("never offers the domain of a public mailbox provider", () => {
    expect(oneTapDomainFor(pass("gmail.com"), "gmail.com")).toBeNull();
  });

  it("revalidation: same alias state, same token, still not working", () => {
    const claim = { token: TOKEN, gate: gateRow() };
    expect(isStillEligible(revalidation(), claim)).toBe(true);
    expect(isStillEligible(null, claim)).toBe(false);
    expect(isStillEligible(revalidation({ status: "paused" }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ ownerId: 43n }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ chatId: -100n }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ routingVersion: 4 }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ token: null }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ token: "other" }), claim)).toBe(false);
    expect(isStillEligible(revalidation({ working: true }), claim)).toBe(false);
  });

  it("tokens are 22 base64url characters and the button data fits 64 bytes", () => {
    const token = generateActivationToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    const data = CB_ACTIVATION_ALLOW.build(ALIAS_ID, token);
    expect(Buffer.byteLength(data)).toBe(62);
    expect(CB_ACTIVATION_ALLOW.pattern.exec(data)?.slice(1)).toEqual([ALIAS_ID, token]);
    expect(CB_ACTIVATION_ALLOW.pattern.test(`rn:${ALIAS_ID}:${token}:x`)).toBe(false);
  });
});

describe("copy", () => {
  const en = getMessages("en");

  it("scenario 1: domain, From-line hint, one-tap and allow-rules buttons", () => {
    const notice = buildActivationNotice(en, {
      stage: "raw",
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "github.com",
      oneTap: { domain: "github.com", token: TOKEN },
    });
    expect(notice.text).toBe(
      "Mail to <code>inbox@mail.example.com</code> from <code>github.com</code> bounced: no allow rule matches it. A rule matches the address in the email's From line.",
    );
    expect(notice.keyboard.inline_keyboard).toEqual([
      [{ text: "Allow github.com", callback_data: CB_ACTIVATION_ALLOW.build(ALIAS_ID, TOKEN) }],
      [{ text: "📋 Allow Rules", callback_data: CB_ACTIVATION_RULES.build(ALIAS_ID) }],
    ]);
  });

  it("scenario 2: same text without the one-tap", () => {
    const notice = buildActivationNotice(en, {
      stage: "raw",
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "github.com",
      oneTap: null,
    });
    expect(notice.text).toContain("from <code>github.com</code> bounced");
    expect(notice.keyboard.inline_keyboard).toEqual([
      [{ text: "📋 Allow Rules", callback_data: CB_ACTIVATION_RULES.build(ALIAS_ID) }],
    ]);
  });

  it("scenario 3: no usable From", () => {
    const notice = buildActivationNotice(en, {
      stage: "raw",
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: null,
      oneTap: null,
    });
    expect(notice.text).toBe(
      "Mail to <code>inbox@mail.example.com</code> bounced: no allow rule matches its sender.",
    );
  });

  it("scenario 4: preflight, no rules", () => {
    const notice = buildActivationNotice(en, {
      stage: "preflight",
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "ignored.example",
      oneTap: null,
    });
    expect(notice.text).toBe(
      "Mail to <code>inbox@mail.example.com</code> bounced: this alias has no allow rules yet.",
    );
    expect(notice.keyboard.inline_keyboard.flat().map((b) => b.text)).toEqual([
      en.firstMail.acceptButton,
      "📋 Allow Rules",
    ]);
  });

  it("a sender at a public mailbox provider: accept the first mail instead of the one-tap", () => {
    const input = {
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "gmail.com",
      oneTap: null,
    };
    const accept = [
      { text: en.firstMail.acceptButton, callback_data: CB_FIRST_MAIL_OPEN.build(ALIAS_ID) },
    ];
    expect(
      buildActivationNotice(en, { ...input, stage: "raw" }).keyboard.inline_keyboard[0],
    ).toEqual(accept);
    expect(buildRejectionNotice(en, input).keyboard.inline_keyboard[0]).toEqual(accept);
  });

  it("escapes the address and the domain", () => {
    const notice = buildActivationNotice(en, {
      stage: "raw",
      aliasId: ALIAS_ID,
      address: "a<b>@x",
      fromDomain: "x<y>",
      oneTap: null,
    });
    expect(notice.text).toContain("<code>a&lt;b&gt;@x</code>");
    expect(notice.text).toContain("from <code>x&lt;y&gt;</code> bounced");
  });

  it("has every string in all four locales, without decorative emoji", () => {
    for (const locale of ["en", "uk", "fr", "it"] as const) {
      const m = getMessages(locale).activationNotice;
      const strings = [
        m.bouncedFromDomain("a@b.c", "d.e"),
        m.bouncedNoSender("a@b.c"),
        m.bouncedNoRules("a@b.c"),
        m.allowDomainButton("d.e"),
        m.added("a@b.c", "d.e"),
        m.alreadyAllowed("a@b.c", "d.e"),
        m.expired,
        m.ruleLimit("a@b.c", "d.e", 10),
        m.addFailed("a@b.c", "d.e"),
        m.tryAgainToast,
      ];
      for (const text of strings) {
        expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      }
      // In <code> so Telegram does not turn the domain into a link.
      for (const text of [
        m.bouncedFromDomain("a@b.c", "d.e"),
        m.added("a@b.c", "d.e"),
        m.alreadyAllowed("a@b.c", "d.e"),
        m.ruleLimit("a@b.c", "d.e", 10),
        m.addFailed("a@b.c", "d.e"),
      ]) {
        expect(text).toContain("<code>d.e</code>");
        expect(text.replaceAll("<code>d.e</code>", "")).not.toContain("d.e");
      }
    }
  });
});

describe("runner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMetricsForTests();
    mockReadGate.mockResolvedValue(gateRow());
    mockClaim.mockResolvedValue(true);
    mockSetDomain.mockResolvedValue(true);
    mockRevalidate.mockResolvedValue(revalidation({ domain: "github.com" }));
    mockAck.mockResolvedValue(undefined);
    checkout.wait = () => Promise.resolve();
  });

  it("sends to the owner's private chat when the alias routes to a group", async () => {
    const group = -1001234567890n;
    const { api, sent } = makeApi();
    mockReadGate.mockResolvedValue(gateRow({ chatId: group }));
    mockRevalidate.mockResolvedValue(revalidation({ chatId: group, domain: "github.com" }));
    await run(rawRequest(), { api });
    expect(mockClaim).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ chatId: group }),
    );
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe(OWNER.toString());
  });

  it("does nothing when shutdown begins while the claim waits for a pool client", async () => {
    const { api, sendMessage } = makeApi();
    checkout.wait = () => {
      beginShutdown();
      return Promise.resolve();
    };
    await run(rawRequest(), { api });
    expect(mockReadGate).not.toHaveBeenCalled();
    expect(mockClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "dropped")).toBe(1);
  });

  it("spends no claim when shutdown begins between the gate and the claim", async () => {
    const { api, sendMessage } = makeApi();
    mockReadGate.mockImplementation(() => {
      beginShutdown();
      return Promise.resolve(gateRow());
    });
    await run(rawRequest(), { api });
    expect(mockReadGate).toHaveBeenCalledTimes(1);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "dropped")).toBe(1);
    expect(await noticeCount("raw", "failed")).toBe(0);
  });

  it("stops at any later phase's pool checkout, too", async () => {
    const { api, sendMessage } = makeApi();
    let transactions = 0;
    checkout.wait = () => {
      // The second transaction is the domain write after authentication.
      if (++transactions === 2) beginShutdown();
      return Promise.resolve();
    };
    await run(rawRequest(), { api });
    expect(mockClaim).toHaveBeenCalledTimes(1);
    expect(mockSetDomain).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "dropped")).toBe(1);
  });

  it("a send that succeeds after shutdown began counts as sent, without the acknowledgement", async () => {
    const { api, sent } = makeApi(() => {
      beginShutdown();
      return Promise.resolve();
    });
    await run(rawRequest(), { api });
    expect(sent).toHaveLength(1);
    expect(mockAck).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "sent")).toBe(1);
  });

  it("a send that succeeds after the deadline counts as sent, without the acknowledgement", async () => {
    // A controlled clock: the send itself moves time past the deadline, so a
    // slow CI runner cannot expire the job before it reaches the send.
    let clock = 1_000_000;
    const { api, sent } = makeApi(() => {
      clock += NOTICE_BOUNDS.jobDeadlineMs + 1;
      return Promise.resolve();
    });
    await run(rawRequest(), { api, now: () => clock });
    expect(sent).toHaveLength(1);
    expect(mockAck).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "sent")).toBe(1);
  });

  it("claims with the gate's routing snapshot, then sends with the one-tap on a pass", async () => {
    const { api, sent } = makeApi();
    const authenticate = vi.fn(() => Promise.resolve(pass()));
    await run(rawRequest(), { api, authenticate });

    expect(mockClaim).toHaveBeenCalledWith(expect.anything(), {
      aliasId: ALIAS_ID,
      token: TOKEN,
      chatId: OWNER,
      routingVersion: 3,
    });
    expect(authenticate).toHaveBeenCalledWith(expect.any(Buffer), "bounce@github.com");
    expect(mockSetDomain).toHaveBeenCalledWith(expect.anything(), {
      aliasId: ALIAS_ID,
      token: TOKEN,
      domain: "github.com",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe("42");
    expect(sent[0].options).toMatchObject({
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    expect(sent[0].signal).toBeInstanceOf(AbortSignal);
    expect(sent[0].buttons.map((b) => b.text)).toEqual(["Allow github.com", "📋 Allow Rules"]);
    expect(mockAck).toHaveBeenCalledWith(expect.anything(), ALIAS_ID);
    expect(mockTransactionBounds).toHaveBeenCalledWith(
      expect.objectContaining({ statementTimeout: "5s", lockTimeout: "2s" }),
    );
    expect(await noticeCount("raw", "sent")).toBe(1);
  });

  it("authentication failure: text names the domain, no one-tap, nothing stored", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation());
    await run(rawRequest(), {
      api,
      authenticate: () => Promise.resolve({ ...pass(), status: "fail", authenticatedDomains: [] }),
    });
    expect(mockSetDomain).not.toHaveBeenCalled();
    expect(sent[0].text).toContain("from <code>github.com</code> bounced");
    expect(sent[0].buttons.map((b) => b.text)).toEqual(["📋 Allow Rules"]);
  });

  it("authentication that cannot run in time: notice without one-tap", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation());
    await run(rawRequest(), {
      api,
      bounds: { authenticationBudgetMs: 10 },
      authenticate: () => new Promise((resolve) => setTimeout(() => resolve(pass()), 60)),
    });
    expect(mockSetDomain).not.toHaveBeenCalled();
    expect(sent[0].text).toContain("from <code>github.com</code> bounced");
    expect(sent[0].buttons).toHaveLength(1);
  });

  it("MIME too large to hold: no authentication, notice without one-tap", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation());
    const authenticate = vi.fn(() => Promise.resolve(pass()));
    await run(rawRequest({ rawMime: Buffer.alloc(16) }), {
      api,
      authenticate,
      bounds: { maxHeldMimeBytes: 8 },
    });
    expect(authenticate).not.toHaveBeenCalled();
    expect(sent[0].text).toContain("from <code>github.com</code> bounced");
    expect(sent[0].buttons).toHaveLength(1);
  });

  it("no usable From: domainless notice, no authentication", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation());
    const authenticate = vi.fn(() => Promise.resolve(pass()));
    await run(rawRequest({ headerFromDomain: null }), { api, authenticate });
    expect(authenticate).not.toHaveBeenCalled();
    expect(sent[0].text).toContain("no allow rule matches its sender");
  });

  it("preflight: no-rules notice", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation());
    await run(
      {
        stage: "preflight",
        aliasId: ALIAS_ID,
        headerFromDomain: null,
        envelopeFrom: null,
        rawMime: null,
      },
      { api },
    );
    expect(sent[0].text).toContain("this alias has no allow rules yet");
    expect(await noticeCount("preflight", "sent")).toBe(1);
  });

  it("uses the owner's language", async () => {
    const { api, sent } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation({ ownerLocale: "uk", domain: "github.com" }));
    await run(rawRequest(), { api });
    expect(sent[0].text).toBe(
      getMessages("uk").activationNotice.bouncedFromDomain("inbox@mail.example.com", "github.com"),
    );
    expect(sent[0].buttons[0].text).toBe("Дозволити github.com");
  });

  it("gated: no claim, no send", async () => {
    const { api, sendMessage } = makeApi();
    mockReadGate.mockResolvedValue(gateRow({ working: true }));
    await run(rawRequest(), { api });
    expect(mockClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "gated")).toBe(1);
  });

  it("a missing alias is gated too", async () => {
    mockReadGate.mockResolvedValue(null);
    await run(rawRequest(), { api: makeApi().api });
    expect(mockClaim).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "gated")).toBe(1);
  });

  it("a gate error means no notice", async () => {
    const { api, sendMessage } = makeApi();
    mockReadGate.mockRejectedValue(new Error("statement timeout"));
    await run(rawRequest(), { api });
    expect(mockClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "failed")).toBe(1);
  });

  it("not claimed: no authentication, no send", async () => {
    const { api, sendMessage } = makeApi();
    const authenticate = vi.fn(() => Promise.resolve(pass()));
    mockClaim.mockResolvedValue(false);
    await run(rawRequest(), { api, authenticate });
    expect(authenticate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "not_claimed")).toBe(1);
  });

  it.each([
    ["the alias was paused", { status: "paused" }],
    ["the alias moved", { routingVersion: 4 }],
    ["the owner changed", { ownerId: 99n }],
    ["a newer claim replaced the token", { token: "ZZZZZZZZZZZZZZZZZZZZZZ" }],
    ["the token was spent", { token: null }],
    ["the alias delivered meanwhile", { working: true }],
  ])("stale when %s: no send", async (_label, change) => {
    const { api, sendMessage } = makeApi();
    mockRevalidate.mockResolvedValue(revalidation(change));
    await run(rawRequest(), { api });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "stale")).toBe(1);
  });

  it("a failed domain write still sends, without the one-tap", async () => {
    const { api, sent } = makeApi();
    mockSetDomain.mockRejectedValue(new Error("lock timeout"));
    mockRevalidate.mockResolvedValue(revalidation());
    await run(rawRequest(), { api });
    expect(sent).toHaveLength(1);
    expect(sent[0].buttons).toHaveLength(1);
  });

  it("a send failure is failed and records no acknowledgement", async () => {
    const { api } = makeApi(() => Promise.reject(new Error("Forbidden")));
    await run(rawRequest(), { api });
    expect(mockAck).not.toHaveBeenCalled();
    expect(await noticeCount("raw", "failed")).toBe(1);
  });

  it("a failed acknowledgement does not turn a sent notice into a failure", async () => {
    const { api, sent } = makeApi();
    mockAck.mockRejectedValue(new Error("db down"));
    await run(rawRequest(), { api });
    expect(sent).toHaveLength(1);
    expect(await noticeCount("raw", "sent")).toBe(1);
  });

  it("without a Telegram API there is nothing to send", async () => {
    await run(rawRequest(), { api: null });
    expect(await noticeCount("raw", "failed")).toBe(1);
  });
});

describe("process-wide admission", () => {
  beforeEach(() => {
    resetMetricsForTests();
  });

  it("routes raw and preflight bounces to the queue with only what the job needs", () => {
    const admit = vi.fn(() => true);
    setActivationNoticeQueue({ admit } as unknown as InstanceType<typeof ActivationNoticeQueue>);
    const raw = Buffer.from("x");
    admitRawSenderRejection({
      aliasId: ALIAS_ID,
      headerFromDomain: "GitHub.com",
      envelopeFrom: "b@github.com",
      rawMime: raw,
    });
    admitRawSenderRejection({
      aliasId: ALIAS_ID,
      headerFromDomain: "not a domain",
      envelopeFrom: null,
      rawMime: raw,
    });
    admitPreflightNoRules(ALIAS_ID);
    expect(admit.mock.calls).toEqual([
      [
        {
          stage: "raw",
          aliasId: ALIAS_ID,
          headerFromDomain: "github.com",
          envelopeFrom: "b@github.com",
          rawMime: raw,
        },
      ],
      [
        {
          stage: "raw",
          aliasId: ALIAS_ID,
          headerFromDomain: null,
          envelopeFrom: null,
          rawMime: raw,
        },
      ],
      [
        {
          stage: "preflight",
          aliasId: ALIAS_ID,
          headerFromDomain: null,
          envelopeFrom: null,
          rawMime: null,
        },
      ],
    ]);
    setActivationNoticeQueue(null);
  });

  it("never throws, even when the queue does", () => {
    setActivationNoticeQueue({
      admit: () => {
        throw new Error("boom");
      },
    } as unknown as InstanceType<typeof ActivationNoticeQueue>);
    expect(() => admitPreflightNoRules(ALIAS_ID)).not.toThrow();
    expect(() =>
      admitRawSenderRejection({
        aliasId: ALIAS_ID,
        headerFromDomain: null,
        envelopeFrom: null,
        rawMime: Buffer.alloc(0),
      }),
    ).not.toThrow();
    setActivationNoticeQueue(null);
  });

  it("creates one queue lazily and shuts it down", async () => {
    setActivationNoticeQueue(null);
    const queue = getActivationNoticeQueue();
    expect(queue).not.toBeNull();
    expect(getActivationNoticeQueue()).toBe(queue);
    await shutdownActivationNotices();
    expect(queue!.isClosed).toBe(true);
    admitPreflightNoRules(ALIAS_ID);
    expect(await noticeCount("preflight", "dropped")).toBe(1);
    setActivationNoticeQueue(null);
  });

  it("after a shutdown with no bounce since boot, admits nothing and creates no queue", async () => {
    setActivationNoticeQueue(null);
    await shutdownActivationNotices();

    admitPreflightNoRules(ALIAS_ID);
    admitRawSenderRejection({
      aliasId: ALIAS_ID,
      headerFromDomain: "github.com",
      envelopeFrom: null,
      rawMime: Buffer.from("x"),
    });

    expect(getActivationNoticeQueue()).toBeNull();
    expect(await noticeCount("preflight", "dropped")).toBe(1);
    expect(await noticeCount("raw", "dropped")).toBe(1);
    setActivationNoticeQueue(null);
  });

  it("after a shutdown, a queue set earlier is never handed a job", async () => {
    const runner = vi.fn(() => Promise.resolve("sent" as const));
    const queue = new ActivationNoticeQueue(runner);
    setActivationNoticeQueue(queue);
    await shutdownActivationNotices();

    admitPreflightNoRules(ALIAS_ID);
    await queue.whenIdle();

    expect(queue.admitted).toBe(0);
    expect(runner).not.toHaveBeenCalled();
    expect(await noticeCount("preflight", "dropped")).toBe(1);
    setActivationNoticeQueue(null);
  });
});

// ─── Rejected-sender notice (working alias) ─────────────────────────────────

async function rejectionCount(result: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_rejection_notices_total",
  );
  const line = text.split("\n").find((l) => l.includes(`result="${result}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

function workingGate(overrides: Partial<ActivationGateRow> = {}): ActivationGateRow {
  return gateRow({
    working: true,
    recentlyCreated: false,
    rejectionNoticesEnabled: true,
    ...overrides,
  });
}

function workingRevalidation(
  overrides: Partial<ActivationRevalidationRow> = {},
): ActivationRevalidationRow {
  return revalidation({ working: true, rejectionNoticesEnabled: true, ...overrides });
}

describe("rejected-sender notice: policy and copy", () => {
  const en = getMessages("en");

  it("applies to a raw rejection on an active, working alias only", () => {
    expect(isWorkingAliasRejection(workingGate(), "raw")).toBe(true);
    expect(isWorkingAliasRejection(workingGate(), "preflight")).toBe(false);
    expect(isWorkingAliasRejection(workingGate({ working: false }), "raw")).toBe(false);
    expect(isWorkingAliasRejection(workingGate({ status: "paused" }), "raw")).toBe(false);
  });

  it("dedupes on a hash of the domain, never the domain itself", () => {
    expect(senderDomainHash("github.com")).toMatch(/^[0-9a-f]{64}$/);
    expect(senderDomainHash("github.com")).not.toBe(senderDomainHash("example.org"));
    expect(senderDomainHash(null)).toBe(senderDomainHash(""));
  });

  it("revalidation needs the alias working and the setting still on", () => {
    const claim = { token: TOKEN, gate: workingGate() };
    expect(isStillEligible(workingRevalidation(), claim, "rejection")).toBe(true);
    expect(isStillEligible(workingRevalidation({ working: false }), claim, "rejection")).toBe(
      false,
    );
    expect(
      isStillEligible(workingRevalidation({ rejectionNoticesEnabled: false }), claim, "rejection"),
    ).toBe(false);
    // A token replaced by a later claim, or spent, only drops the one-tap.
    expect(isStillEligible(workingRevalidation({ token: null }), claim, "rejection")).toBe(true);
    expect(isStillEligible(workingRevalidation({ routingVersion: 9 }), claim, "rejection")).toBe(
      false,
    );
    // The first-bounce kind is unchanged: a working alias is stale there.
    expect(isStillEligible(workingRevalidation(), claim)).toBe(false);
  });

  it("with a domain and the one-tap: allow, allow rules, turn off, one per row", () => {
    const notice = buildRejectionNotice(en, {
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "github.com",
      oneTap: { domain: "github.com", token: TOKEN },
    });
    expect(notice.text).toBe(
      "Mail from <code>github.com</code> to <code>inbox@mail.example.com</code> was rejected: that sender is not allowed. The message was not kept.",
    );
    expect(notice.keyboard.inline_keyboard).toEqual([
      [{ text: "Allow github.com", callback_data: CB_ACTIVATION_ALLOW.build(ALIAS_ID, TOKEN) }],
      [{ text: "📋 Allow Rules", callback_data: CB_ACTIVATION_RULES.build(ALIAS_ID) }],
      [{ text: "Turn off these notices", callback_data: CB_REJECTION_NOTICES_MUTE }],
    ]);
  });

  it("without the one-tap, and without a usable domain", () => {
    const noTap = buildRejectionNotice(en, {
      aliasId: ALIAS_ID,
      address: "inbox@mail.example.com",
      fromDomain: "github.com",
      oneTap: null,
    });
    expect(noTap.keyboard.inline_keyboard).toEqual([
      [{ text: "📋 Allow Rules", callback_data: CB_ACTIVATION_RULES.build(ALIAS_ID) }],
      [{ text: "Turn off these notices", callback_data: CB_REJECTION_NOTICES_MUTE }],
    ]);
    const noDomain = buildRejectionNotice(en, {
      aliasId: ALIAS_ID,
      address: "a<b>@x",
      fromDomain: null,
      oneTap: null,
    });
    expect(noDomain.text).toBe(
      "Mail to <code>a&lt;b&gt;@x</code> was rejected: its sender is not allowed. The message was not kept.",
    );
    expect(noDomain.keyboard.inline_keyboard.flat().map((b) => b.text)).toContain(
      "Turn off these notices",
    );
  });

  it("escapes the domain", () => {
    const notice = buildRejectionNotice(en, {
      aliasId: ALIAS_ID,
      address: "a@b.c",
      fromDomain: "x<y>",
      oneTap: null,
    });
    expect(notice.text).toContain("<code>x&lt;y&gt;</code>");
  });

  it("has every string in all four locales, the domain in <code>, no emoji", () => {
    for (const locale of ["en", "uk", "fr", "it"] as const) {
      const m = getMessages(locale).rejectionNotice;
      const withDomain = m.rejectedFromDomain("a@b.c", "d.e");
      expect(withDomain).toContain("<code>d.e</code>");
      expect(withDomain).toContain("<code>a@b.c</code>");
      expect(m.rejectedNoSender("a@b.c")).toContain("<code>a@b.c</code>");
      for (const text of [withDomain, m.rejectedNoSender("a@b.c"), m.turnOffButton]) {
        expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
      }
      expect(m.turnedOffToast).toContain("/settings");
      // Telegram caps a callback answer at 200 characters.
      expect(m.turnedOffToast.length).toBeLessThanOrEqual(200);
    }
  });
});

describe("rejected-sender notice: runner", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetMetricsForTests();
    mockReadGate.mockResolvedValue(workingGate());
    mockWorkingClaim.mockResolvedValue("claimed");
    mockSetDomain.mockResolvedValue(true);
    mockRevalidate.mockResolvedValue(workingRevalidation({ domain: "github.com" }));
    checkout.wait = () => Promise.resolve();
  });

  it("claims under the owner's limits, then sends to the owner's DM with the one-tap", async () => {
    const group = -1001234567890n;
    mockReadGate.mockResolvedValue(workingGate({ chatId: group }));
    mockRevalidate.mockResolvedValue(workingRevalidation({ chatId: group, domain: "github.com" }));
    const { api, sent } = makeApi();
    await run(rawRequest(), { api });

    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockWorkingClaim).toHaveBeenCalledWith(expect.anything(), {
      ownerId: OWNER,
      aliasId: ALIAS_ID,
      domainHash: senderDomainHash("github.com"),
      token: TOKEN,
      chatId: group,
      routingVersion: 3,
    });
    expect(mockSetDomain).toHaveBeenCalledWith(expect.anything(), {
      aliasId: ALIAS_ID,
      token: TOKEN,
      domain: "github.com",
    });
    expect(sent).toHaveLength(1);
    expect(sent[0].chatId).toBe(OWNER.toString());
    expect(sent[0].options).toMatchObject({
      parse_mode: "HTML",
      link_preview_options: { is_disabled: true },
    });
    expect(sent[0].signal).toBeInstanceOf(AbortSignal);
    expect(sent[0].text).toContain("was rejected: that sender is not allowed");
    expect(sent[0].buttons.map((b) => b.text)).toEqual([
      "Allow github.com",
      "📋 Allow Rules",
      "Turn off these notices",
    ]);
    // No first-bounce acknowledgement for this notice.
    expect(mockAck).not.toHaveBeenCalled();
    expect(await rejectionCount("sent")).toBe(1);
    expect(await noticeCount("raw", "gated")).toBe(1);
    expect(await noticeCount("raw", "sent")).toBe(0);
  });

  it("no one-tap when the domain did not authenticate", async () => {
    mockRevalidate.mockResolvedValue(workingRevalidation());
    const { api, sent } = makeApi();
    await run(rawRequest(), {
      api,
      authenticate: () => Promise.resolve({ ...pass(), status: "fail", authenticatedDomains: [] }),
    });
    expect(mockSetDomain).not.toHaveBeenCalled();
    expect(sent[0].buttons.map((b) => b.text)).toEqual([
      "📋 Allow Rules",
      "Turn off these notices",
    ]);
  });

  it("no usable From: dedupes under the empty key and names no sender", async () => {
    mockRevalidate.mockResolvedValue(workingRevalidation());
    const { api, sent } = makeApi();
    await run(rawRequest({ headerFromDomain: null }), { api });
    expect(mockWorkingClaim).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ domainHash: senderDomainHash("") }),
    );
    expect(sent[0].text).toContain("its sender is not allowed");
  });

  it("muted: the owner turned them off; no claim, no send", async () => {
    mockReadGate.mockResolvedValue(workingGate({ rejectionNoticesEnabled: false }));
    const { api, sendMessage } = makeApi();
    await run(rawRequest(), { api });
    expect(mockWorkingClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await rejectionCount("muted")).toBe(1);
    expect(await noticeCount("raw", "gated")).toBe(1);
  });

  it.each([["deduped"], ["capped"]])("%s: no authentication, no send", async (result) => {
    mockWorkingClaim.mockResolvedValue(result);
    const authenticate = vi.fn(() => Promise.resolve(pass()));
    const { api, sendMessage } = makeApi();
    await run(rawRequest(), { api, authenticate });
    expect(authenticate).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await rejectionCount(result)).toBe(1);
    expect(await noticeCount("raw", "gated")).toBe(1);
  });

  it.each([
    ["the alias was paused", { status: "paused" }],
    ["the alias moved", { routingVersion: 4 }],
    ["the owner turned the notices off", { rejectionNoticesEnabled: false }],
  ])("stale when %s: no send", async (_label, change) => {
    mockRevalidate.mockResolvedValue(workingRevalidation(change));
    const { api, sendMessage } = makeApi();
    await run(rawRequest(), { api });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await rejectionCount("stale")).toBe(1);
  });

  it.each([
    ["replaced by a later claim", { token: "ZZZZZZZZZZZZZZZZZZZZZZ" }],
    ["spent", { token: null }],
  ])("a token %s: still sent, without the one-tap", async (_label, change) => {
    mockRevalidate.mockResolvedValue(workingRevalidation({ domain: "github.com", ...change }));
    const { api, sent } = makeApi();
    await run(rawRequest(), { api });
    expect(sent).toHaveLength(1);
    expect(sent[0].buttons.map((b) => b.text)).toEqual([
      "📋 Allow Rules",
      "Turn off these notices",
    ]);
    expect(await rejectionCount("sent")).toBe(1);
  });

  it("a preflight bounce on a working alias stays gated, with no claim", async () => {
    const { api, sendMessage } = makeApi();
    await run(
      {
        stage: "preflight",
        aliasId: ALIAS_ID,
        headerFromDomain: null,
        envelopeFrom: null,
        rawMime: null,
      },
      { api },
    );
    expect(mockWorkingClaim).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await noticeCount("preflight", "gated")).toBe(1);
    expect(await rejectionCount("muted")).toBe(0);
  });

  it("a claim error is failed; shutdown before the claim is dropped", async () => {
    mockWorkingClaim.mockRejectedValueOnce(new Error("lock timeout"));
    await run(rawRequest(), { api: makeApi().api });
    expect(await rejectionCount("failed")).toBe(1);

    mockReadGate.mockImplementation(() => {
      beginShutdown();
      return Promise.resolve(workingGate());
    });
    await run(rawRequest(), { api: makeApi().api });
    expect(mockWorkingClaim).toHaveBeenCalledTimes(1);
    expect(await rejectionCount("dropped")).toBe(1);
    expect(await noticeCount("raw", "gated")).toBe(2);
    expect(await noticeCount("raw", "dropped")).toBe(0);
  });

  it("a send failure is failed", async () => {
    const { api } = makeApi(() => Promise.reject(new Error("Forbidden")));
    await run(rawRequest(), { api });
    expect(await rejectionCount("failed")).toBe(1);
  });
});
