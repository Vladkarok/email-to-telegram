import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindOrCreateUserById = vi.fn();
const mockFindUserByIdForUpdate = vi.fn();
const mockUpdateUserBillingState = vi.fn();
vi.mock("../../../src/db/repos/users.js", async () => {
  const actual = await vi.importActual<typeof import("../../../src/db/repos/users.js")>(
    "../../../src/db/repos/users.js",
  );
  return {
    ...actual,
    findOrCreateUserById: (...args: unknown[]): unknown => mockFindOrCreateUserById(...args),
    findUserByIdForUpdate: (...args: unknown[]): unknown => mockFindUserByIdForUpdate(...args),
    updateUserBillingState: (...args: unknown[]): unknown => mockUpdateUserBillingState(...args),
  };
});

const mockFindManualBillingEventByUserAndPaymentReference = vi.fn();
const mockFindOrCreateManualBillingEvent = vi.fn();
vi.mock("../../../src/db/repos/manualBillingEvents.js", () => ({
  findManualBillingEventByUserAndPaymentReference: (...args: unknown[]): unknown =>
    mockFindManualBillingEventByUserAndPaymentReference(...args),
  findOrCreateManualBillingEvent: (...args: unknown[]): unknown =>
    mockFindOrCreateManualBillingEvent(...args),
}));

const mockRecordManualPlanGrant = vi.fn();
vi.mock("../../../src/observability/metrics.js", () => ({
  recordManualPlanGrant: (...args: unknown[]): unknown => mockRecordManualPlanGrant(...args),
}));

const {
  grantManualUserPlan,
  parseManualPlanCode,
  parseManualSubscriptionStatus,
  parsePaidThroughDate,
} = await import("../../../src/billing/manual.js");

function buildDb() {
  const execute = vi.fn().mockResolvedValue(undefined);
  return {
    tx: { execute },
    db: {
      transaction: vi.fn(async (work: (tx: { execute: typeof execute }) => Promise<unknown>) =>
        work({ execute }),
      ),
    } as never,
  };
}

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: 123n,
    planCode: "free",
    subscriptionStatus: "free",
    paidThroughAt: null,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
    updatedAt: new Date("2026-05-18T10:00:00.000Z"),
    ...overrides,
  };
}

