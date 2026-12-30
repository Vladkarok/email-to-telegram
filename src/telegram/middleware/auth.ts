import type { Context, NextFunction } from "grammy";
import { getConfig } from "../../config.js";
import { getDb } from "../../db/client.js";
import { upsertChat } from "../../db/repos/chats.js";
import { findUserById, upsertUser } from "../../db/repos/users.js";
import {
  HOSTED_ONBOARDING_RATE_LIMIT_MESSAGE,
  HostedOnboardingRateLimitError,
  ensureUserWithOnboardingLimit,
} from "../../abuse/hostedOnboarding.js";
import { RateLimiter } from "../../utils/rateLimit.js";
import { getMessages, localeFromTelegram } from "../../i18n/index.js";
import { CB_ALIAS_DEMO } from "../callbacks.js";
import { isPassiveGroupUpdate } from "../groupInteraction.js";

// 30 commands per minute per user; sweep idle keys every 60 s to prevent memory growth
const limiter = new RateLimiter(30, 60_000);
limiter.startSweep();

export async function authMiddleware(ctx: Context, next: NextFunction): Promise<void> {
  if (!ctx.from) return;

  // Hosted: a member who only chats in a group gets no account and takes
  // nothing from the shared signup cap. Checked before the rate limit, whose
  // reply would land in the group's conversation.
  const hosted = getConfig().appMode === "hosted";
  if (hosted && isPassiveGroupUpdate(ctx)) return;

  if (!limiter.check(String(ctx.from.id))) {
    await ctx.reply(
      getMessages(localeFromTelegram(ctx.from.language_code) ?? "en").common.tooManyRequests,
    );
    return;
  }

  const db = getDb();
  // Group members can see the creator's example button. A tap must never
  // create an account or consume a signup slot, including after erasure.
  if (ctx.callbackQuery?.data && CB_ALIAS_DEMO.pattern.test(ctx.callbackQuery.data)) {
    const user = await findUserById(db, BigInt(ctx.from.id));
    if (!user || (!hosted && !user.isAllowed)) {
      const messages = getMessages(localeFromTelegram(ctx.from.language_code) ?? "en");
      await ctx.answerCallbackQuery({ text: messages.common.accessDenied, show_alert: true });
      return;
    }
    await next();
    return;
  }
  const userData = {
    id: BigInt(ctx.from.id),
    username: ctx.from.username ?? null,
    locale: localeFromTelegram(ctx.from.language_code),
  };

  if (hosted) {
    try {
      await ensureUserWithOnboardingLimit(db, userData);
    } catch (err: unknown) {
      if (err instanceof HostedOnboardingRateLimitError) {
        await ctx.reply(HOSTED_ONBOARDING_RATE_LIMIT_MESSAGE);
        return;
      }
      throw err;
    }
    if (ctx.chat?.type === "private") {
      await upsertChat(db, {
        id: BigInt(ctx.chat.id),
        title: privateChatTitle(ctx),
        type: "private",
      });
    }
    await next();
    return;
  }

  const user = await upsertUser(db, userData);
  if (!user.isAllowed) {
    await ctx.reply("⛔ Access denied. You are not authorized to use this bot.");
    return;
  }

  await next();
}

function privateChatTitle(ctx: Context): string {
  const name = [ctx.from?.first_name, ctx.from?.last_name].filter(Boolean).join(" ");
  return `${name || ctx.from?.username || ctx.from?.id} (DM)`;
}
