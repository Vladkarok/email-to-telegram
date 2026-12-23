import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isHostedMode } from "../hostedMode.js";
import {
  hostedOnboardingWindowStart,
  listHostedRateLimitWindows,
  reserveHostedRateLimitBucketsInTransaction,
} from "../db/repos/hostedOnboardingAttempts.js";
import { findUserById } from "../db/repos/users.js";
import { getEffectivePlan } from "../billing/limits.js";
import type * as schema from "../db/schema.js";

type Db = NodePgDatabase<typeof schema>;

export const HOSTED_ALIAS_CREATE_RATE_LIMIT_MESSAGE =
  "⚠️ Too many alias creation attempts. Please try again later.";

const DAILY_ALIAS_ATTEMPTS_PER_TELEGRAM_USER = 10;
const BUCKET_TYPE = "alias_create_telegram_user";

/**
 * Aliases a free account can create in 7 days, deleted ones included. The
 * plan's alias limit counts only the ones that exist, so without this an
 * account can use up addresses without end by deleting each one after use. An
 * operator who raises the free plan's alias limit above this raises it too.
 */
const FREE_ALIASES_PER_WEEK = 5;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;

export class HostedAliasCreateRateLimitError extends Error {
  constructor() {
    super("hosted alias creation rate limit exceeded");
    this.name = "HostedAliasCreateRateLimitError";
  }
}

export async function reserveHostedAliasCreateAttempt(
  db: Db,
  telegramUserId: bigint,
  now = new Date(),
): Promise<void> {
  if (!isHostedMode()) return;

  const ok = await reserveHostedRateLimitBucketsInTransaction(
    db,
    hostedOnboardingWindowStart(now),
    [
      {
        bucketType: BUCKET_TYPE,
        bucketKey: telegramUserId.toString(),
        limit: DAILY_ALIAS_ATTEMPTS_PER_TELEGRAM_USER,
      },
    ],
  );

  if (!ok) throw new HostedAliasCreateRateLimitError();
}

/** The weekly limit a free account used up, and when it can create its next alias. */
export interface WeeklyAliasLimit {
  limit: number;
  /** A UTC midnight. */
  nextAt: Date;
}

/**
 * The weekly limit when a free account used it up; null when it can create an
 * alias now. Counts the attempts the daily limit records (UTC days; an
 * attempt that failed was rolled back). Call it under the user's quota lock.
 */
export async function checkWeeklyAliasLimit(
  db: Db,
  telegramUserId: bigint,
  now = new Date(),
): Promise<WeeklyAliasLimit | null> {
  if (!isHostedMode()) return null;
  const user = await findUserById(db, telegramUserId);
  if (!user) return null;
  const plan = getEffectivePlan(user);
  if (plan.code !== "free") return null;
  const limit = Math.max(FREE_ALIASES_PER_WEEK, plan.limits.aliases);

  const days = await listHostedRateLimitWindows(db, {
    bucketType: BUCKET_TYPE,
    bucketKey: telegramUserId.toString(),
    afterWindow: hostedOnboardingWindowStart(new Date(now.getTime() - WEEK_DAYS * DAY_MS)),
  });
  let used = days.reduce((sum, day) => sum + day.attempts, 0);
  for (const day of days) {
    if (used < limit) return null;
    used -= day.attempts;
    if (used < limit) {
      return { limit, nextAt: new Date(Date.parse(day.windowStart) + WEEK_DAYS * DAY_MS) };
    }
  }
  return null;
}
