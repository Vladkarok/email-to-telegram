/**
 * One reminder per user, 48 h after their first alias, when no mail has
 * reached any of their aliases and no bounce notice went out.
 *
 * Most aliases that never work were never sent anything: the user stopped
 * right after creating them. The reminder says so and offers the next step:
 * the "who will send to it?" question when the alias has no allow rule, a
 * test from an allowed address when it has one. It goes to the user's DM,
 * whichever chat the alias delivers to.
 */
import { GrammyError, InlineKeyboard, type Api } from "grammy";
import type { getDb } from "../db/client.js";
import {
  claimActivationNudge,
  findActivationNudgeCandidates,
  type ActivationNudgeCandidate,
} from "../db/repos/aliasActivation.js";
import { isHostedMode } from "../hostedMode.js";
import { canManageAlias } from "../telegram/authorization.js";
import { DEFAULT_LOCALE, getMessages, normalizeLocale } from "../i18n/index.js";
import { recordActivationNudge, type ActivationNudgeRules } from "../observability/metrics.js";
import { CB_ACTIVATION_RULES, CB_ADD_RULE, CB_ALIAS_DETAIL } from "../telegram/callbacks.js";
import { buildSenderIntentKeyboard, deliveryChatName } from "../telegram/senderIntent.js";
import { escapeHtml } from "../utils/html.js";
import { getLogger } from "../utils/logger.js";

type Db = ReturnType<typeof getDb>;

/** Reminders sent per run at most; the rest wait for the next run. */
const NUDGES_PER_RUN = 20;

export async function runActivationNudges(db: Db, api: Api | null): Promise<void> {
  if (!api || !isHostedMode()) return;
  const candidates = await findActivationNudgeCandidates(db, NUDGES_PER_RUN);
  for (const candidate of candidates) {
    // Every button on the reminder needs the user to manage the alias; one
    // who lost that in its group is skipped, unclaimed, and checked again
    // next run.
    const canManage = await canManageAlias(db, api, Number(candidate.userId), candidate.aliasId, {
      fresh: true,
    }).catch(() => false);
    if (!canManage) continue;
    if (!(await claimActivationNudge(db, candidate.userId, candidate.aliasId))) continue;
    await sendActivationNudge(db, api, candidate);
  }
}

async function sendActivationNudge(
  db: Db,
  api: Api,
  candidate: ActivationNudgeCandidate,
): Promise<void> {
  const locale = normalizeLocale(candidate.locale) ?? DEFAULT_LOCALE;
  const messages = getMessages(locale);
  const address = escapeHtml(candidate.fullAddress);
  const rules: ActivationNudgeRules = candidate.ruleCount > 0 ? "some" : "none";

  let text: string;
  let keyboard: InlineKeyboard;
  if (rules === "none") {
    text = messages.activationNudge.noRules(address);
    keyboard = buildSenderIntentKeyboard(candidate.aliasId, locale);
  } else {
    // A Telegram user's DM has the user's id as its chat id.
    const where = await deliveryChatName(Number(candidate.userId), db, candidate.chatId, messages);
    text = messages.activationNudge.withRules(address, where);
    keyboard = new InlineKeyboard()
      .text(messages.aliasMenu.allowRulesButton, CB_ACTIVATION_RULES.build(candidate.aliasId))
      .row()
      .text(messages.senderIntent.addSenderButton, CB_ADD_RULE.build(candidate.aliasId))
      .row()
      .text(messages.newemail.manageAliasButton, CB_ALIAS_DETAIL.build(candidate.aliasId));
  }

  try {
    await api.sendMessage(candidate.userId.toString(), text, {
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
    recordActivationNudge("sent", rules);
    getLogger().info({ userId: candidate.userId.toString(), rules }, "activation.nudge.sent");
  } catch (err: unknown) {
    const blocked = err instanceof GrammyError && err.error_code === 403;
    recordActivationNudge(blocked ? "blocked" : "failed", rules);
    getLogger().warn({ err, userId: candidate.userId.toString() }, "activation.nudge.failed");
  }
}
