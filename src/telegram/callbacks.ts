/**
 * Centralised inline-keyboard callback registry.
 *
 * Every callback action string and pattern in the bot is defined here.
 * Handlers in bot.ts, command files, and menu files MUST reference these
 * constants rather than hard-coding callback strings.
 *
 * Naming conventions:
 *   Static callbacks  — plain string, e.g. CALLBACKS.CHAT_SELECTION
 *   Parametric callbacks — object with { pattern, build } where
 *       pattern  is the RegExp passed to bot.callbackQuery()
 *       build    produces the data string embedded in InlineKeyboard.text()
 *
 * Round-trip guarantee: pattern.test(build(...args)) === true for all inputs.
 */

import { SUPPORTED_LOCALES, type Locale } from "../i18n/locale.js";

// ─── Static callbacks ─────────────────────────────────────────────────────────

/** Back to chat selection list. */
export const CB_CHAT_SELECTION = "cs";

/** Cancel the name prompt; only its opener may. */
export const CB_NEW_CANCEL = {
  pattern: /^nc:(\d+)$/,
  build: (openerUserId: number | string): string => `nc:${openerUserId}`,
} as const;

/** Cancel on name prompts sent before the button carried its opener. */
export const CB_NEW_CANCEL_LEGACY = "nc";

/** First-run /start: create the first alias in the DM. */
export const CB_FIRST_ALIAS = "fa";

// ─── Parametric callback helpers ──────────────────────────────────────────────

/** Chat management menu — cm:{chatId} */
export const CB_CHAT_MENU = {
  pattern: /^cm:(-?\d+)$/,
  build: (chatId: bigint | string): string => `cm:${chatId}`,
} as const;

/** Alias list for a chat — cl:{chatId} */
export const CB_ALIAS_LIST = {
  pattern: /^cl:(-?\d+)$/,
  build: (chatId: bigint | string): string => `cl:${chatId}`,
} as const;

/** Start new-email flow for a chat — cn:{chatId} */
export const CB_NEW_EMAIL = {
  pattern: /^cn:(-?\d+)$/,
  build: (chatId: bigint | string): string => `cn:${chatId}`,
} as const;

/** Skip to random alias — ns:{chatId} */
export const CB_SKIP_ALIAS = {
  pattern: /^ns:(-?\d+)$/,
  build: (chatId: bigint | string): string => `ns:${chatId}`,
} as const;

/** Alias detail menu — am:{aliasId} */
export const CB_ALIAS_DETAIL = {
  pattern: /^am:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `am:${aliasId}`,
} as const;

/** Pause alias — ap:{aliasId} */
export const CB_ALIAS_PAUSE = {
  pattern: /^ap:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `ap:${aliasId}`,
} as const;

/** Resume alias — ar:{aliasId} */
export const CB_ALIAS_RESUME = {
  pattern: /^ar:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `ar:${aliasId}`,
} as const;

/** Delete alias — ad:{aliasId} */
export const CB_ALIAS_DELETE = {
  pattern: /^ad:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `ad:${aliasId}`,
} as const;

/**
 * Confirm alias delete — adc:{aliasId}:{routingVersion}
 *
 * The version is baked in when the confirmation screen is rendered. Re-reading
 * it at click time would defeat the CAS entirely: the delete would always
 * match current state and could silently win a move-vs-delete race.
 */
export const CB_ALIAS_DELETE_CONFIRM = {
  pattern: /^adc:([0-9a-f-]{36}):(\d+)$/,
  build: (aliasId: string, version: number): string => `adc:${aliasId}:${version}`,
} as const;

/** Cancel alias delete — adx:{aliasId} */
export const CB_ALIAS_DELETE_CANCEL = {
  pattern: /^adx:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `adx:${aliasId}`,
} as const;

/** Orphan recovery menu for an unreachable-chat alias — orp:{aliasId} */
export const CB_ALIAS_ORPHAN = {
  pattern: /^orp:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `orp:${aliasId}`,
} as const;

/** Confirm orphan delete — orpd:{aliasId}:{routingVersion} */
export const CB_ALIAS_ORPHAN_DELETE = {
  pattern: /^orpd:([0-9a-f-]{36}):(\d+)$/,
  build: (aliasId: string, version: number): string => `orpd:${aliasId}:${version}`,
} as const;

