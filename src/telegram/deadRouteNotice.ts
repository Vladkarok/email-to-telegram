/**
 * The one DM an alias owner gets when their alias was paused because its
 * destination is gone (see src/email/deadRoute.ts, which sends it only after
 * it won the pause).
 */
import { InlineKeyboard, type Api } from "grammy";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { findChatById } from "../db/repos/chats.js";
import { findUserById } from "../db/repos/users.js";
import type { EmailAddress } from "../db/schema.js";
import type * as schema from "../db/schema.js";
import { DEFAULT_LOCALE, getMessages, normalizeLocale, type Locale } from "../i18n/index.js";
import { escapeHtml } from "../utils/html.js";
import { getLogger } from "../utils/logger.js";
import { CB_ALIAS_DETAIL } from "./callbacks.js";
import { describeSendError } from "./errorClassifier.js";
import { floodWaitMs, type WaitBudget } from "./waitBudget.js";

type Db = NodePgDatabase<typeof schema>;
type GrammySignal = Parameters<Api["sendMessage"]>[3];

export type DeadRouteReason = "topic_deleted" | "chat_unreachable";

/** Short, because the delivery attempt (and so a shutdown) waits for the notice. */
const SEND_TIMEOUT_MS = 5_000;

export function buildDeadRouteNotice(
  alias: Pick<EmailAddress, "id" | "fullAddress">,
  chatTitle: string | null,
  reason: DeadRouteReason,
  locale: Locale,
): { text: string; keyboard: InlineKeyboard } {
  const messages = getMessages(locale);
  const address = escapeHtml(alias.fullAddress);
  const chat = chatTitle ? `<b>${escapeHtml(chatTitle)}</b>` : messages.senderIntent.aliasChat;
  return {
    text:
      reason === "topic_deleted"
        ? messages.deadRouteNotice.topicDeleted(address, chat)
        : messages.deadRouteNotice.chatUnreachable(address, chat),
    // For an owner who cannot manage the dead chat any more, this opens the
    // recovery menu (Move, Delete) instead of the alias card.
    keyboard: new InlineKeyboard().text(
      messages.newemail.manageAliasButton,
      CB_ALIAS_DETAIL.build(alias.id),
    ),
  };
}

/**
 * Never throws: the alias stays paused, and the delivery settled, whatever
 * happens here. A flood wait comes out of the attempt's `waitBudget`.
 */
export async function sendDeadRouteNotice(
  db: Db,
  api: Api,
  alias: Pick<EmailAddress, "id" | "fullAddress" | "chatId" | "createdBy">,
  reason: DeadRouteReason,
  waitBudget: WaitBudget,
): Promise<void> {
  try {
    const owner = await findUserById(db, alias.createdBy);
    const chat = await findChatById(db, alias.chatId);
    const { text, keyboard } = buildDeadRouteNotice(
      alias,
      chat?.title ?? null,
      reason,
      normalizeLocale(owner?.locale) ?? DEFAULT_LOCALE,
    );
    const send = () =>
      api.sendMessage(
        alias.createdBy.toString(),
        text,
        { parse_mode: "HTML", reply_markup: keyboard },
        AbortSignal.timeout(SEND_TIMEOUT_MS) as unknown as GrammySignal,
      );
    try {
      await send();
    } catch (err: unknown) {
      // Nothing sends this notice later, so a flood wait gets one more try.
      // Not a timeout: that message may have arrived.
      const failure = describeSendError(err);
      if (failure.code !== 429 || !(await waitBudget.wait(floodWaitMs(failure, 1000)))) throw err;
      await send();
    }
    getLogger().info({ aliasId: alias.id, reason }, "alias.dead_route.notice_sent");
  } catch (err: unknown) {
    getLogger().warn({ err, aliasId: alias.id, reason }, "alias.dead_route.notice_failed");
  }
}
