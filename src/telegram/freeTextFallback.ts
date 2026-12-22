import { InlineKeyboard, type Context, type MiddlewareFn } from "grammy";
import { getDb } from "../db/client.js";
import { getMessages, resolveLocale } from "../i18n/index.js";
import { RateLimiter } from "../utils/rateLimit.js";
import { CB_ALIAS_LIST, CB_CHAT_SELECTION, CB_NEW_EMAIL } from "./callbacks.js";

/** Forwarded batches and long pastes arrive as several messages at once. */
const BURST_MS = 5_000;

/**
 * Last text handler: a DM message that is no command and answers no prompt
 * gets the main actions as buttons, once per burst. Groups stay silent, since
 * the text there is meant for the other members.
 */
export function createFreeTextFallback(): MiddlewareFn<Context> {
  const bursts = new RateLimiter(1, BURST_MS);
  bursts.startSweep();

  return async (ctx, next) => {
    const text = ctx.message?.text;
    if (ctx.chat?.type !== "private" || text === undefined || text.startsWith("/")) return next();
    if (!bursts.check(String(ctx.chat.id))) return;

    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const chatId = BigInt(ctx.chat.id);
    await ctx.reply(messages.freeText.hint, {
      reply_markup: new InlineKeyboard()
        .text(messages.chatMenu.newEmailButton, CB_NEW_EMAIL.build(chatId))
        .text(messages.chatMenu.listEmailsButton, CB_ALIAS_LIST.build(chatId))
        .row()
        .text(messages.freeText.allChatsButton, CB_CHAT_SELECTION),
    });
  };
}
