/**
 * Every pending action belongs to the chat its prompt was shown in: only a
 * text message in that chat answers it. Text the same user sends anywhere
 * else is left to the other handlers.
 */
interface PromptLocation {
  promptChatId: number;
  promptMessageId?: number;
  /** Answers this prompt already turned down (a taken name, a bad domain, …). */
  rejections?: number;
  /** After a turned-down answer, the prompt waits for another only until this time (ms). */
  retryUntil?: number;
}

export interface PendingNewEmail extends PromptLocation {
  action: "newemail";
  chatId: bigint;
  chatTitle: string;
  messageThreadId?: bigint | null;
  /** Set while an answer is being created; other text is ignored meanwhile. */
  inFlight?: boolean;
}

export interface PendingAllowRule extends PromptLocation {
  action: "allowrule";
  aliasId: string;
  aliasLocalPart: string;
  /**
   * Set when the prompt answers "who will send to this address?" on the
   * alias-created message: own and gmail take one exact address.
   */
  intent?: "own" | "gmail" | "app";
}

export interface PendingAliasLabel extends PromptLocation {
  action: "alias_label";
  aliasId: string;
}

export type PendingAction = PendingNewEmail | PendingAllowRule | PendingAliasLabel;

/** How long a prompt waits for the next answer after turning one down. */
export const PROMPT_RETRY_WINDOW_MS = 5 * 60 * 1000;
/** A prompt closes after this many turned-down answers. */
export const PROMPT_MAX_REJECTIONS = 3;

/**
 * The prompt after one more turned-down answer: open for another try within
 * the retry window, or undefined once it has turned down enough. The window
 * keeps a stale prompt from taking unrelated text, in a group especially,
 * long after the user moved on.
 */
export function afterRejection<T extends PendingAction>(
  pending: T,
  now = Date.now(),
): T | undefined {
  const rejections = (pending.rejections ?? 0) + 1;
  if (rejections >= PROMPT_MAX_REJECTIONS) return undefined;
  return { ...pending, rejections, retryUntil: now + PROMPT_RETRY_WINDOW_MS };
}

/** True once a prompt that turned down an answer has waited too long for the next. */
export function retryWindowClosed(pending: PendingAction, now = Date.now()): boolean {
  return pending.retryUntil !== undefined && now > pending.retryUntil;
}

interface UserSession {
  pending?: PendingAction;
  lastTouched: number;
}

const SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes
const SWEEP_INTERVAL_MS = 30 * 60 * 1000; // sweep every 30 minutes

const sessions = new Map<number, UserSession>();

let sweepTimer: ReturnType<typeof setInterval> | null = null;

/** Start the background sweep that removes stale sessions. */
export function startSessionSweep(): void {
  if (sweepTimer) return;
  sweepTimer = setInterval(() => {
    const cutoff = Date.now() - SESSION_TTL_MS;
    for (const [userId, session] of sessions) {
      if (session.lastTouched < cutoff) {
        sessions.delete(userId);
      }
    }
  }, SWEEP_INTERVAL_MS);
  sweepTimer.unref?.();
}

/** Stop the sweep timer and clear all session state (used in tests/shutdown). */
export function destroySessionStore(): void {
  if (sweepTimer) {
    clearInterval(sweepTimer);
    sweepTimer = null;
  }
  sessions.clear();
  endedPrompts.clear();
}

function get(userId: number): UserSession {
  const session = sessions.get(userId);
  if (!session) return { lastTouched: Date.now() };
  // Evict eagerly on read so TTL is enforced immediately, not just on sweep.
  if (Date.now() - session.lastTouched > SESSION_TTL_MS) {
    sessions.delete(userId);
    return { lastTouched: Date.now() };
  }
  return session;
}

function touch(userId: number, session: UserSession): UserSession {
  return { ...session, lastTouched: Date.now() };
}

export function getPending(userId: number): PendingAction | undefined {
  return get(userId).pending;
}

export function setPending(userId: number, pending: PendingAction): void {
  sessions.set(userId, touch(userId, { ...get(userId), pending }));
}

/** Where a button was tapped: the chat, and the message when Telegram sent it. */
export interface TappedMessage {
  chatId: number;
  messageId?: number;
}

/**
 * `pending` when it is the prompt shown on the tapped message (and of
 * `action`, when given): same chat and same message id. Prompts without a
 * message id (such as a buttonless `/newemail <name>` retry) never match a
 * callback button on another message, so a stale button never ends or answers
 * them.
 */
export function matchPendingOnMessage<A extends PendingAction["action"]>(
  pending: PendingAction | undefined,
  tapped: TappedMessage,
  action?: A,
): Extract<PendingAction, { action: A }> | undefined {
  if (!pending || pending.promptChatId !== tapped.chatId) return undefined;
  if (action !== undefined && pending.action !== action) return undefined;
  if (pending.promptMessageId === undefined || tapped.messageId !== pending.promptMessageId) {
    return undefined;
  }
  return pending as Extract<PendingAction, { action: A }>;
}

/**
 * Ends `userId`'s prompt only when it is the one on the tapped message; see
 * `matchPendingOnMessage`. Returns the prompt it ended.
 */
export function clearPendingIfOnMessage<A extends PendingAction["action"]>(
  userId: number,
  tapped: TappedMessage,
  action?: A,
): Extract<PendingAction, { action: A }> | undefined {
  const pending = matchPendingOnMessage(getPending(userId), tapped, action);
  if (pending) clearPending(userId);
  return pending;
}

/**
 * Ends every user's prompt shown on this message, for when the message goes
 * (someone else in a group removed it): its owner's next text is no longer
 * an answer to a prompt they cannot see.
 */
export function clearPendingOnMessage(chatId: number, messageId: number): void {
  for (const [userId, session] of sessions) {
    const pending = session.pending;
    if (pending?.promptChatId === chatId && pending.promptMessageId === messageId) {
      clearPending(userId);
    }
  }
}

/**
 * Prompt messages whose prompt ended (answered, closed, cancelled) in the
 * last few minutes. A tap on their buttons can still arrive, sent before the
 * buttons went; it must not act as if the prompt were open.
 */
const ENDED_PROMPT_TTL_MS = 10 * 60 * 1000;
const endedPrompts = new Map<string, number>();

export function markPromptEnded(chatId: number, messageId: number, now = Date.now()): void {
  for (const [key, at] of endedPrompts) {
    if (now - at > ENDED_PROMPT_TTL_MS) endedPrompts.delete(key);
  }
  endedPrompts.set(`${chatId}:${messageId}`, now);
}

/** The message shows a new prompt (a DM menu message is edited into one again). */
export function clearPromptEnded(chatId: number, messageId: number): void {
  endedPrompts.delete(`${chatId}:${messageId}`);
}

export function promptEnded(chatId: number, messageId: number, now = Date.now()): boolean {
  const at = endedPrompts.get(`${chatId}:${messageId}`);
  return at !== undefined && now - at <= ENDED_PROMPT_TTL_MS;
}

export function clearPending(userId: number): void {
  const s = get(userId);
  if (s.pending) {
    const { pending: _, ...rest } = s;
    sessions.set(userId, touch(userId, rest));
  }
}
