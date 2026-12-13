import type { CallbackQueryContext, CommandContext, Context } from "grammy";
import { InlineKeyboard } from "grammy";
import { getDb } from "../../db/client.js";
import type { EmailAddress } from "../../db/schema.js";
import { updateAliasBodyDedup, updateAliasPrivacyMode } from "../../db/repos/aliases.js";
import { setAliasRenderMode } from "../../aliases/settings.js";
import { getRejectionNoticesEnabled, setRejectionNoticesEnabled } from "../../db/repos/users.js";
import { recordRejectionNoticeMute } from "../../observability/metrics.js";
import { getLogger } from "../../utils/logger.js";
import { tappedKeyboardWithout } from "../keyboardEdit.js";
import { aliasResolutionError, resolveManageableAlias } from "../aliasResolver.js";
import { escapeHtml } from "../../utils/html.js";
import {
  bodyDedupGuidance,
  privacyModeGuidance,
  settingsHelpText,
  renderModeGuidance,
} from "../renderModeGuidance.js";
import {
  CB_SET_MODE,
  CB_TOGGLE_PRIVACY_MODE,
  CB_TOGGLE_BODY_DEDUP,
  CB_ALIAS_DETAIL,
  CB_REJECTION_NOTICES_MUTE,
  CB_REJECTION_NOTICES_SET,
} from "../callbacks.js";
import { DEFAULT_LOCALE, getMessages, resolveLocale, type Locale } from "../../i18n/index.js";
import { RENDER_MODES, isRenderMode, normalizeRenderMode } from "../../email/renderer.js";

export async function settingsHandler(ctx: CommandContext<Context>): Promise<void> {
  if (!ctx.from) return;
  const parts = ctx.match.trim().split(/\s+/);
  const [aliasName, setting, value] = parts;
  const locale = await resolveLocale(ctx, getDb());
  const messages = getMessages(locale);

  if (!aliasName) {
    // The account section shows the sender's own setting, so only in their DM.
    if (ctx.chat.type !== "private") {
      await ctx.reply(settingsUsageText(locale), { parse_mode: "HTML" });
      return;
    }
    const enabled = await getRejectionNoticesEnabled(getDb(), BigInt(ctx.from.id));
    await ctx.reply(buildAccountSettingsText(enabled, locale), {
      parse_mode: "HTML",
      reply_markup: buildAccountSettingsKeyboard(enabled, locale),
    });
    return;
  }

  // `/settings notices on|off` is the account setting. Any other shape is an
  // alias command, so an alias named "notices" keeps its own settings.
  if (parts.length === 2 && aliasName === "notices" && (setting === "on" || setting === "off")) {
    const enabled = setting === "on";
    await applyRejectionNotices(BigInt(ctx.from.id), enabled, "settings");
    await ctx.reply(messages.settingsCommand.rejectionNoticesSet(enabled), {
      parse_mode: "HTML",
    });
    return;
  }

  const result = await resolveManageableAlias(
    getDb(),
    ctx.api,
    ctx.from.id,
    BigInt(ctx.chat.id),
    aliasName,
    ctx.chat.type,
  );

  if (!result.ok) {
    await ctx.reply(aliasResolutionError(result, aliasName, ctx.chat.type, locale), {
      parse_mode: "HTML",
    });
    return;
  }

  const alias = result.alias;

  if (setting && isRenderMode(setting) && !value) {
    const updated = await setAliasRenderMode(getDb(), alias.id, setting);
    if (updated.kind === "updated") {
      await ctx.reply(
        messages.settingsCommand.renderModeSet(
          escapeHtml(alias.fullAddress),
          updated.mode,
          renderModeGuidance(updated.mode, locale),
        ),
        { parse_mode: "HTML" },
      );
      return;
    }
  }

  if (setting === "dedup") {
    if (value !== "on" && value !== "off") {
      await ctx.reply(settingsUsageText(locale), { parse_mode: "HTML" });
      return;
    }
    const bodyDedupEnabled = value === "on";
    await updateAliasBodyDedup(getDb(), alias.id, bodyDedupEnabled);
    await ctx.reply(
      messages.settingsCommand.bodyDedupSet(
        escapeHtml(alias.fullAddress),
        bodyDedupEnabled,
        bodyDedupGuidance(bodyDedupEnabled, locale),
      ),
      { parse_mode: "HTML" },
    );
    return;
  }

  if (setting === "privacy") {
    if (value !== "on" && value !== "off") {
      await ctx.reply(settingsUsageText(locale), { parse_mode: "HTML" });
      return;
    }
    const privacyModeEnabled = value === "on";
    await updateAliasPrivacyMode(getDb(), alias.id, privacyModeEnabled);
    await ctx.reply(
      messages.settingsCommand.privacySet(
        escapeHtml(alias.fullAddress),
        privacyModeEnabled,
        privacyModeGuidance(privacyModeEnabled, locale),
      ),
      { parse_mode: "HTML" },
    );
    return;
  }

  if (setting) {
    await ctx.reply(settingsUsageText(locale), { parse_mode: "HTML" });
    return;
  }

  await ctx.reply(buildAliasSettingsText(alias, locale), {
    parse_mode: "HTML",
    reply_markup: buildAliasSettingsKeyboard(alias, false, locale),
  });
}

