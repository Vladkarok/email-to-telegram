import { InlineKeyboard } from "grammy";
import {
  CB_BILLING_UPGRADE,
  CB_ALIAS_DETAIL,
  CB_QUICK_ALLOW,
  CB_ADD_RULE,
  CB_SKIP_ALIAS,
  CB_NEW_CANCEL,
  CB_QUICK_ALLOW_RULES,
} from "../callbacks.js";
import type { CommandContext, Context } from "grammy";
import { getDb } from "../../db/client.js";
import { findChatById } from "../../db/repos/chats.js";
import { loadConfig } from "../../config.js";
import { limitReplyUpsell } from "../../billing/selfServe.js";
import { hasActiveHostedUser, type LimitResult } from "../../billing/limits.js";
import { afterRejection, clearPromptEnded, setPending, type PendingNewEmail } from "../session.js";
import { canManageChat } from "../authorization.js";
import { escapeHtml } from "../../utils/html.js";
import { HOSTED_ALIAS_CREATE_RATE_LIMIT_MESSAGE } from "../../abuse/hostedAliasCreation.js";
import { ALIAS_IMPERSONATION_MESSAGE } from "../../abuse/aliasImpersonationGuard.js";
import { createAliasForChat, type AliasCreationResult } from "../../aliases/creation.js";
import { DEFAULT_LOCALE, getMessages, resolveLocale, type Locale } from "../../i18n/index.js";
import { recordAliasNameAttempt, type AliasNameAttempt } from "../../observability/metrics.js";

/**
 * Quick-pick allow-rule domains shown right after alias creation. google.com
 * comes first: Gmail's forwarding confirmation is sent from it, and the
 * creation message tells users to allow it before turning forwarding on.
 */
const QUICK_ALLOW_DOMAINS = ["google.com", "github.com", "gmail.com"] as const;

export function buildQuickAllowKeyboard(
  aliasId: string,
  returnTo: "detail" | "rules" = "detail",
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  const messages = getMessages(locale);
  const keyboard = new InlineKeyboard();
  for (const domain of QUICK_ALLOW_DOMAINS) {
    const callback =
      returnTo === "rules"
        ? CB_QUICK_ALLOW_RULES.build(aliasId, domain)
        : CB_QUICK_ALLOW.build(aliasId, domain);
    keyboard.text(`🔐 ${domain}`, callback);
  }
  keyboard.row().text(messages.newemail.customDomainButton, CB_ADD_RULE.build(aliasId));
  return keyboard;
}

export function appendAliasManageButton(
  keyboard: InlineKeyboard,
  aliasId: string,
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  return keyboard
    .row()
    .text(getMessages(locale).newemail.manageAliasButton, CB_ALIAS_DETAIL.build(aliasId));
}

export async function promptForEmailAliasName(
  ctx: Context,
  chatId: bigint,
  chatTitle: string,
  messageThreadId: bigint | null,
  mode: "reply" | "edit",
): Promise<void> {
  if (!ctx.from || !ctx.chat) return;
  const userId = ctx.from.id;
  const messages = getMessages(await resolveLocale(ctx, getDb()));

  const keyboard = new InlineKeyboard()
    .text(messages.newemail.autoNameButton, CB_SKIP_ALIAS.build(chatId))
    .row()
    .text(messages.newemail.cancelButton, CB_NEW_CANCEL.build(userId));

  const text = messages.newemail.prompt(escapeHtml(chatTitle));

  let promptMessageId: number | undefined;
  if (mode === "edit") {
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard });
    promptMessageId = ctx.callbackQuery?.message?.message_id;
  } else {
    promptMessageId = (await ctx.reply(text, { parse_mode: "HTML", reply_markup: keyboard }))
      .message_id;
  }
  // Set once the prompt is on screen, so a failed send leaves no prompt behind.
  // A DM menu message can carry a prompt again after an earlier one ended.
  if (promptMessageId !== undefined) clearPromptEnded(ctx.chat.id, promptMessageId);
  setPending(userId, {
    action: "newemail",
    chatId,
    chatTitle,
    messageThreadId,
    promptChatId: ctx.chat.id,
    promptMessageId,
  });
}

/**
 * Creation outcomes the user fixes by sending another name. The name prompt
 * stays open after these; every other outcome ends it.
 */
const NAME_REJECTIONS: ReadonlySet<AliasCreationResult["kind"]> = new Set([
  "name_too_long",
  "invalid_name",
  "impersonation",
  "name_cooldown",
  "name_taken",
]);

export function isNameRejection(result: AliasCreationResult): boolean {
  return NAME_REJECTIONS.has(result.kind);
}

