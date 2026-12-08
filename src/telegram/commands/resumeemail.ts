import type { CommandContext, Context } from "grammy";
import { getDb } from "../../db/client.js";
import { updateAliasStatus } from "../../db/repos/aliases.js";
import { countAllowRulesByAliasIds } from "../../db/repos/allowRules.js";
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

  if (alias.status === "active") {
    await ctx.reply(messages.aliasActions.alreadyActive(escapeHtml(alias.fullAddress)), {
      parse_mode: "HTML",
    });
    return;
  }

  // An alias with no allow rule still rejects every mail, so "delivered
  // again" would be false; ask who will send instead.
  const ruleCount = (await countAllowRulesByAliasIds(getDb(), [alias.id])).get(alias.id) ?? 0;
  await updateAliasStatus(getDb(), alias.id, "active");
  if (ruleCount === 0) {
    await ctx.reply(messages.aliasActions.resumedNoRules(escapeHtml(alias.fullAddress)), {
      parse_mode: "HTML",
      reply_markup: buildSenderIntentKeyboard(alias.id, locale),
    });
    return;
  }
  await ctx.reply(messages.aliasActions.resumed(escapeHtml(alias.fullAddress)), {
    parse_mode: "HTML",
  });
}
