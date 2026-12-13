import type { Context } from "grammy";
import { loadConfig } from "../../config.js";
import { getDb } from "../../db/client.js";
import { getEffectivePlan } from "../../billing/limits.js";
import { buildBillingStatusText } from "../../billing/usageSummary.js";
import { findUserById } from "../../db/repos/users.js";
import { countActiveAliasesByUser } from "../../db/repos/aliases.js";
import { getUserStorageUsage } from "../../db/repos/storageUsage.js";
import { getUserUsageMonth, usageMonthForDate } from "../../db/repos/usage.js";
import { getLogger } from "../../utils/logger.js";
import { manualBillingMessage } from "../../billing/selfServe.js";
import { getMessages, resolveLocale } from "../../i18n/index.js";

export async function billingHandler(ctx: Context): Promise<void> {
  if (!ctx.from) return;

  const db = getDb();
  const locale = await resolveLocale(ctx, db);
  const messages = getMessages(locale);
  const config = loadConfig();
  if (config.appMode !== "hosted") {
    await ctx.reply(messages.billingCommands.billingSelfHosted);
    return;
  }

  try {
    const userId = BigInt(ctx.from.id);
    const user = await findUserById(db, userId);
    if (!user) {
      await ctx.reply(messages.common.noHostedAccount);
      return;
    }

    const plan = getEffectivePlan(user);
    const month = usageMonthForDate();

    const [usage, storage, aliasesUsed] = await Promise.all([
      getUserUsageMonth(db, userId, month),
      getUserStorageUsage(db, userId),
      countActiveAliasesByUser(db, userId),
    ]);

    const storageBytes = (storage?.rawEmailBytes ?? 0n) + (storage?.attachmentBytes ?? 0n);
    const displayName = user.username ? `@${user.username}` : `Telegram ${user.id.toString()}`;

    const text = buildBillingStatusText(
      {
        plan,
        user: { ...user, displayName },
        month,
        acceptedBillable: usage?.deliveredCount ?? 0,
        egressBytes: usage?.egressBytes ?? 0n,
        storageBytes,
        aliasesUsed,
      },
      locale,
    );

    await ctx.reply(`${text}\n\n${manualBillingMessage(config, messages)}`, {
      parse_mode: "HTML",
    });
  } catch (err: unknown) {
    getLogger().error({ err }, "billingHandler: failed to fetch billing data");
    await ctx.reply(messages.billingCommands.billingUnavailable);
  }
}
