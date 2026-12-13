import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import {
  findOrCreateUserById,
  findUserByIdForUpdate,
  hasLivePaidSubscription,
  updateUserBillingState,
} from "../db/repos/users.js";
import {
  findManualBillingEventByUserAndPaymentReference,
  findOrCreateManualBillingEvent,
  type ManualBillingEventInput,
} from "../db/repos/manualBillingEvents.js";
import { PLAN_CODES, type PlanCode } from "./plans.js";
import type { OperatorSource } from "./audit.js";
import type * as schema from "../db/schema.js";
import { recordManualPlanGrant } from "../observability/metrics.js";

type Db = NodePgDatabase<typeof schema>;

export const MANUAL_SUBSCRIPTION_STATUSES = ["free", "active", "canceled"] as const;
export type ManualSubscriptionStatus = (typeof MANUAL_SUBSCRIPTION_STATUSES)[number];

/** Narrows operator input (CLI flag, admin form field) to a plan code. */
export function parseManualPlanCode(raw: string): PlanCode | null {
  return (PLAN_CODES as readonly string[]).includes(raw) ? (raw as PlanCode) : null;
}

/** Narrows operator input (CLI flag, admin form field) to a manual status. */
export function parseManualSubscriptionStatus(raw: string): ManualSubscriptionStatus | null {
  return (MANUAL_SUBSCRIPTION_STATUSES as readonly string[]).includes(raw)
    ? (raw as ManualSubscriptionStatus)
    : null;
}

export type PaidThroughParseResult =
  | { ok: true; paidThroughAt: Date }
  | { ok: false; reason: "invalid_format" | "invalid_calendar_date" };

const PAID_THROUGH_DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;
const PAID_THROUGH_DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})$/;

/**
 * Parses an operator-supplied paid-through value, shared by the CLI and the
 * admin panel so both store the same instant for the same input.
 *
 * A calendar date (`YYYY-MM-DD`) means "paid through the end of this day" and
 * resolves to `23:59:59.999Z`. Storing UTC midnight would list the user under
 * Billing Attention ~24h early, and a CLI retry of an admin grant (or the
 * reverse) would hit a payment-reference conflict over the differing instant.
 * An explicit ISO 8601 timestamp with an offset is kept as given.
 */
