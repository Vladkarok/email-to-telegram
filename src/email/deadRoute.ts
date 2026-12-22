/**
 * Dead route: the topic an alias delivers to was deleted, or the bot can no
 * longer reach its chat. Every further mail would be accepted and then lost,
 * so the alias is paused (senders get a bounce) and its owner gets one DM.
 *
 * Mail is never redirected to another topic: General may have readers the
 * topic did not.
 */
import type { Api } from "grammy";
import type { Logger } from "pino";
import { findAliasById } from "../db/repos/aliases.js";
import { pauseDeadRouteWithCas } from "../db/repos/aliasRouting.js";
import { repairChatMigration } from "../telegram/chatMigration.js";
import { sendDeadRouteNotice, type DeadRouteReason } from "../telegram/deadRouteNotice.js";
import {
  isChatGoneFailure,
  isDeletedTopicFailure,
  type TelegramSendFailure,
} from "../telegram/errorClassifier.js";
import { probeChatReachability } from "../telegram/orphanProbe.js";
import type { WaitBudget } from "../telegram/waitBudget.js";
import type { DeliveryRoute } from "./deliveryRoute.js";
import type { Db } from "./pipeline/types.js";

/** Bounds the probe, so a hung Telegram call cannot hold the attempt open. */
const PROBE_TIMEOUT_MS = 5_000;

interface FailedRoute {
  log: Logger;
  aliasId: string;
  route: DeliveryRoute;
  failure: TelegramSendFailure;
  waitBudget: WaitBudget;
}

/**
 * Pauses the alias and notifies its owner when `failure` shows a dead route.
 * Never throws: the attempt it follows is already settled.
 */
export async function handleDeadRoute(
  db: Db,
  api: Api,
  { log, aliasId, route, failure, waitBudget }: FailedRoute,
): Promise<void> {
  const reason = suspectedReason(route, failure);
  if (!reason) return;

  try {
    const alias = await findAliasById(db, aliasId);
    // Paused, deleted or re-routed since the attempt began: nothing to do,
    // and no need to ask Telegram about the old chat.
    if (alias?.status !== "active" || alias.routingVersion !== route.routingVersion) return;
    // The owner's own DM: a pause could not be explained there, and the mail
    // flows again once they unblock the bot.
    if (route.chatId === alias.createdBy) return;
    if (reason === "chat_unreachable" && !(await isChatDead(db, api, route.chatId))) return;

    const paused = await pauseDeadRouteWithCas(db, {
      aliasId,
      expectedVersion: route.routingVersion,
    });
    if (!paused) return;
    log.warn({ aliasId, reason }, "alias.dead_route.paused");

    await sendDeadRouteNotice(db, api, paused, reason, waitBudget);
  } catch (err: unknown) {
    log.error({ err, aliasId, reason }, "alias.dead_route.failed");
  }
}

function suspectedReason(
  route: DeliveryRoute,
  failure: TelegramSendFailure,
): DeadRouteReason | null {
  if (route.threadId !== null && isDeletedTopicFailure(failure)) return "topic_deleted";
  // Any other refusal (another 403 included) may pass, so it is left alone.
  return isChatGoneFailure(failure) ? "chat_unreachable" : null;
}

/** One failed send is not proof; the bot's own membership, read now, is. */
async function isChatDead(db: Db, api: Api, chatId: bigint): Promise<boolean> {
  const reachability = await probeChatReachability(api, chatId, {
    fresh: true,
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    onMigrate: async (oldChatId, newChatId) => {
      await repairChatMigration(db, api, oldChatId, newChatId);
    },
  });
  return reachability === "dead";
}
