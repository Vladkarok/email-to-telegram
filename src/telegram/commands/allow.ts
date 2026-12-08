import { InlineKeyboard } from "grammy";
import type { CommandContext, Context } from "grammy";
import { CB_BILLING_UPGRADE } from "../callbacks.js";
import { loadConfig } from "../../config.js";
import { bounceAwaitsResend } from "../../db/repos/aliasActivation.js";
import { limitReplyUpsell } from "../../billing/selfServe.js";
import { getDb } from "../../db/client.js";
import type { EmailAddress } from "../../db/schema.js";
import { removeAllowRule, listAllowRules } from "../../db/repos/allowRules.js";
import { hasActiveHostedUser, type LimitResult } from "../../billing/limits.js";
import { addAllowRuleForOwner } from "../../aliases/allowRules.js";
import { parseAllowValue } from "../allowValue.js";
import { escapeHtml } from "../../utils/html.js";
import { getMessages, resolveLocale } from "../../i18n/index.js";
import { aliasResolutionError, resolveManageableAlias } from "../aliasResolver.js";
import { allowRuleIcon } from "../allowRuleDisplay.js";

export async function allowHandler(ctx: CommandContext<Context>): Promise<void> {
  const parts = ctx.match.trim().split(/\s+/).filter(Boolean);
  const [subcommand, aliasName, value] = parts;

  const db = getDb();
  const locale = await resolveLocale(ctx, db);
  const messages = getMessages(locale);

  if (!subcommand || !["add", "remove", "list"].includes(subcommand)) {
    await ctx.reply(messages.allowCommand.usage);
    return;
  }

  if (!aliasName) {
    await ctx.reply(messages.allowCommand.usage);
    return;
  }

  if (!ctx.from || !ctx.chat) {
    await ctx.reply(messages.common.accessDenied);
    return;
  }

  const resolved = await resolveManageableAlias(
    db,
    ctx.api,
    ctx.from.id,
    BigInt(ctx.chat.id),
    aliasName,
    ctx.chat.type,
  );
  if (!resolved.ok) {
    await ctx.reply(aliasResolutionError(resolved, aliasName, ctx.chat.type, locale), {
      parse_mode: "HTML",
    });
    return;
  }
  const alias = resolved.alias;

  if (!(await hasActiveHostedUser(db, alias.createdBy))) {
    await replyForAllowRuleLimitFailure(ctx, alias.fullAddress, {
      ok: false,
      code: "subscription_inactive",
    });
    return;
  }

  if (subcommand === "list") {
    const rules = await listAllowRules(db, alias.id);
    if (rules.length === 0) {
      await ctx.reply(messages.allowCommand.listEmpty(escapeHtml(alias.fullAddress)), {
        parse_mode: "HTML",
      });
      return;
    }
    const lines = rules.map((r) => `• ${allowRuleIcon()} ${escapeHtml(r.matchValue)}`).join("\n");
    await ctx.reply(messages.allowCommand.listHeader(escapeHtml(alias.fullAddress), lines), {
      parse_mode: "HTML",
    });
    return;
  }

  if (!value) {
    await ctx.reply(messages.allowCommand.usage);
    return;
  }

  if (subcommand === "add") {
    if (!(await addAllowRuleForAlias(ctx, db, alias, value))) {
      return;
    }
    return;
  }

  if (subcommand === "remove") {
    await removeAllowRule(db, {
      emailAddressId: alias.id,
      matchValue: value.toLowerCase(),
    });
    await ctx.reply(
      messages.allowCommand.removed(escapeHtml(alias.fullAddress), escapeHtml(value)),
      {
        parse_mode: "HTML",
      },
    );
  }
}

export async function addAllowRuleForAlias(
  ctx: Context,
  db: ReturnType<typeof getDb>,
  alias: Pick<EmailAddress, "id" | "localPart" | "fullAddress" | "createdBy">,
  value: string,
): Promise<boolean> {
  const locale = await resolveLocale(ctx, db);
  const messages = getMessages(locale);
  const parsedValue = parseAllowValue(value);
  if (!parsedValue) {
    await ctx.reply(messages.allowCommand.invalidFormat, { parse_mode: "HTML" });
    return false;
  }
  const outcome = await addAllowRuleForOwner(db, alias, parsedValue);
  if (outcome.kind === "limit") {
    await replyForAllowRuleLimitFailure(ctx, alias.fullAddress, outcome.limit);
    return false;
  }

  const icon = allowRuleIcon();
  const value_escaped = escapeHtml(parsedValue.normalized);
  const address_escaped = escapeHtml(alias.fullAddress);

  if (outcome.kind === "duplicate") {
    await ctx.reply(messages.allowCommand.alreadyExists(address_escaped, icon, value_escaped), {
      parse_mode: "HTML",
    });
    return true;
  }

  const added = messages.allowCommand.added(address_escaped, icon, value_escaped);
  // Mail this new rule would have let through may have bounced already. The
  // hint is optional: the rule is stored, so a failed lookup must not stop the
  // reply.
  const resend = await bounceAwaitsResend(db, alias.id).catch(() => false);
  await ctx.reply(resend ? `${added}\n\n${messages.allowCommand.resendHint}` : added, {
    parse_mode: "HTML",
  });
  return true;
}

export async function replyForAllowRuleLimitFailure(
  ctx: Context,
  address: string,
  limit: LimitResult,
): Promise<void> {
  if (limit.ok) return;

  const messages = getMessages(await resolveLocale(ctx, getDb()));

  if (limit.code === "subscription_inactive") {
    await ctx.reply(messages.allowCommand.subscriptionInactive(escapeHtml(address)), {
      parse_mode: "HTML",
    });
    return;
  }

  if (limit.code === "allow_rule_limit") {
    const { upgrade, contactLine } = limitReplyUpsell(loadConfig(), messages);
    const limitValue = limit.limit ?? 0;
    const text = messages.allowCommand.limitReached(
      escapeHtml(address),
      limit.used ?? limitValue,
      limitValue,
      upgrade ? messages.allowCommand.limitUpgrade : contactLine,
    );
    await ctx.reply(text, {
      parse_mode: "HTML",
      ...(upgrade && {
        reply_markup: new InlineKeyboard().text(
          messages.allowCommand.upgradePlanButton,
          CB_BILLING_UPGRADE,
        ),
      }),
    });
    return;
  }

  await ctx.reply(messages.allowCommand.createUnavailable);
}
