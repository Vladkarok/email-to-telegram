import { InlineKeyboard, type Context } from "grammy";
import { addAllowRuleForOwner } from "../aliases/allowRules.js";
import type { getDb } from "../db/client.js";
import { bounceAwaitsResend, FIRST_MAIL_WINDOW_MINUTES } from "../db/repos/aliasActivation.js";
import { removeAllowRule } from "../db/repos/allowRules.js";
import { findChatById } from "../db/repos/chats.js";
import type { EmailAddress } from "../db/schema.js";
import {
  DEFAULT_LOCALE,
  getMessages,
  resolveLocale,
  type Locale,
  type Messages,
} from "../i18n/index.js";
import { recordSenderIntent, type SenderIntent } from "../observability/metrics.js";
import { escapeHtml } from "../utils/html.js";
import { parseAllowValue, type ParsedAllowValue } from "./allowValue.js";
import {
  CB_ADD_RULE,
  CB_ALIAS_DETAIL,
  CB_FIRST_MAIL_OPEN,
  CB_SENDER_INTENT,
  CB_SENDER_INTENT_BACK,
} from "./callbacks.js";
import { replyForAllowRuleLimitFailure } from "./commands/allow.js";

/**
 * "Who will send to this address?", one tap from the alias-created message. An alias
 * without an allow rule accepts at most its first mail; each answer asks for the one
 * value it needs and saves the rules, so the user leaves with a working
 * address and, for an own or Gmail address, a test they can send right away.
 */

export const SENDER_INTENT_BY_CODE = { o: "own", g: "gmail", a: "app" } as const;

/** Gmail sends its forwarding confirmation code from this domain. */
const GMAIL_CONFIRMATION_DOMAIN: ParsedAllowValue = {
  normalized: "google.com",
  matchType: "domain",
};

/**
 * The next step of an alias that allows no sender yet: wait for the first
 * mail, or open the question below for someone who knows the sender.
 * `waiting` is for an alias that waits already: the button waits longer.
 */
export function buildNewAliasKeyboard(
  aliasId: string,
  locale: Locale = DEFAULT_LOCALE,
  { waiting = false }: { waiting?: boolean } = {},
): InlineKeyboard {
  const messages = getMessages(locale);
  return new InlineKeyboard()
    .text(
      waiting
        ? messages.firstMail.waitAgainButton(FIRST_MAIL_WINDOW_MINUTES)
        : messages.firstMail.acceptButton,
      CB_FIRST_MAIL_OPEN.build(aliasId),
    )
    .row()
    .text(messages.firstMail.nameSenderButton, CB_SENDER_INTENT_BACK.build(aliasId))
    .row()
    .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(aliasId));
}

/** Every way to say who will send. */
export function buildSenderIntentKeyboard(
  aliasId: string,
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  const messages = getMessages(locale);
  return new InlineKeyboard()
    .text(messages.firstMail.acceptButton, CB_FIRST_MAIL_OPEN.build(aliasId))
    .row()
    .text(messages.senderIntent.ownButton, CB_SENDER_INTENT.build(aliasId, "o"))
    .row()
    .text(messages.senderIntent.gmailButton, CB_SENDER_INTENT.build(aliasId, "g"))
    .row()
    .text(messages.senderIntent.appButton, CB_SENDER_INTENT.build(aliasId, "a"))
    .row()
    .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(aliasId));
}

/** The prompt for one answer; `fullAddress` is already HTML-escaped. */
export function senderIntentPrompt(
  messages: Messages,
  intent: SenderIntent,
  fullAddress: string,
): string {
  switch (intent) {
    case "own":
      return messages.senderIntent.ownPrompt(fullAddress);
    case "gmail":
      return messages.senderIntent.gmailPrompt(fullAddress);
    case "app":
      return messages.senderIntent.appPrompt(fullAddress);
  }
}

/** An own or Gmail address is one exact address; a service may be a domain. */
export function parseSenderIntentAnswer(
  intent: SenderIntent,
  text: string,
): ParsedAllowValue | null {
  const parsed = parseAllowValue(text);
  if (!parsed) return null;
  if (intent !== "app" && parsed.matchType !== "exact_email") return null;
  return parsed;
}

/**
 * Saves the answer as allow rules (a Gmail answer adds google.com too) and
 * says what to do next. A rule that already exists counts as saved. Both
 * Gmail rules or neither: when the plan's rule limit stops the second, the
 * first is taken back. False when the limit stopped it; the limit reply is
 * sent.
 */
export async function saveSenderIntent(
  ctx: Context,
  db: ReturnType<typeof getDb>,
  alias: Pick<EmailAddress, "id" | "localPart" | "createdBy" | "fullAddress" | "chatId">,
  intent: SenderIntent,
  answer: ParsedAllowValue,
): Promise<boolean> {
  const rules = intent === "gmail" ? [answer, GMAIL_CONFIRMATION_DOMAIN] : [answer];
  const added: ParsedAllowValue[] = [];
  for (const rule of rules) {
    const outcome = await addAllowRuleForOwner(db, alias, rule);
    if (outcome.kind === "limit") {
      for (const done of added) {
        await removeAllowRule(db, { emailAddressId: alias.id, matchValue: done.normalized });
      }
      await replyForAllowRuleLimitFailure(ctx, alias.fullAddress, outcome.limit);
      return false;
    }
    if (outcome.kind === "added") added.push(rule);
  }
  recordSenderIntent(intent, "saved");

  const locale = await resolveLocale(ctx, db);
  const messages = getMessages(locale);
  const address = escapeHtml(alias.fullAddress);
  const sender = escapeHtml(answer.normalized);
  const where = await deliveryChatName(ctx.chat?.id, db, alias.chatId, messages);
  const text =
    intent === "own"
      ? messages.senderIntent.ownSaved(address, sender, where)
      : intent === "gmail"
        ? messages.senderIntent.gmailSaved(address, sender, where)
        : messages.senderIntent.appSaved(address, sender, where);
  // As for any rule added by hand: mail it would have let through may have
  // bounced already. The hint is optional; a failed lookup must not stop the reply.
  const resend = added.length > 0 && (await bounceAwaitsResend(db, alias.id).catch(() => false));
  const keyboard = new InlineKeyboard()
    .text(messages.senderIntent.addSenderButton, CB_ADD_RULE.build(alias.id))
    .row()
    .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(alias.id));
  await ctx.reply(resend ? `${text}\n\n${messages.allowCommand.resendHint}` : text, {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });
  return true;
}

/**
 * Where the alias delivers, as a message sent in `currentChatId` names it:
 * "this chat" when that is the delivery chat, else the chat's title (an alias made in a DM
 * for a group delivers to the group).
 */
export async function deliveryChatName(
  currentChatId: number | undefined,
  db: ReturnType<typeof getDb>,
  chatId: bigint,
  messages: Messages,
): Promise<string> {
  if (currentChatId !== undefined && BigInt(currentChatId) === chatId) {
    return messages.senderIntent.thisChat;
  }
  const chat = await findChatById(db, chatId).catch(() => null);
  // Unknown title: never "this chat", which here is not where mail goes.
  return chat?.title ? `<b>${escapeHtml(chat.title)}</b>` : messages.senderIntent.aliasChat;
}