export function buildAliasSettingsText(
  alias: Pick<
    EmailAddress,
    "fullAddress" | "renderMode" | "bodyDedupEnabled" | "privacyModeEnabled"
  >,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const messages = getMessages(locale);
  return [
    messages.settingsCommand.header(escapeHtml(alias.fullAddress)),
    messages.settingsCommand.renderModeLine(alias.renderMode),
    renderModeGuidance(normalizeRenderMode(alias.renderMode), locale),
    "",
    messages.settingsCommand.privacyLine(alias.privacyModeEnabled),
    privacyModeGuidance(alias.privacyModeEnabled, locale),
    "",
    messages.settingsCommand.bodyDedupLine(alias.bodyDedupEnabled),
    bodyDedupGuidance(alias.bodyDedupEnabled, locale),
  ].join("\n");
}

export function buildAliasSettingsKeyboard(
  alias: Pick<EmailAddress, "id" | "renderMode" | "bodyDedupEnabled" | "privacyModeEnabled">,
  includeBack = false,
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  const messages = getMessages(locale);
  const keyboard = new InlineKeyboard();

  for (const mode of RENDER_MODES) {
    const current = mode === normalizeRenderMode(alias.renderMode) ? "✓ " : "";
    keyboard.text(`${current}${mode}`, CB_SET_MODE.build(alias.id, mode));
  }

  keyboard
    .row()
    .text(
      `${alias.privacyModeEnabled ? "✓" : "○"} ${messages.settingsCommand.privacyButton}`,
      CB_TOGGLE_PRIVACY_MODE.build(alias.id),
    )
    .text(
      `${alias.bodyDedupEnabled ? "✓" : "○"} ${messages.settingsCommand.bodyDedupButton}`,
      CB_TOGGLE_BODY_DEDUP.build(alias.id),
    );

  if (includeBack) {
    keyboard.row().text(messages.settingsCommand.backButton, CB_ALIAS_DETAIL.build(alias.id));
  }

  return keyboard;
}

/** Bare /settings in a DM: the usage, then the account section. */
export function buildAccountSettingsText(
  enabled: boolean,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const messages = getMessages(locale);
  return [
    settingsUsageText(locale),
    "",
    messages.settingsCommand.accountHeader,
    messages.settingsCommand.rejectionNoticesLine(enabled),
    messages.settingsCommand.rejectionNoticesGuidance,
  ].join("\n");
}

export function buildAccountSettingsKeyboard(
  enabled: boolean,
  locale: Locale = DEFAULT_LOCALE,
): InlineKeyboard {
  const messages = getMessages(locale);
  return new InlineKeyboard().text(
    `${enabled ? "✓" : "○"} ${messages.settingsCommand.rejectionNoticesButton}`,
    CB_REJECTION_NOTICES_SET.build(!enabled),
  );
}

/** Stores the account setting; a change from on to off is counted. */
async function applyRejectionNotices(
  userId: bigint,
  enabled: boolean,
  via: "notice" | "settings",
): Promise<void> {
  const changed = await setRejectionNoticesEnabled(getDb(), userId, enabled);
  if (!changed) return;
  if (!enabled) recordRejectionNoticeMute(via);
  getLogger().info({ userId: userId.toString(), enabled, via }, "rejection.notice.setting");
}

/**
 * rjn:{on|off}: the account section's toggle in bare /settings. Sets the
 * state the button names (a double tap sets it again) for the user who
 * tapped, then redraws the message. The section is only offered in a DM.
 */
export async function rejectionNoticesSetCallback(
  ctx: CallbackQueryContext<Context>,
): Promise<void> {
  if (ctx.chat?.type !== "private") {
    await ctx.answerCallbackQuery();
    return;
  }
  const enabled = ctx.match[1] === "on";
  const locale = await resolveLocale(ctx, getDb());
  await applyRejectionNotices(BigInt(ctx.from.id), enabled, "settings");
  await ctx.answerCallbackQuery(getMessages(locale).settingsCommand.rejectionNoticesToast(enabled));
  await ctx.editMessageText(buildAccountSettingsText(enabled, locale), {
    parse_mode: "HTML",
    reply_markup: buildAccountSettingsKeyboard(enabled, locale),
  });
}

/**
 * rjn:mute: "Turn off these notices" on a rejected-sender notice. The notice
 * goes to the owner's DM, so the user who taps is the owner. Turns the
 * setting off (idempotent) and drops only this button from the notice.
 */
export async function rejectionNoticesMuteCallback(
  ctx: CallbackQueryContext<Context>,
): Promise<void> {
  const locale = await resolveLocale(ctx, getDb());
  await applyRejectionNotices(BigInt(ctx.from.id), false, "notice");
  await ctx.answerCallbackQuery(getMessages(locale).rejectionNotice.turnedOffToast);
  const keyboard = tappedKeyboardWithout(ctx, (data) => data === CB_REJECTION_NOTICES_MUTE);
  if (keyboard) {
    await ctx.editMessageReplyMarkup({ reply_markup: keyboard }).catch(() => {});
  }
}

function settingsUsageText(locale: Locale = DEFAULT_LOCALE): string {
  const messages = getMessages(locale);
  // The usage lines are plain text with <placeholders>; the help is HTML.
  return [escapeHtml(messages.settingsCommand.usage), "", settingsHelpText(locale)].join("\n");
}
