/**
 * "Accept the first mail": a new alias rejects everything until it has an
 * allow rule, and typing the right sender is where most people stop. The
 * button opens a short window in which one authenticated mail gets in without
 * a rule; under that mail the bot offers to allow its sender with one tap.
 *
 * The window itself is checked and closed by the queue stage
 * (email/inboundAdmission/queue.ts), with the mail's delivery log.
 */
import { InlineKeyboard, type Api, type CallbackQueryContext, type Context } from "grammy";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type { Logger } from "pino";
import { addAllowRuleForOwner } from "../aliases/allowRules.js";
import { getDb } from "../db/client.js";
import {
  clearFirstMailOffer,
  FIRST_MAIL_WINDOW_MINUTES,
  findFirstMailOffer,
  openFirstMailWindow,
} from "../db/repos/aliasActivation.js";
import { findAliasById } from "../db/repos/aliases.js";
import { findUserById } from "../db/repos/users.js";
import type * as schema from "../db/schema.js";
import type { DeliveryRoute } from "../email/deliveryRoute.js";
import { DEFAULT_LOCALE, getMessages, normalizeLocale, resolveLocale } from "../i18n/index.js";
import { recordSenderIntent } from "../observability/metrics.js";
import { parseAllowValue } from "../telegram/allowValue.js";
import {
  CB_ADD_RULE,
  CB_ALIAS_DETAIL,
  CB_FIRST_MAIL_ALLOW,
  CB_FIRST_MAIL_OPEN,
  CB_SENDER_INTENT_BACK,
} from "../telegram/callbacks.js";
import { replyForAllowRuleLimitFailure } from "../telegram/commands/allow.js";
import { assertAliasAccess, assertHostedAliasReady } from "../telegram/middleware/authorization.js";
import { deliveryChatName } from "../telegram/senderIntent.js";
import { escapeHtml } from "../utils/html.js";
import { getLogger } from "../utils/logger.js";

type Db = NodePgDatabase<typeof schema>;

/** sf:{aliasId} — opens the window and says what to do next. */
export async function firstMailOpenCallback(ctx: CallbackQueryContext<Context>): Promise<void> {
  const aliasId = ctx.match[1] ?? "";
  if (!(await assertHostedAliasReady(ctx, aliasId))) return;
  if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
  const db = getDb();
  const alias = await findAliasById(db, aliasId);
  const locale = await resolveLocale(ctx, db);
  const messages = getMessages(locale);
  if (!alias || !(await openFirstMailWindow(db, aliasId))) {
    await ctx.answerCallbackQuery({ text: messages.firstMail.notActive, show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery(messages.firstMail.waitingToast(FIRST_MAIL_WINDOW_MINUTES));
  recordSenderIntent("first", "picked");
  const where = await deliveryChatName(ctx.chat?.id, db, alias.chatId, messages);
  await ctx
    .editMessageText(
      messages.firstMail.waiting(escapeHtml(alias.fullAddress), FIRST_MAIL_WINDOW_MINUTES, where),
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text(
            messages.firstMail.waitAgainButton(FIRST_MAIL_WINDOW_MINUTES),
            CB_FIRST_MAIL_OPEN.build(aliasId),
          )
          .row()
          .text(messages.firstMail.nameSenderButton, CB_SENDER_INTENT_BACK.build(aliasId))
          .row()
          .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(aliasId)),
      },
    )
    // A second tap leaves the text as it is, which Telegram reports as an error.
    .catch(() => {});
}

/**
 * Once a mail is delivered: offers to allow its sender when it was the first
 * mail of a window. Goes to the chat the mail went to, as a reply to it. Best
 * effort: without the offer the sender's next mail brings a rejected-sender
 * notice, which has a one-tap allow of its own.
 */
export async function offerFirstMailSender(
  db: Db,
  api: Api,
  input: {
    log: Logger;
    deliveryLogId: string;
    route: Pick<DeliveryRoute, "chatId" | "threadId">;
    replyToMessageId?: number;
  },
): Promise<void> {
  try {
    const offer = await findFirstMailOffer(db, input.deliveryLogId);
    if (!offer) return;
    const alias = await findAliasById(db, offer.aliasId);
    if (!alias) return;
    const owner = await findUserById(db, alias.createdBy);
    const messages = getMessages(normalizeLocale(owner?.locale) ?? DEFAULT_LOCALE);
    await api.sendMessage(
      input.route.chatId.toString(),
      messages.firstMail.offer(escapeHtml(alias.fullAddress), escapeHtml(offer.sender)),
      {
        parse_mode: "HTML",
        ...(input.route.threadId !== null
          ? { message_thread_id: Number(input.route.threadId) }
          : {}),
        ...(input.replyToMessageId !== undefined
          ? {
              reply_parameters: {
                message_id: input.replyToMessageId,
                allow_sending_without_reply: true,
              },
            }
          : {}),
        reply_markup: new InlineKeyboard()
          .text(
            messages.activationNotice.allowDomainButton(offer.sender),
            CB_FIRST_MAIL_ALLOW.build(input.deliveryLogId),
          )
          .row()
          .text(messages.firstMail.nameSenderButton, CB_ADD_RULE.build(alias.id)),
      },
    );
    recordSenderIntent("first", "offered");
  } catch (err: unknown) {
    input.log.warn({ err, deliveryLogId: input.deliveryLogId }, "first_mail.offer_failed");
  }
}

/** fm:{deliveryLogId} — allows the sender of the first mail. */
export async function firstMailAllowCallback(ctx: CallbackQueryContext<Context>): Promise<void> {
  const deliveryLogId = ctx.match[1] ?? "";
  const db = getDb();
  const messages = getMessages(await resolveLocale(ctx, db));
  const offer = await findFirstMailOffer(db, deliveryLogId);
  if (!offer) {
    await ctx.answerCallbackQuery({ text: messages.activationNotice.expired, show_alert: true });
    return;
  }
  if (!(await assertHostedAliasReady(ctx, offer.aliasId))) return;
  if (!(await assertAliasAccess(ctx, offer.aliasId, { fresh: true }))) return;
  const alias = await findAliasById(db, offer.aliasId);
  const rule = parseAllowValue(offer.sender);
  if (!alias || !rule) {
    await ctx.answerCallbackQuery({ text: messages.activationNotice.expired, show_alert: true });
    return;
  }
  await ctx.answerCallbackQuery();

  const outcome = await addAllowRuleForOwner(db, alias, rule);
  if (outcome.kind === "limit") {
    await replyForAllowRuleLimitFailure(ctx, alias.fullAddress, outcome.limit);
    return;
  }
  // The offer is spent; a failure here only leaves a button that adds nothing new.
  await clearFirstMailOffer(db, deliveryLogId).catch((err: unknown) => {
    getLogger().warn({ err, aliasId: alias.id }, "first_mail.clear_failed");
  });
  if (outcome.kind === "added") recordSenderIntent("first", "saved");

  const where = await deliveryChatName(ctx.chat?.id, db, alias.chatId, messages);
  await ctx
    .editMessageText(
      messages.senderIntent.appSaved(
        escapeHtml(alias.fullAddress),
        escapeHtml(rule.normalized),
        where,
      ),
      {
        parse_mode: "HTML",
        reply_markup: new InlineKeyboard()
          .text(messages.senderIntent.addSenderButton, CB_ADD_RULE.build(alias.id))
          .row()
          .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(alias.id)),
      },
    )
    .catch(() => {});
}
