import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api } from "grammy";
import {
  notifyApproachingMonthlyLimit,
  notifyQuotaExhausted,
} from "../../../src/billing/quotaNotifier.js";
import { getMessages } from "../../../src/i18n/index.js";
import { applyPlanLimitOverrides } from "../../../src/billing/plans.js";

const mockClaimQuotaNotification = vi.fn();
const mockFindUserById = vi.fn();
const mockLoadConfig = vi.fn();

vi.mock("../../../src/config.js", async () => {
  const actual =
    await vi.importActual<typeof import("../../../src/config.js")>("../../../src/config.js");
  return { ...actual, loadConfig: (): unknown => mockLoadConfig() };
});

const HOSTED_CONFIG = { appMode: "hosted", billingProvider: "none", supportContact: undefined };
const CONTACT_LINE = getMessages("en").quotaNotice.higherLimitsContact("support");

vi.mock("../../../src/db/repos/quotaNotifications.js", async () => {
  const actual = await vi.importActual<
    typeof import("../../../src/db/repos/quotaNotifications.js")
  >("../../../src/db/repos/quotaNotifications.js");
  return {
    ...actual,
    claimQuotaNotification: (...args: unknown[]): unknown => mockClaimQuotaNotification(...args),
  };
});
vi.mock("../../../src/db/repos/users.js", async () => {
  const actual = await vi.importActual<typeof import("../../../src/db/repos/users.js")>(
    "../../../src/db/repos/users.js",
  );
  return {
    ...actual,
    findUserById: (...args: unknown[]): unknown => mockFindUserById(...args),
  };
});

const FREE_USER = {
  id: 42n,
  planCode: "free",
  subscriptionStatus: "free",
  currentPeriodEnd: null,
  paidThroughAt: null,
  locale: "en",
};

function makeApi(): { api: Api; sendMessage: ReturnType<typeof vi.fn> } {
  const sendMessage = vi.fn().mockResolvedValue({});
  return { api: { sendMessage } as unknown as Api, sendMessage };
}

const DB = {} as never;

