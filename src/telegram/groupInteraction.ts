import { Context } from "grammy";
import { getPending } from "./session.js";

/**
 * Commands handled after auth, as registered in bot.ts. In a group the bot
 * also sees commands meant for other bots; those are not on this list.
 */
export const ACCOUNT_COMMANDS = [
  "newemail",
  "listemail",
  "deleteemail",
  "pauseemail",
  "resumeemail",
  "settings",
  "allow",
  "label",
  "help",
  "language",
  "plan",
  "usage",
  "billing",
  "donate",
] as const;

const isAccountCommand = Context.has.command([...ACCOUNT_COMMANDS]);

/**
 * True for a group update that is not meant for the bot: anything but one of
 * its commands, a button tap, or text from a user whose prompt is open in
 * this chat. No handler after auth acts on such an update.
 */
export function isPassiveGroupUpdate(ctx: Context): boolean {
  if (ctx.chat?.type !== "group" && ctx.chat?.type !== "supergroup") return false;
  if (ctx.callbackQuery || isAccountCommand(ctx)) return false;
  const answersPrompt =
    ctx.from !== undefined &&
    ctx.message?.text !== undefined &&
    getPending(ctx.from.id)?.promptChatId === ctx.chat.id;
  return !answersPrompt;
}
