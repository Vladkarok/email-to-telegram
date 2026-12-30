import type { Api } from "grammy";
import type { TelegramSendFailure } from "./errorClassifier.js";
import { floodWaitMs } from "./waitBudget.js";

interface ChatGate {
  spacedUntil: number;
  floodedUntil: number;
}

// Ingress and the retry runner share one Api. Topics share the chat's limit.
// A process restart forgets this short-lived gate, not the persisted retries.
const gates = new WeakMap<Api, Map<bigint, ChatGate>>();

function save(api: Api, chatId: bigint, gate: ChatGate): void {
  let chats = gates.get(api);
  if (!chats) {
    chats = new Map();
    gates.set(api, chats);
  }
  chats.set(chatId, gate);
  const delay = Math.max(gate.spacedUntil, gate.floodedUntil) - performance.now();
  setTimeout(
    () => {
      if (chats.get(chatId) === gate) chats.delete(chatId);
    },
    Math.ceil(delay) + 1,
  ).unref();
}

export function photoFloodLeftMs(api: Api, chatId: bigint): number {
  const end = gates.get(api)?.get(chatId)?.floodedUntil ?? 0;
  return Math.max(0, Math.ceil(end - performance.now()));
}

export function photoWaitMs(api: Api, chatId: bigint): number {
  const gate = gates.get(api)?.get(chatId);
  if (!gate) return 0;
  return Math.max(0, Math.ceil(Math.max(gate.spacedUntil, gate.floodedUntil) - performance.now()));
}

/** Call synchronously just before dispatch. A slow stream open can lose a race. */
export function tryStartPhotos(api: Api, chatId: bigint, count: number): number | null {
  if (photoWaitMs(api, chatId) > 0) return null;
  // Charge an album by the number of pictures, without splitting it.
  const interval = chatId < 0n ? 3000 : 1000;
  const spacedUntil = performance.now() + interval * count + Math.random() * 250;
  save(api, chatId, { spacedUntil, floodedUntil: 0 });
  return spacedUntil;
}

/** Release only the refused upload's own slot. A concurrent longer flood wins. */
export function notePhotoFlood(
  api: Api,
  chatId: bigint,
  failure: TelegramSendFailure,
  slot?: number,
): void {
  if (failure.code !== 429) return;
  const gate = gates.get(api)?.get(chatId);
  const wait = Math.min(floodWaitMs(failure, 1000), 24 * 60 * 60 * 1000);
  save(api, chatId, {
    spacedUntil: gate?.spacedUntil === slot ? 0 : (gate?.spacedUntil ?? 0),
    floodedUntil: Math.max(gate?.floodedUntil ?? 0, performance.now() + wait),
  });
}
