import type { CommandContext, Context } from "grammy";
import { getDb } from "../../db/client.js";
import { pauseAlias } from "../../aliases/settings.js";
import { aliasResolutionError, resolveManageableAlias } from "../aliasResolver.js";
import { escapeHtml } from "../../utils/html.js";
import { getMessages, resolveLocale } from "../../i18n/index.js";

export async function pauseemailHandler(ctx: CommandContext<Context>): Promise<void> {
  if (!ctx.from) return;
  const aliasName = ctx.match.trim();
  const locale = await resolveLocale(ctx, getDb());
  const messages = getMessages(locale);

  if (!aliasName) {
    await ctx.reply(messages.aliasActions.pauseUsage);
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
  const paused = await pauseAlias(getDb(), alias.id);
  if (paused.kind === "not_found") {
    await ctx.reply(messages.common.aliasNotFound);
    return;
  }
  const reply =
    paused.kind === "already_paused"
      ? messages.aliasActions.alreadyPaused(address)
      : messages.aliasActions.paused(address);
  await ctx.reply(reply, { parse_mode: "HTML" });
}
