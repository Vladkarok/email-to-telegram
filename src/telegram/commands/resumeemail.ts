import type { CommandContext, Context } from "grammy";
import { getDb } from "../../db/client.js";
import { resumeAlias } from "../../aliases/settings.js";
import { aliasResolutionError, resolveManageableAlias } from "../aliasResolver.js";
import { escapeHtml } from "../../utils/html.js";
import { getMessages, resolveLocale } from "../../i18n/index.js";
import { buildSenderIntentKeyboard } from "../senderIntent.js";

export async function resumeemailHandler(ctx: CommandContext<Context>): Promise<void> {
  if (!ctx.from) return;
  const aliasName = ctx.match.trim();
  const locale = await resolveLocale(ctx, getDb());
  const messages = getMessages(locale);

  if (!aliasName) {
    await ctx.reply(messages.aliasActions.resumeUsage);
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
  const address = escapeHtml(alias.fullAddress);
  const resumed = await resumeAlias(getDb(), alias.id);
  if (resumed.kind === "not_found") {
    await ctx.reply(messages.common.aliasNotFound);
    return;
  }
  if (resumed.kind === "already_active") {
    await ctx.reply(messages.aliasActions.alreadyActive(address), { parse_mode: "HTML" });
    return;
  }
  // An alias with no allow rule still rejects every mail, so "delivered
  // again" would be false; ask who will send instead.
  if (!resumed.hasAllowRules) {
    await ctx.reply(messages.aliasActions.resumedNoRules(address), {
      parse_mode: "HTML",
      reply_markup: buildSenderIntentKeyboard(alias.id, locale),
    });
    return;
  }
  await ctx.reply(messages.aliasActions.resumed(address), { parse_mode: "HTML" });
}