/** Open move picker — mv:{aliasId} */
export const CB_ALIAS_MOVE = {
  pattern: /^mv:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `mv:${aliasId}`,
} as const;

/**
 * Move target chosen — mt:{aliasId}:{chatId}:{routingVersion}
 *
 * The routing version travels with the callback so the confirmation stays
 * bound to the alias state it was authorized against.
 */
export const CB_ALIAS_MOVE_TARGET = {
  pattern: /^mt:([0-9a-f-]{36}):(-?\d+):(\d+)$/,
  build: (aliasId: string, chatId: bigint | string, version: number): string =>
    `mt:${aliasId}:${chatId}:${version}`,
} as const;

/** Confirmed move — mc:{aliasId}:{chatId}:{routingVersion} */
export const CB_ALIAS_MOVE_CONFIRM = {
  pattern: /^mc:([0-9a-f-]{36}):(-?\d+):(\d+)$/,
  build: (aliasId: string, chatId: bigint | string, version: number): string =>
    `mc:${aliasId}:${chatId}:${version}`,
} as const;

/** Deliver in the current forum topic — tp:{aliasId}:{routingVersion} */
export const CB_ALIAS_SET_TOPIC = {
  pattern: /^tp:([0-9a-f-]{36}):(\d+)$/,
  build: (aliasId: string, version: number): string => `tp:${aliasId}:${version}`,
} as const;

/** Deliver in General (clear the forum topic) — tg:{aliasId}:{routingVersion} */
export const CB_ALIAS_CLEAR_TOPIC = {
  pattern: /^tg:([0-9a-f-]{36}):(\d+)$/,
  build: (aliasId: string, version: number): string => `tg:${aliasId}:${version}`,
} as const;

/**
 * Dismiss (delete) a menu message — mx:{openerUserId}
 *
 * The opener's id is carried so only they can close the menu; in a group any
 * member could otherwise dismiss someone else's menu.
 */
export const CB_MENU_CLOSE = {
  pattern: /^mx:(\d+)$/,
  build: (openerUserId: number | string): string => `mx:${openerUserId}`,
} as const;

/** Alias settings — ac:{aliasId} */
export const CB_ALIAS_SETTINGS = {
  pattern: /^ac:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `ac:${aliasId}`,
} as const;

/** Start label-edit flow — ale:{aliasId} */
export const CB_ALIAS_LABEL_EDIT = {
  pattern: /^ale:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `ale:${aliasId}`,
} as const;

/** Clear label — alc:{aliasId} */
export const CB_ALIAS_LABEL_CLEAR = {
  pattern: /^alc:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `alc:${aliasId}`,
} as const;

/** Cancel label-edit flow — alx:{aliasId} */
export const CB_ALIAS_LABEL_CANCEL = {
  pattern: /^alx:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `alx:${aliasId}`,
} as const;

/**
 * Answer to "who will send to this address?" on the alias-created message —
 * si:{aliasId}:{o|g|a} (my own address, Gmail forwarding, a service or app)
 */
export const CB_SENDER_INTENT = {
  pattern: /^si:([0-9a-f-]{36}):([oga])$/,
  build: (aliasId: string, choice: "o" | "g" | "a"): string => `si:${aliasId}:${choice}`,
} as const;

export const CB_ALIAS_DEMO = {
  pattern: /^demo:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}):(\d+)$/,
  build: (aliasId: string, version: number): string => `demo:${aliasId}:${version}`,
} as const;

/** "Accept the first mail": opens the alias's first-mail window — sf:{aliasId} */
export const CB_FIRST_MAIL_OPEN = {
  pattern: /^sf:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `sf:${aliasId}`,
} as const;

/** Allows the sender of a delivered first mail — fm:{deliveryLogId} */
export const CB_FIRST_MAIL_ALLOW = {
  pattern: /^fm:([0-9a-f-]{36})$/,
  build: (deliveryLogId: string): string => `fm:${deliveryLogId}`,
} as const;

/** The "who will send to it?" question, also back from its prompts — sb:{aliasId} */
export const CB_SENDER_INTENT_BACK = {
  pattern: /^sb:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `sb:${aliasId}`,
} as const;

/** Quick-add allow domain — qa:{aliasId}:{domain} */
export const CB_QUICK_ALLOW = {
  pattern: /^qa:([0-9a-f-]{36}):(.+)$/,
  build: (aliasId: string, domain: string): string => `qa:${aliasId}:${domain}`,
} as const;

