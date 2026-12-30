import { InlineKeyboard, type CallbackQueryContext, type Context } from "grammy";
import { getDb } from "../db/client.js";
import { findAliasById } from "../db/repos/aliases.js";
import type { EmailAddress } from "../db/schema.js";
import { normalizeRenderMode, renderEmailForDelivery } from "../email/renderer.js";
import { getMessages, resolveLocale, type Locale, type Messages } from "../i18n/index.js";
import { recordAliasDemo } from "../observability/metrics.js";
import { escapeHtml } from "../utils/html.js";
import { getLogger } from "../utils/logger.js";
import { RateLimiter } from "../utils/rateLimit.js";
import { canManageChat } from "./authorization.js";
import { CB_ALIAS_DEMO } from "./callbacks.js";
import { classifyTelegramError, describeSendError } from "./errorClassifier.js";
import { buildNewAliasKeyboard } from "./senderIntent.js";

const previews = new RateLimiter(1, 10_000);
previews.startSweep();

// CopyTextButton accepts up to 256 characters. The creation message still
// has a selectable address when a long custom domain takes it over the limit.
function copyButton(address: string, messages: Messages) {
  return address.length <= 256 ? InlineKeyboard.copyText(messages.aliasDemo.copy, address) : null;
}

// A creator may manage a group alias from their DM. The example always
// stays where the button was tapped, never forwarded to the destination.
function demoChat(ctx: Context, alias: EmailAddress): boolean {
  const chat = ctx.chat;
  if (!chat) return false;
  if (chat.type === "private") return BigInt(chat.id) === alias.createdBy;
  if (chat.type !== "group" && chat.type !== "supergroup") return false;
  const msg = ctx.msg;
  const topic =
    msg?.is_topic_message && msg.message_thread_id !== undefined
      ? BigInt(msg.message_thread_id)
      : null;
  return BigInt(chat.id) === alias.chatId && topic === alias.messageThreadId;
}

export function buildWaitingAliasKeyboard(
  ctx: Context,
  alias: EmailAddress,
  locale: Locale,
): InlineKeyboard {
  const keyboard = buildNewAliasKeyboard(alias.id, locale, { waiting: true });
  const messages = getMessages(locale);
  const copy = copyButton(alias.fullAddress, messages);
  const demo = InlineKeyboard.text(
    messages.aliasDemo.show,
    CB_ALIAS_DEMO.build(alias.id, alias.routingVersion),
  );
  const actions = [...(copy ? [copy] : []), ...(demoChat(ctx, alias) ? [demo] : [])];
  if (actions.length) keyboard.inline_keyboard.unshift(actions);
  return keyboard;
}

function example(alias: EmailAddress, messages: Messages) {
  if (alias.privacyModeEnabled) {
    return {
      text: `<code>${escapeHtml(alias.fullAddress)}</code>\n\n${escapeHtml(messages.aliasDemo.privacy)}`,
      parseMode: "HTML" as const,
    };
  }
  return renderEmailForDelivery(
    {
      messageId: null,
      subject: messages.aliasDemo.subject,
      envelopeFrom: null,
      headerFrom: null,
      headerFromDisplay: "Email to Telegram",
      headerFromEmail: null,
      headerFromDomain: null,
      textBody: messages.aliasDemo.body,
      htmlBody: null,
      bodySha256: null,
      attachments: [],
      rawSizeBytes: 0,
    },
    normalizeRenderMode(alias.renderMode),
    alias.fullAddress,
    [],
  );
}

export async function aliasDemoCallback(ctx: CallbackQueryContext<Context>): Promise<void> {
  const db = getDb();
  const messages = getMessages(await resolveLocale(ctx, db));
  const alert = (text: string) => ctx.answerCallbackQuery({ text, show_alert: true });
  const tapped = ctx.callbackQuery.message;
  const id = ctx.match[1];
  const version = Number(ctx.match[2]);
  const actor = BigInt(ctx.from.id);
  if (!tapped || !tapped.date) {
    await alert(messages.aliasDemo.unavailable);
    return;
  }
  const initial = await findAliasById(db, id);
  if (
    !initial ||
    initial.createdBy !== actor ||
    initial.routingVersion !== version ||
    initial.status !== "active" ||
    !demoChat(ctx, initial) ||
    !(await canManageChat(ctx.api, ctx.from.id, initial.chatId, { fresh: true }))
  ) {
    await alert(messages.common.accessDenied);
    return;
  }

  // A move or pause may have completed during the Telegram permission check.
  const alias = await findAliasById(db, id);
  if (
    !alias ||
    alias.status !== "active" ||
    alias.createdBy !== actor ||
    alias.routingVersion !== version ||
    alias.chatId !== initial.chatId ||
    !demoChat(ctx, alias)
  ) {
    await alert(messages.aliasDemo.unavailable);
    return;
  }
  if (!previews.check(alias.id)) {
    await alert(messages.common.tooManyRequests);
    return;
  }

  const { text, parseMode } = example(alias, messages);
  const copy = copyButton(alias.fullAddress, messages);
  try {
    await ctx.reply(text, {
      parse_mode: parseMode,
      link_preview_options: { is_disabled: true },
      reply_markup: copy ? new InlineKeyboard([[copy]]) : undefined,
    });
  } catch (err) {
    const failure = describeSendError(err);
    recordAliasDemo("failed");
    getLogger().warn(
      { aliasId: id, code: failure.code, errorClass: classifyTelegramError(failure) },
      "alias.demo_failed",
    );
    await alert(messages.aliasDemo.failed);
    return;
  }
  recordAliasDemo("sent");
  getLogger().info({ aliasId: id }, "alias.demo_sent");
  await ctx.answerCallbackQuery();
}
