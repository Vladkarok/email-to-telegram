import { InlineKeyboard } from "grammy";
import type { Api, Context } from "grammy";
import { loadConfig } from "../../config.js";
import { getDb } from "../../db/client.js";
import { upsertChat } from "../../db/repos/chats.js";
import { upsertUser } from "../../db/repos/users.js";
import { countActiveAliasesByUser } from "../../db/repos/aliases.js";
import { recordFirstRun } from "../../observability/metrics.js";
import { CB_FIRST_ALIAS } from "../callbacks.js";
import {
  HOSTED_ONBOARDING_RATE_LIMIT_MESSAGE,
  HostedOnboardingRateLimitError,
  ensureUserWithOnboardingLimit,
} from "../../abuse/hostedOnboarding.js";
import { sendChatSelectionMenu } from "../menu/chatMenu.js";
import { getAccessibleChats } from "../authorization.js";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../../db/schema.js";
import {
  getMessages,
  localeFromTelegram,
  resolveLocale,
  type Messages,
} from "../../i18n/index.js";

type Db = NodePgDatabase<typeof schema>;

export async function startHandler(ctx: Context): Promise<void> {
  if (!ctx.from) return;
  const locale = localeFromTelegram(ctx.from.language_code) ?? "en";
  const messages = getMessages(locale);

  if (ctx.chat?.type !== "private") {
    const botUsername = ctx.me.username;
    const keyboard = new InlineKeyboard().url(
      messages.start.openDmButton,
      `https://t.me/${botUsername}?start=hi`,
    );
    await ctx.reply(messages.start.privateChatRedirect, {
      reply_markup: keyboard,
    });
    return;
  }

  // Register DM chat so it appears in selection menus
  const db = getDb();
  if (loadConfig().appMode === "hosted") {
    try {
      await ensureUserWithOnboardingLimit(db, {
        id: BigInt(ctx.from.id),
        username: ctx.from.username ?? null,
        locale,
      });
    } catch (err: unknown) {
      if (err instanceof HostedOnboardingRateLimitError) {
        await ctx.reply(HOSTED_ONBOARDING_RATE_LIMIT_MESSAGE);
        return;
      }
      throw err;
    }
  } else {
    await upsertUser(db, {
      id: BigInt(ctx.from.id),
      username: ctx.from.username ?? null,
      locale,
    });
  }

  const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ");
  await upsertChat(db, {
    id: BigInt(ctx.chat.id),
    title: messages.start.dmTitle(name),
    type: "private",
  });

  if (await isFirstRun(db, ctx.api, ctx.from.id)) {
    // The language picked with /language, as the name prompt after it uses.
    await sendFirstRunWelcome(ctx, getMessages(await resolveLocale(ctx, db)));
    return;
  }

  await sendChatSelectionMenu(ctx, db, { welcome: true });
  await ctx.reply(`${messages.start.privacyDisclaimer}\n\n${messages.common.languageHint}`);
}

/**
 * No alias of their own and no group to manage: the chat list would offer
 * only this DM, so the user gets one button that opens its name prompt.
 */
export async function isFirstRun(db: Db, api: Api, userId: number): Promise<boolean> {
  if ((await countActiveAliasesByUser(db, BigInt(userId))) > 0) return false;
  const chats = await getAccessibleChats(db, api, userId);
  return chats.every((chat) => chat.type === "private");
}

async function sendFirstRunWelcome(ctx: Context, messages: Messages): Promise<void> {
  const keyboard = new InlineKeyboard().text(messages.start.createFirstButton, CB_FIRST_ALIAS);
  await ctx.reply(
    `${messages.start.firstRunWelcome}\n\n${messages.start.privacyDisclaimer}\n\n${messages.common.languageHint}`,
    { reply_markup: keyboard },
  );
  recordFirstRun("shown");
}