describe("grantManualUserPlan", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindOrCreateUserById.mockResolvedValue(user());
    mockFindUserByIdForUpdate.mockResolvedValue(user());
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue(null);
    mockFindOrCreateManualBillingEvent.mockResolvedValue({
      created: true,
      event: { id: "event-1", telegramUserId: 123n },
    });
    mockUpdateUserBillingState.mockResolvedValue(user({ planCode: "pro" }));
  });

  it("creates a user-keyed manual billing event and updates billing state", async () => {
    const { db, tx } = buildDb();
    const paidThroughAt = new Date("2026-06-30T00:00:00.000Z");

    const result = await grantManualUserPlan(db, {
      telegramUserId: 123n,
      planCode: "pro",
      subscriptionStatus: "active",
      paidThroughAt,
      paymentReference: " wise-123 ",
      note: " paid by Wise ",
      operatorSource: "cli",
      expectedUpdatedAt: "2026-05-18T10:00:00.000Z",
    });

    expect(result).toMatchObject({
      ok: true,
      idempotent: false,
      updated: true,
      telegramUserId: "123",
      paymentReference: "wise-123",
      note: "paid by Wise",
    });
    expect(tx.execute).toHaveBeenCalledWith(expect.anything());
    expect(mockFindOrCreateManualBillingEvent).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        telegramUserId: 123n,
        paymentReference: "wise-123",
        operatorSource: "cli",
      }),
    );
    expect(mockUpdateUserBillingState).toHaveBeenCalledWith(
      expect.anything(),
      123n,
      expect.objectContaining({
        planCode: "pro",
        subscriptionStatus: "active",
        paidThroughAt,
        stripeCustomerId: null,
        stripeSubscriptionId: null,
        trialEndsAt: null,
        currentPeriodStart: null,
        currentPeriodEnd: null,
      }),
    );
    expect(mockFindOrCreateManualBillingEvent.mock.calls[0]?.[1]).not.toHaveProperty(
      "keptStripeLink",
    );
    expect(mockRecordManualPlanGrant).toHaveBeenCalledWith("pro");
  });

  it("rejects conflicting replay of the same payment reference", async () => {
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue({
      id: "event-1",
      telegramUserId: 123n,
      planCode: "personal",
      subscriptionStatus: "active",
      paidThroughAt: new Date("2026-06-30T00:00:00.000Z"),
      paymentReference: "wise-123",
      note: null,
      keptStripeLink: false,
    });

    const { db } = buildDb();
    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "pro",
        subscriptionStatus: "active",
        paidThroughAt: new Date("2026-06-30T00:00:00.000Z"),
        paymentReference: "wise-123",
        note: null,
        operatorSource: "cli",
      }),
    ).resolves.toEqual({ ok: false, code: "payment_reference_conflict" });

    expect(mockFindOrCreateManualBillingEvent).not.toHaveBeenCalled();
    expect(mockUpdateUserBillingState).not.toHaveBeenCalled();
  });

  it("reconciles an idempotent replay when the stored event matches but user state drifted", async () => {
    const paidThroughAt = new Date("2026-06-30T00:00:00.000Z");
    mockFindUserByIdForUpdate.mockResolvedValue(user({ planCode: "free" }));
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue({
      id: "event-1",
      telegramUserId: 123n,
      planCode: "pro",
      subscriptionStatus: "active",
      paidThroughAt,
      paymentReference: "wise-123",
      note: null,
      keptStripeLink: false,
      operatorSource: "cli",
    });

    const { db } = buildDb();
    const result = await grantManualUserPlan(db, {
      telegramUserId: 123n,
      planCode: "pro",
      subscriptionStatus: "active",
      paidThroughAt,
      paymentReference: "wise-123",
      note: null,
      operatorSource: "cli",
    });

    expect(result).toMatchObject({ ok: true, idempotent: true, reconciled: true });
    expect(mockUpdateUserBillingState).toHaveBeenCalledOnce();
    expect(mockRecordManualPlanGrant).not.toHaveBeenCalled();
  });

  it("rolls back a new event when the submitted user version is stale", async () => {
    const { db } = buildDb();

    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "pro",
        subscriptionStatus: "active",
        paidThroughAt: new Date("2026-06-30T00:00:00.000Z"),
        paymentReference: "wise-123",
        note: null,
        operatorSource: "cli",
        expectedUpdatedAt: "2026-05-18T09:59:00.000Z",
      }),
    ).resolves.toEqual({ ok: false, code: "concurrent_update" });

    expect(mockFindOrCreateManualBillingEvent).toHaveBeenCalledOnce();
    expect(mockUpdateUserBillingState).not.toHaveBeenCalled();
    expect(mockRecordManualPlanGrant).not.toHaveBeenCalled();
  });

  it("validates paid plan and payment reference invariants before writing", async () => {
    const { db } = buildDb();

    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "pro",
        subscriptionStatus: "active",
        paidThroughAt: null,
        paymentReference: "",
        note: null,
        operatorSource: "cli",
      }),
    ).resolves.toEqual({ ok: false, code: "paid_through_required" });

    expect(mockFindOrCreateUserById).not.toHaveBeenCalled();
    expect(mockFindOrCreateManualBillingEvent).not.toHaveBeenCalled();
  });

  // The CLI and admin panel only parse input; these rules exist only here.
  it.each([
    [{ planCode: "free", subscriptionStatus: "active" }, "free_status_required"],
    [{ planCode: "pro", subscriptionStatus: "free" }, "free_status_not_allowed_for_paid_plan"],
    [
      { planCode: "pro", subscriptionStatus: "canceled", paidThroughAt: new Date() },
      "paid_through_not_allowed",
    ],
    [{ planCode: "business", subscriptionStatus: "canceled" }, "canceled_not_allowed_for_business"],
    [{ paymentReference: "   " }, "payment_reference_required"],
    [{ paymentReference: "x".repeat(256) }, "payment_reference_too_long"],
    [{ note: "x".repeat(1001) }, "note_too_long"],
    [{ planCode: "platinum" }, "invalid_plan"],
    [{ subscriptionStatus: "trialing" }, "invalid_status"],
  ] as const)("rejects %o with %s before writing", async (overrides, code) => {
    const { db } = buildDb();

    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "business",
        subscriptionStatus: "active",
        paidThroughAt: null,
        paymentReference: "wise-001",
        note: null,
        operatorSource: "cli",
        ...(overrides as object),
      }),
    ).resolves.toEqual({ ok: false, code });

    expect(mockFindOrCreateUserById).not.toHaveBeenCalled();
  });

  it("rejects replaying a historical event that kept the Stripe link", async () => {
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue({
      id: "event-1",
      telegramUserId: 123n,
      planCode: "business",
      subscriptionStatus: "active",
      paidThroughAt: null,
      paymentReference: "wise-123",
      note: null,
      keptStripeLink: true,
    });

    const { db } = buildDb();
    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "business",
        subscriptionStatus: "active",
        paidThroughAt: null,
        paymentReference: "wise-123",
        note: null,
        operatorSource: "cli",
      }),
    ).resolves.toEqual({ ok: false, code: "payment_reference_conflict" });
    expect(mockUpdateUserBillingState).not.toHaveBeenCalled();
  });

  it("refuses to reconcile a stale replay when the user carries a live legacy Stripe link", async () => {
    mockFindUserByIdForUpdate.mockResolvedValue(
      user({
        planCode: "pro",
        subscriptionStatus: "active",
        stripeCustomerId: "cus_legacy",
        stripeSubscriptionId: "sub_legacy",
      }),
    );
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue({
      id: "event-1",
      telegramUserId: 123n,
      planCode: "free",
      subscriptionStatus: "free",
      paidThroughAt: null,
      paymentReference: "wise-old",
      note: null,
      keptStripeLink: false,
      operatorSource: "cli",
    });

    const { db } = buildDb();
    await expect(
      grantManualUserPlan(db, {
        telegramUserId: 123n,
        planCode: "free",
        subscriptionStatus: "free",
        paidThroughAt: null,
        paymentReference: "wise-old",
        note: null,
        operatorSource: "cli",
      }),
    ).resolves.toEqual({ ok: false, code: "payment_reference_conflict" });
    expect(mockUpdateUserBillingState).not.toHaveBeenCalled();
  });

  it("reconciles a matching replay when a legacy Stripe link is already canceled", async () => {
    mockFindUserByIdForUpdate.mockResolvedValue(
      user({
        planCode: "business",
        subscriptionStatus: "canceled",
        stripeCustomerId: "cus_legacy",
      }),
    );
    mockFindManualBillingEventByUserAndPaymentReference.mockResolvedValue({
      id: "event-1",
      telegramUserId: 123n,
      planCode: "business",
      subscriptionStatus: "active",
      paidThroughAt: null,
      paymentReference: "wise-123",
      note: null,
      keptStripeLink: false,
      operatorSource: "cli",
    });

    const { db } = buildDb();
    const result = await grantManualUserPlan(db, {
      telegramUserId: 123n,
      planCode: "business",
      subscriptionStatus: "active",
      paidThroughAt: null,
      paymentReference: "wise-123",
      note: null,
      operatorSource: "cli",
    });

    expect(result).toMatchObject({ ok: true, idempotent: true, reconciled: true });
    expect(result).not.toHaveProperty("keptStripeLink");
    expect(mockUpdateUserBillingState).toHaveBeenCalledWith(
      expect.anything(),
      123n,
      expect.objectContaining({ stripeCustomerId: null, stripeSubscriptionId: null }),
    );
  });
});