export function parsePaidThroughDate(raw: string): PaidThroughParseResult {
  const dateOnly = PAID_THROUGH_DATE_ONLY.exec(raw);
  const dateTime = dateOnly ? null : PAID_THROUGH_DATE_TIME.exec(raw);
  const match = dateOnly ?? dateTime;
  if (!match) return { ok: false, reason: "invalid_format" };

  const [, year, month, day] = match;
  if (!isValidCalendarDate(Number(year), Number(month), Number(day))) {
    return { ok: false, reason: "invalid_calendar_date" };
  }

  const parsed = new Date(dateOnly ? `${raw}T23:59:59.999Z` : raw);
  if (Number.isNaN(parsed.getTime())) return { ok: false, reason: "invalid_format" };
  return { ok: true, paidThroughAt: parsed };
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export interface ManualPlanGrantInput {
  planCode: PlanCode;
  subscriptionStatus: ManualSubscriptionStatus;
  paidThroughAt: Date | null;
  paymentReference: string;
  note: string | null;
  operatorSource: OperatorSource;
}

export interface GrantManualUserPlanInput extends ManualPlanGrantInput {
  telegramUserId: bigint;
  expectedUpdatedAt?: string | null;
}

export type ManualGrantErrorCode =
  | "user_not_found"
  | "invalid_plan"
  | "invalid_status"
  | "free_status_required"
  | "paid_through_required"
  | "free_status_not_allowed_for_paid_plan"
  | "concurrent_update"
  | "payment_reference_required"
  | "payment_reference_conflict"
  | "payment_reference_too_long"
  | "note_too_long"
  | "paid_through_not_allowed"
  | "canceled_not_allowed_for_business";

/** Operator-facing text for each rejection, shared by the CLI and admin panel. */
export const MANUAL_GRANT_ERROR_MESSAGES: Record<ManualGrantErrorCode, string> = {
  user_not_found: "User not found.",
  invalid_plan: "Invalid plan selected.",
  invalid_status: "Invalid subscription status.",
  free_status_required: 'Free plan requires "free" subscription status.',
  free_status_not_allowed_for_paid_plan: 'Paid plans cannot use "free" subscription status.',
  paid_through_required: "Paid-through date is required for active paid plans.",
  paid_through_not_allowed: "Paid-through date must be empty when status is canceled.",
  canceled_not_allowed_for_business:
    "Business plan cannot be set to canceled. Downgrade to a lower plan instead.",
  payment_reference_conflict:
    "Payment reference already used for a different user or with different billing details.",
  payment_reference_required: "Payment reference is required.",
  payment_reference_too_long: "Payment reference must be 255 characters or fewer.",
  note_too_long: "Note must be 1000 characters or fewer.",
  concurrent_update:
    "User billing state was updated since this page was loaded. Please reload and review before resubmitting.",
};

export interface ManualGrantSummary {
  telegramUserId: string;
  planCode: PlanCode;
  subscriptionStatus: ManualSubscriptionStatus;
  paidThroughAt: string | null;
  paymentReference: string | null;
  note: string | null;
  manualBillingEventId: string;
  operatorSource: string;
}

export type GrantManualUserPlanResult =
  | ({ ok: true; idempotent: false; updated: true } & ManualGrantSummary)
  | ({ ok: true; idempotent: true; updated: false; reconciled: boolean } & ManualGrantSummary)
  | { ok: false; code: ManualGrantErrorCode };

function normalizePlanInput<T extends ManualPlanGrantInput>(input: T): T {
  return {
    ...input,
    paymentReference: input.paymentReference.trim(),
    note: input.note != null ? input.note.trim() || null : null,
  };
}

function validatePlanInput(
  input: ManualPlanGrantInput,
): { ok: true } | { ok: false; code: ManualGrantErrorCode } {
  if (parseManualPlanCode(input.planCode) === null) {
    return { ok: false, code: "invalid_plan" };
  }
  if (parseManualSubscriptionStatus(input.subscriptionStatus) === null) {
    return { ok: false, code: "invalid_status" };
  }
  if (input.planCode === "free" && input.subscriptionStatus !== "free") {
    return { ok: false, code: "free_status_required" };
  }
  if (input.planCode !== "free" && input.subscriptionStatus === "free") {
    return { ok: false, code: "free_status_not_allowed_for_paid_plan" };
  }
  const isPaidPlan =
    input.planCode === "personal" || input.planCode === "pro" || input.planCode === "team";
  if (isPaidPlan && input.subscriptionStatus === "active" && input.paidThroughAt == null) {
    return { ok: false, code: "paid_through_required" };
  }
  if (input.subscriptionStatus === "canceled" && input.paidThroughAt != null) {
    return { ok: false, code: "paid_through_not_allowed" };
  }
  if (input.planCode === "business" && input.subscriptionStatus === "canceled") {
    return { ok: false, code: "canceled_not_allowed_for_business" };
  }
  if (!input.paymentReference) {
    return { ok: false, code: "payment_reference_required" };
  }
  if (input.paymentReference.length > 255) {
    return { ok: false, code: "payment_reference_too_long" };
  }
  if (input.note !== null && input.note.length > 1000) {
    return { ok: false, code: "note_too_long" };
  }
  return { ok: true };
}

/**
 * A manual grant always clears the legacy Stripe linkage and period columns:
 * self-serve billing is gone, so nothing can keep them in sync. The columns
 * stay in the schema only so historical rows survive a rollback.
 */
function buildBillingPatch(input: ManualPlanGrantInput): Record<string, unknown> {
  return {
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    paidThroughAt: input.paidThroughAt,
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    trialEndsAt: null,
    currentPeriodStart: null,
    currentPeriodEnd: null,
  };
}

function buildEventInput(
  input: ManualPlanGrantInput,
  telegramUserId: bigint,
): ManualBillingEventInput & { paymentReference: string } {
  return {
    telegramUserId,
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    paidThroughAt: input.paidThroughAt,
    paymentReference: input.paymentReference,
    note: input.note,
    operatorSource: input.operatorSource,
  };
}

function summarize(
  input: ManualPlanGrantInput,
  telegramUserId: bigint,
  manualBillingEventId: string,
): ManualGrantSummary {
  return {
    telegramUserId: telegramUserId.toString(),
    planCode: input.planCode,
    subscriptionStatus: input.subscriptionStatus,
    paidThroughAt: input.paidThroughAt ? input.paidThroughAt.toISOString() : null,
    paymentReference: input.paymentReference,
    note: input.note,
    manualBillingEventId,
    operatorSource: input.operatorSource,
  };
}

function summarizeEvent(event: {
  id: string;
  telegramUserId: bigint;
  planCode: string;
  subscriptionStatus: string;
  paidThroughAt: Date | null;
  paymentReference: string | null;
  note: string | null;
  operatorSource?: string | null;
}): ManualGrantSummary {
  return {
    telegramUserId: event.telegramUserId.toString(),
    planCode: event.planCode as PlanCode,
    subscriptionStatus: event.subscriptionStatus as ManualSubscriptionStatus,
    paidThroughAt: event.paidThroughAt ? event.paidThroughAt.toISOString() : null,
    paymentReference: event.paymentReference,
    note: event.note,
    manualBillingEventId: event.id,
    operatorSource: event.operatorSource ?? "cli",
  };
}

/**
 * A historical event recorded with `keptStripeLink` (the retired
 * --keep-stripe-link option) never matches: replaying it now would clear the
 * link it promised to keep.
 */
function payloadMatchesEvent(
  event: {
    planCode: string;
    subscriptionStatus: string;
    paidThroughAt: Date | null;
    keptStripeLink: boolean;
    note: string | null;
  },
  input: ManualPlanGrantInput,
): boolean {
  return (
    event.planCode === input.planCode &&
    event.subscriptionStatus === input.subscriptionStatus &&
    (event.paidThroughAt?.getTime() ?? null) === (input.paidThroughAt?.getTime() ?? null) &&
    !event.keptStripeLink &&
    event.note === input.note
  );
}

function userMatchesStoredEvent(
  user: {
    planCode: string;
    subscriptionStatus: string;
    paidThroughAt: Date | null;
    stripeCustomerId: string | null;
    stripeSubscriptionId: string | null;
    trialEndsAt: Date | null;
    currentPeriodStart: Date | null;
    currentPeriodEnd: Date | null;
  },
  event: {
    planCode: string;
    subscriptionStatus: string;
    paidThroughAt: Date | null;
  },
): boolean {
  if (user.planCode !== event.planCode) return false;
  if (user.subscriptionStatus !== event.subscriptionStatus) return false;
  if ((user.paidThroughAt?.getTime() ?? null) !== (event.paidThroughAt?.getTime() ?? null))
    return false;
  if (user.stripeCustomerId !== null || user.stripeSubscriptionId !== null) return false;
  return (
    user.trialEndsAt === null && user.currentPeriodStart === null && user.currentPeriodEnd === null
  );
}

class ConcurrentUpdateSignal extends Error {}

export async function grantManualUserPlan(
  db: Db,
  rawInput: GrantManualUserPlanInput,
): Promise<GrantManualUserPlanResult> {
  const input = normalizePlanInput(rawInput);
  const validation = validatePlanInput(input);
  if (!validation.ok) return validation;

  try {
    return await db.transaction(async (tx) => {
      await findOrCreateUserById(tx, input.telegramUserId);
      // Serialize concurrent grants for the same user via bigint advisory lock.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${input.telegramUserId})`);

      const user = await findUserByIdForUpdate(tx, input.telegramUserId);
      if (!user) return { ok: false, code: "user_not_found" };

      // Idempotency check before any write so a retry never duplicates.
      const existingEvent = await findManualBillingEventByUserAndPaymentReference(
        tx,
        input.telegramUserId,
        input.paymentReference,
      );
      if (existingEvent) {
        if (!payloadMatchesEvent(existingEvent, input)) {
          return { ok: false, code: "payment_reference_conflict" };
        }
        let reconciled = false;
        if (!userMatchesStoredEvent(user, existingEvent)) {
          // Never let a stale payment-reference replay silently clear a live
          // legacy Stripe linkage (which would bypass the /delete_me guard).
          if (hasLivePaidSubscription(user)) {
            return { ok: false, code: "payment_reference_conflict" };
          }
          await updateUserBillingState(tx, input.telegramUserId, buildBillingPatch(input));
          reconciled = true;
        }
        return {
          ok: true,
          idempotent: true,
          updated: false,
          reconciled,
          ...summarizeEvent(existingEvent),
        };
      }

      // Atomic insert-or-find: race-safe via unique partial index.
      const { event, created } = await findOrCreateManualBillingEvent(
        tx,
        buildEventInput(input, input.telegramUserId),
      );
      if (!created) {
        // Conflict path: returned event belongs to a different user (global
        // payment_reference uniqueness).
        if (event.telegramUserId !== input.telegramUserId) {
          return { ok: false, code: "payment_reference_conflict" };
        }
        if (!payloadMatchesEvent(event, input)) {
          return { ok: false, code: "payment_reference_conflict" };
        }
        let reconciled = false;
        if (!userMatchesStoredEvent(user, event)) {
          if (hasLivePaidSubscription(user)) {
            return { ok: false, code: "payment_reference_conflict" };
          }
          await updateUserBillingState(tx, input.telegramUserId, buildBillingPatch(input));
          reconciled = true;
        }
        return {
          ok: true,
          idempotent: true,
          updated: false,
          reconciled,
          ...summarizeEvent(event),
        };
      }

      // New event just inserted — version check now. Throw to roll back the
      // insert if the page is stale (no orphaned event left behind).
      if (
        input.expectedUpdatedAt != null &&
        user.updatedAt.toISOString() !== input.expectedUpdatedAt
      ) {
        throw new ConcurrentUpdateSignal();
      }
      await updateUserBillingState(tx, input.telegramUserId, buildBillingPatch(input));
      const summary = summarize(input, input.telegramUserId, event.id);
      recordManualPlanGrant(input.planCode);
      return { ok: true, idempotent: false, updated: true, ...summary };
    });
  } catch (err) {
    if (err instanceof ConcurrentUpdateSignal) {
      return { ok: false, code: "concurrent_update" };
    }
    throw err;
  }
}