export async function newemailHandler(ctx: CommandContext<Context>): Promise<void> {
  if (!ctx.from) return;

  const rawName = ctx.match.trim();
  const db = getDb();
  const acting = BigInt(ctx.from.id);

  // The alias goes to the chat (and forum topic) the command was sent in.
  const targetChatId = BigInt(ctx.chat.id);
  const targetThreadId = forumTopicOf(ctx.message);
  const targetChatTitle = (await findChatById(db, targetChatId))?.title;

  if (rawName.length === 0) {
    const messages = getMessages(await resolveLocale(ctx, db));
    if (!(await hasActiveHostedUser(db, acting))) {
      await replyForAliasLimitFailure(ctx, { ok: false, code: "subscription_inactive" });
      return;
    }

    if (!(await canManageChat(ctx.api, ctx.from.id, targetChatId, { fresh: true }))) {
      await ctx.reply(messages.common.accessDenied);
      return;
    }

    await promptForEmailAliasName(
      ctx,
      targetChatId,
      targetChatTitle ?? "this chat",
      targetThreadId,
      "reply",
    );
    return;
  }

  if (!(await hasActiveHostedUser(db, acting))) {
    await replyForAliasLimitFailure(ctx, { ok: false, code: "subscription_inactive" });
    return;
  }

  if (!(await canManageChat(ctx.api, ctx.from.id, targetChatId, { fresh: true }))) {
    await ctx.reply(getMessages(await resolveLocale(ctx, db)).common.accessDenied);
    return;
  }

  // In a DM, a turned-down name opens the name prompt, so the user can just
  // send another name. Not in a group, where the next message is likely
  // meant for the other members.
  const canRetry = ctx.chat.type === "private";
  const result = await createEmailAlias(
    ctx,
    rawName,
    targetChatId,
    targetThreadId,
    targetChatTitle,
    { canRetry },
  );
  if (canRetry && result && isNameRejection(result)) {
    const reopened = afterRejection({
      action: "newemail",
      chatId: targetChatId,
      chatTitle: targetChatTitle ?? "",
      messageThreadId: targetThreadId,
      promptChatId: ctx.chat.id,
    } satisfies PendingNewEmail);
    if (reopened) setPending(ctx.from.id, reopened);
  }
}

/** The forum topic a message sits in; null outside a forum topic (a reply thread is not one). */
export function forumTopicOf(
  message: { is_topic_message?: boolean; message_thread_id?: number } | undefined,
): bigint | null {
  return message?.is_topic_message && message.message_thread_id !== undefined
    ? BigInt(message.message_thread_id)
    : null;
}

export async function createEmailAlias(
  ctx: Context,
  rawName: string,
  chatId: bigint,
  threadId: bigint | null,
  chatTitle: string | undefined,
  {
    attempt = "first",
    canRetry = false,
  }: {
    attempt?: AliasNameAttempt;
    /** A turned-down name leaves the prompt open; the reply says to send another. */
    canRetry?: boolean;
  } = {},
): Promise<AliasCreationResult | null> {
  if (!ctx.from) return null;
  const config = loadConfig();
  const locale = await resolveLocale(ctx, getDb());

  const result = await createAliasForChat(
    getDb(),
    {
      createdBy: BigInt(ctx.from.id),
      chatId,
      threadId,
      requestedName: rawName.length > 0 ? rawName : null,
    },
    config,
  );
  recordAliasNameAttempt(
    result.kind === "created" ? "created" : isNameRejection(result) ? "rejected" : "failed",
    attempt,
  );
  await replyForAliasCreation(ctx, result, chatTitle, locale, { canRetry });
  return result;
}

/** The reply for each creation outcome. Exported for the reply-mapping tests. */
export async function replyForAliasCreation(
  ctx: Context,
  result: AliasCreationResult,
  chatTitle: string | undefined,
  locale: Locale,
  { canRetry = false }: { canRetry?: boolean } = {},
): Promise<void> {
  const messages = getMessages(locale);
  const rejection = (text: string): Promise<unknown> =>
    ctx.reply(canRetry ? `${text}\n\n${messages.newemail.retryHint}` : text);
  switch (result.kind) {
    case "name_too_long":
      await rejection(messages.newemail.nameTooLong);
      return;
    case "invalid_name":
      await rejection(messages.newemail.invalidName);
      return;
    case "impersonation":
      await rejection(ALIAS_IMPERSONATION_MESSAGE);
      return;
    case "name_cooldown":
      await rejection(messages.newemail.nameCooldown);
      return;
    case "limit":
      await replyForAliasLimitFailure(ctx, result.limit);
      return;
    case "chat_migrated":
      await ctx.reply(messages.newemail.chatUnavailable);
      return;
    case "rate_limited":
      await ctx.reply(HOSTED_ALIAS_CREATE_RATE_LIMIT_MESSAGE);
      return;
    case "domain_unavailable":
      await ctx.reply(messages.newemail.sharedDomainUnavailable);
      return;
    case "name_taken":
      await rejection(messages.newemail.nameTaken);
      return;
    case "no_unique_name":
      await ctx.reply(messages.newemail.uniqueNameFailed);
      return;
    case "created":
      break;
  }

  const alias = result.alias;
  const chatNote = chatTitle ? messages.newemail.deliveringTo(escapeHtml(chatTitle)) : "";
  const fullAddress = alias.fullAddress;

  const keyboard = appendAliasManageButton(
    buildQuickAllowKeyboard(alias.id, "detail", locale),
    alias.id,
    locale,
  );

  await ctx.reply(messages.newemail.created(fullAddress, chatNote), {
    parse_mode: "HTML",
    reply_markup: keyboard,
  });
}

async function replyForAliasLimitFailure(ctx: Context, limit: LimitResult): Promise<void> {
  if (limit.ok) return;

  if (limit.code === "subscription_inactive") {
    await ctx.reply(getMessages(await resolveLocale(ctx, getDb())).common.hostedAccountInactive);
    return;
  }

  if (limit.code === "alias_limit") {
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const { upgrade, contactLine } = limitReplyUpsell(loadConfig(), messages);
    const text = messages.newemail.aliasLimitReached(
      limit.used,
      limit.limit ?? 0,
      upgrade ? messages.newemail.aliasLimitUpgrade : contactLine,
    );
    await ctx.reply(text, {
      parse_mode: "HTML",
      ...(upgrade && {
        reply_markup: new InlineKeyboard().text(
          messages.newemail.upgradePlanButton,
          CB_BILLING_UPGRADE,
        ),
      }),
    });
    return;
  }

  await ctx.reply(getMessages(await resolveLocale(ctx, getDb())).common.aliasCreationUnavailable);
}