describe("parsePaidThroughDate", () => {
  it("resolves a calendar date to the end of that UTC day", () => {
    expect(parsePaidThroughDate("2026-06-30")).toEqual({
      ok: true,
      paidThroughAt: new Date("2026-06-30T23:59:59.999Z"),
    });
  });

  it("keeps an explicit ISO timestamp as given", () => {
    expect(parsePaidThroughDate("2026-06-30T00:00:00Z")).toEqual({
      ok: true,
      paidThroughAt: new Date("2026-06-30T00:00:00.000Z"),
    });
    expect(parsePaidThroughDate("2026-06-30T12:00:00.5+02:00")).toEqual({
      ok: true,
      paidThroughAt: new Date("2026-06-30T10:00:00.500Z"),
    });
  });

  it("rejects impossible calendar dates", () => {
    expect(parsePaidThroughDate("2026-02-31")).toEqual({
      ok: false,
      reason: "invalid_calendar_date",
    });
    expect(parsePaidThroughDate("2026-02-31T00:00:00Z")).toEqual({
      ok: false,
      reason: "invalid_calendar_date",
    });
  });

  it("rejects other formats", () => {
    for (const raw of ["", "05/30/2026", "December 31 2026", "2026-06-30T00:00", "2026-6-30"]) {
      expect(parsePaidThroughDate(raw)).toEqual({ ok: false, reason: "invalid_format" });
    }
  });
});

describe("manual plan/status parsers", () => {
  it("accepts every plan code and rejects anything else", () => {
    for (const code of ["free", "personal", "pro", "team", "business"]) {
      expect(parseManualPlanCode(code)).toBe(code);
    }
    expect(parseManualPlanCode("platinum")).toBeNull();
    expect(parseManualPlanCode("")).toBeNull();
  });

  it("accepts only manual statuses", () => {
    for (const status of ["free", "active", "canceled"]) {
      expect(parseManualSubscriptionStatus(status)).toBe(status);
    }
    expect(parseManualSubscriptionStatus("trialing")).toBeNull();
    expect(parseManualSubscriptionStatus("past_due")).toBeNull();
  });
});