/** Quick-add allow domain and return to allow-rules menu — qr:{aliasId}:{domain} */
export const CB_QUICK_ALLOW_RULES = {
  pattern: /^qr:([0-9a-f-]{36}):(.+)$/,
  build: (aliasId: string, domain: string): string => `qr:${aliasId}:${domain}`,
} as const;

/**
 * One-tap allow from a first-bounce notice — rn:{aliasId}:{token}
 *
 * The token is the claim's 16 random bytes in base64url (22 chars, never a
 * `:`), so the data is 62 bytes, under Telegram's 64. The domain is not in
 * the data: it is read from the claim row, so a crafted callback cannot add
 * an arbitrary rule.
 */
export const CB_ACTIVATION_ALLOW = {
  pattern: /^rn:([0-9a-f-]{36}):([A-Za-z0-9_-]{22})$/,
  build: (aliasId: string, token: string): string => `rn:${aliasId}:${token}`,
} as const;

/**
 * Allow-rules menu from a first-bounce notice — rl:{aliasId}
 *
 * Opens the menu as a new message. The alias menu's `al:` edits its message
 * in place, which here would erase the bounce explanation and a one-tap
 * button that may still be valid.
 */
export const CB_ACTIVATION_RULES = {
  pattern: /^rl:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `rl:${aliasId}`,
} as const;

/**
 * "Turn off these notices" on a rejected-sender notice — rjn:mute
 *
 * Turns the account setting off for the user who taps it (the notice goes to
 * the owner's private chat) and drops only this button from the notice.
 */
export const CB_REJECTION_NOTICES_MUTE = "rjn:mute";

/**
 * Account setting toggle in bare /settings — rjn:{on|off}
 *
 * Carries the target state, so a double tap or a stale message sets the same
 * value again instead of flipping it back.
 */
export const CB_REJECTION_NOTICES_SET = {
  pattern: /^rjn:(on|off)$/,
  build: (enabled: boolean): string => `rjn:${enabled ? "on" : "off"}`,
} as const;

/** Set render mode — set_mode:{aliasId}:{mode} */
export const CB_SET_MODE = {
  pattern: /^set_mode:(.+):(.+)$/,
  build: (aliasId: string, mode: string): string => `set_mode:${aliasId}:${mode}`,
} as const;

/** Toggle body dedup — toggle_body_dedup:{aliasId} */
export const CB_TOGGLE_BODY_DEDUP = {
  pattern: /^toggle_body_dedup:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `toggle_body_dedup:${aliasId}`,
} as const;

/** Toggle privacy mode — toggle_privacy_mode:{aliasId} */
export const CB_TOGGLE_PRIVACY_MODE = {
  pattern: /^toggle_privacy_mode:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `toggle_privacy_mode:${aliasId}`,
} as const;

/** Allow rules menu — al:{aliasId} */
export const CB_ALLOW_RULES = {
  pattern: /^al:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `al:${aliasId}`,
} as const;

/** Delete allow rule — dr:{ruleId} */
export const CB_DELETE_RULE = {
  pattern: /^dr:([0-9a-f-]{36})$/,
  build: (ruleId: string): string => `dr:${ruleId}`,
} as const;

/** Start add-allow-rule flow — aa:{aliasId} */
export const CB_ADD_RULE = {
  pattern: /^aa:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `aa:${aliasId}`,
} as const;

/** Cancel add-allow-rule flow — na:{aliasId} */
export const CB_CANCEL_ADD_RULE = {
  pattern: /^na:([0-9a-f-]{36})$/,
  build: (aliasId: string): string => `na:${aliasId}`,
} as const;

/** Set bot language — lang:{locale} */
export const CB_LANGUAGE_SET = {
  pattern: new RegExp(`^lang:(${SUPPORTED_LOCALES.join("|")})$`),
  build: (locale: Locale): string => `lang:${locale}`,
} as const;

/** Close (dismiss) the language menu */
export const CB_LANGUAGE_CLOSE = "lang:close";

/** /delete_me confirmation — delete account */
export const CB_DELETE_ME_CONFIRM = "delme:c";

/** /delete_me confirmation — cancel */
export const CB_DELETE_ME_CANCEL = "delme:x";