describe("notifyQuotaExhausted", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockClaimQuotaNotification.mockResolvedValue(true);
    mockFindUserById.mockResolvedValue(FREE_USER);
    mockLoadConfig.mockReturnValue(HOSTED_CONFIG);
  });

  it("sends one Telegram notice to the owner's private chat when the claim wins", async () => {
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");

    // The claim must use the caller's month (the rejection-decision month),
    // never a recomputed "now" — guards the UTC month-boundary race.
    expect(mockClaimQuotaNotification).toHaveBeenCalledWith(
      expect.anything(),
      42n,
      "monthly_email_limit",
      "2026-07",
    );
    expect(sendMessage).toHaveBeenCalledOnce();
    const [chatId, text, options] = sendMessage.mock.calls[0] as [string, string, object];
    expect(chatId).toBe("42");
    // Free plan monthly limit is 200 — the notice must state the concrete number.
    expect(text).toContain("200");
    expect(options).toMatchObject({ parse_mode: "HTML" });
  });

  it("sends no reminder once the month's notice was already claimed", async () => {
    mockClaimQuotaNotification.mockResolvedValue(false);
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");

    expect(mockClaimQuotaNotification).toHaveBeenCalledOnce();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does nothing without a Telegram api (no claim burned)", async () => {
    await notifyQuotaExhausted(DB, null, 42n, "monthly_email_limit", "2026-07");
    expect(mockClaimQuotaNotification).not.toHaveBeenCalled();
  });

  it("never throws when the Telegram send fails", async () => {
    const { api, sendMessage } = makeApi();
    sendMessage.mockRejectedValue(new Error("403 blocked by user"));
    await expect(
      notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07"),
    ).resolves.toBeUndefined();
  });

  it("never throws when the claim itself fails", async () => {
    mockClaimQuotaNotification.mockRejectedValue(new Error("db down"));
    const { api, sendMessage } = makeApi();
    await expect(
      notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07"),
    ).resolves.toBeUndefined();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("skips silently when the user row vanished after the claim", async () => {
    mockFindUserById.mockResolvedValue(null);
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("localizes the notice to the user's stored locale", async () => {
    mockFindUserById.mockResolvedValue({ ...FREE_USER, locale: "uk" });
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");

    const [, text] = sendMessage.mock.calls[0] as [string, string];
    const expected = getMessages("uk").quotaNotice.monthlyEmailLimit(
      "Free",
      200,
      getMessages("uk").quotaNotice.higherLimitsContact("support"),
    );
    expect(text).toBe(expected);
  });

  it("covers storage_limit and subscription_inactive with their own copy", async () => {
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "storage_limit", "2026-07");
    await notifyQuotaExhausted(DB, api, 42n, "subscription_inactive", "2026-07");

    expect(sendMessage).toHaveBeenCalledTimes(2);
    const texts = sendMessage.mock.calls.map((c) => (c as [string, string])[1]);
    expect(texts[0]).toBe(getMessages("en").quotaNotice.storageLimit("Free", CONTACT_LINE));
    expect(texts[1]).toBe(getMessages("en").quotaNotice.subscriptionInactive());
  });

  it("names the operator contact in donation mode, never a sale or /donate", async () => {
    mockLoadConfig.mockReturnValue({
      appMode: "hosted",
      billingProvider: "donation",
      supportContact: "@op<x>",
    });
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");

    const [, text] = sendMessage.mock.calls[0] as [string, string];
    expect(text).toContain("Need higher limits? Message @op&lt;x&gt;.");
    expect(text).not.toContain("/upgrade");
    expect(text).not.toContain("/donate");
  });

  it("names the operator contact with manual billing", async () => {
    mockLoadConfig.mockReturnValue({
      appMode: "hosted",
      billingProvider: "none",
      supportContact: "@op",
    });
    const { api, sendMessage } = makeApi();
    await notifyQuotaExhausted(DB, api, 42n, "monthly_email_limit", "2026-07");

    const [, text] = sendMessage.mock.calls[0] as [string, string];
    expect(text).toContain("Need higher limits? Message @op.");
    expect(text).not.toContain("/upgrade");
  });
});

describe("notifyApproachingMonthlyLimit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("APP_MODE", "hosted");
    mockClaimQuotaNotification.mockResolvedValue(true);
    mockFindUserById.mockResolvedValue(FREE_USER);
    mockLoadConfig.mockReturnValue(HOSTED_CONFIG);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    applyPlanLimitOverrides({});
  });

  it("follows an operator override of the monthly cap", async () => {
    applyPlanLimitOverrides({ free: { deliveredEmailsMonth: 50 } });
    const { api, sendMessage } = makeApi();

    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 39);
    expect(sendMessage).not.toHaveBeenCalled();

    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 40);
    const [, text] = sendMessage.mock.calls[0] as [string, string];
    expect(text).toBe(
      getMessages("en").quotaNotice.approachingMonthlyLimit("Free", 40, 50, CONTACT_LINE),
    );
  });

  it("warns once when usage enters the 80% band", async () => {
    const { api, sendMessage } = makeApi();
    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 160);

    expect(mockClaimQuotaNotification).toHaveBeenCalledWith(
      expect.anything(),
      42n,
      "approaching_monthly_limit",
      "2026-07",
    );
    const [, text] = sendMessage.mock.calls[0] as [string, string];
    expect(text).toBe(
      getMessages("en").quotaNotice.approachingMonthlyLimit("Free", 160, 200, CONTACT_LINE),
    );
  });

  it("stays silent below the threshold (no claim burned)", async () => {
    const { api, sendMessage } = makeApi();
    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 159);
    expect(mockClaimQuotaNotification).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("stays silent at or above the limit — the exhaustion notice owns that", async () => {
    const { api, sendMessage } = makeApi();
    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 200);
    expect(mockClaimQuotaNotification).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("stays silent when the monthly claim was already taken", async () => {
    mockClaimQuotaNotification.mockResolvedValue(false);
    const { api, sendMessage } = makeApi();
    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 160);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does nothing outside hosted mode", async () => {
    vi.stubEnv("APP_MODE", "self-hosted");
    const { api, sendMessage } = makeApi();
    await notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 160);
    expect(mockFindUserById).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("never throws when the send fails", async () => {
    const { api, sendMessage } = makeApi();
    sendMessage.mockRejectedValue(new Error("403 blocked by user"));
    await expect(
      notifyApproachingMonthlyLimit({} as never, api, 42n, "2026-07", 160),
    ).resolves.toBeUndefined();
  });
});
