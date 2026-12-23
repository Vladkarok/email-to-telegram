import { InlineKeyboard } from "grammy";
import { CB_ADD_RULE, CB_SKIP_ALIAS, CB_NEW_CANCEL, CB_QUICK_ALLOW_RULES } from "../callbacks.js";
import type { CommandContext, Context } from "grammy";
import { getDb } from "../../db/client.js";
import { FIRST_MAIL_WINDOW_MINUTES } from "../../db/repos/aliasActivation.js";
import { findChatById } from "../../db/repos/chats.js";
import { getConfig } from "../../config.js";
import { ACCEPTABLE_USE_URL } from "../projectLinks.js";
import { higherLimitsContactLine } from "../../billing/selfServe.js";
import { hasActiveHostedUser, type LimitResult } from "../../billing/limits.js";
import {
  afterRejection,
  clearPendingOnMessage,
  clearPromptEnded,
  setPending,
  type PendingNewEmail,
} from "../session.js";
import { canManageChat } from "../authorization.js";
import { escapeHtml } from "../../utils/html.js";
import { HOSTED_ALIAS_CREATE_RATE_LIMIT_MESSAGE } from "../../abuse/hostedAliasCreation.js";
import { ALIAS_IMPERSONATION_MESSAGE } from "../../abuse/aliasImpersonationGuard.js";
import { createAliasForChat, type AliasCreationResult } from "../../aliases/creation.js";
import { DEFAULT_LOCALE, getMessages, resolveLocale, type Locale } from "../../i18n/index.js";
import { recordAliasNameAttempt, type AliasNameAttempt } from "../../observability/metrics.js";
import { buildNewAliasKeyboard } from "../senderIntent.js";
import { promptText } from "../promptHint.js";

/**
 * Quick-pick allow-rule domains on the add-rule prompt. google.com comes
 * first: Gmail's forwarding confirmation is sent from it. No gmail.com: it
 * would let every Gmail user write to the alias, and forwarded mail keeps
 * its original sender, so it does not help forwarding either.
 */
const QUICK_ALLOW_DOMAINS = ["google.com", "github.com"] as const;

export function buildQuickAllowKeyboard(
  aliasId: string,
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  const messages = getMessages(locale);
  const keyboard = new InlineKeyboard();
  for (const domain of QUICK_ALLOW_DOMAINS) {
    keyboard.text(`🔐 ${domain}`, CB_QUICK_ALLOW_RULES.build(aliasId, domain));
  }
  keyboard.row().text(messages.newemail.customDomainButton, CB_ADD_RULE.build(aliasId));
  return keyboard;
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

  const text = promptText(messages.newemail.prompt(escapeHtml(chatTitle)), ctx.chat.type, messages);

  let promptMessageId: number | undefined;
  if (mode === "edit") {
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard });
    promptMessageId = ctx.callbackQuery?.message?.message_id;
  } else {
    promptMessageId = (await ctx.reply(text, { parse_mode: "HTML", reply_markup: keyboard }))
      .message_id;
  }
  // Set once the prompt is on screen, so a failed send leaves no prompt behind.
  // A DM menu message can carry a prompt again after an earlier one ended, and
  // an edited group message replaces any other member's prompt on it.
  if (promptMessageId !== undefined) {
    if (mode === "edit") clearPendingOnMessage(ctx.chat.id, promptMessageId);
    clearPromptEnded(ctx.chat.id, promptMessageId);
  }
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
  const config = getConfig();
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
    case "weekly_limit":
      await ctx.reply(
        messages.newemail.weeklyLimitReached(
          result.limit,
          new Intl.DateTimeFormat(locale, {
            day: "numeric",
            month: "long",
            timeZone: "UTC",
          }).format(result.nextAt),
          messages.common.acceptableUse(ACCEPTABLE_USE_URL),
        ),
        { parse_mode: "HTML", link_preview_options: { is_disabled: true } },
      );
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

  await ctx.reply(messages.newemail.created(fullAddress, chatNote, FIRST_MAIL_WINDOW_MINUTES), {
    parse_mode: "HTML",
    reply_markup: buildNewAliasKeyboard(alias.id, locale, { waiting: true }),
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
    const text = messages.newemail.aliasLimitReached(
      limit.used,
      limit.limit ?? 0,
      higherLimitsContactLine(getConfig(), messages),
    );
    await ctx.reply(text, { parse_mode: "HTML" });
    return;
  }

  await ctx.reply(getMessages(await resolveLocale(ctx, getDb())).common.aliasCreationUnavailable);
}
