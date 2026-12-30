import { Bot, GrammyError, type ApiClientOptions, type Context, type NextFunction } from "grammy";
import { getDb } from "../db/client.js";
import { authMiddleware } from "./middleware/auth.js";
import {
  assertChatAccess,
  assertAliasAccess,
  assertHostedChatReady,
  assertHostedAliasReady,
} from "./middleware/authorization.js";
import { isFirstRun, startHandler } from "./commands/start.js";
import { recordFirstRun, recordSenderIntent } from "../observability/metrics.js";
import {
  newemailHandler,
  createEmailAlias,
  promptForEmailAliasName,
  buildQuickAllowKeyboard,
  forumTopicOf,
  isNameRejection,
} from "./commands/newemail.js";
import { listemailHandler } from "./commands/listemail.js";
import { deleteemailHandler } from "./commands/deleteemail.js";
import { pauseemailHandler } from "./commands/pauseemail.js";
import { resumeemailHandler } from "./commands/resumeemail.js";
import {
  settingsHandler,
  buildAliasSettingsKeyboard,
  buildAliasSettingsText,
  rejectionNoticesMuteCallback,
  rejectionNoticesSetCallback,
} from "./commands/settings.js";
import { addAllowRuleForAlias, allowHandler } from "./commands/allow.js";
import { promptText } from "./promptHint.js";
import {
  SENDER_INTENT_BY_CODE,
  buildSenderIntentKeyboard,
  parseSenderIntentAnswer,
  saveSenderIntent,
  senderIntentPrompt,
} from "./senderIntent.js";
import { helpHandler } from "./commands/help.js";
import {
  languageCallbackHandler,
  languageCloseCallbackHandler,
  languageHandler,
} from "./commands/language.js";
import { planHandler } from "./commands/plan.js";
import { usageHandler } from "./commands/usage.js";
import { billingHandler } from "./commands/billing.js";
import { donateHandler } from "./commands/donate.js";
import { privacyHandler } from "./commands/privacy.js";
import {
  deleteMeHandler,
  deleteMeConfirmCallback,
  deleteMeCancelCallback,
} from "./commands/deleteme.js";
import { exportMeHandler } from "./commands/exportme.js";
import {
  CB_CHAT_SELECTION,
  CB_NEW_CANCEL,
  CB_NEW_CANCEL_LEGACY,
  CB_FIRST_ALIAS,
  CB_CHAT_MENU,
  CB_ALIAS_LIST,
  CB_NEW_EMAIL,
  CB_SKIP_ALIAS,
  CB_ALIAS_DETAIL,
  CB_ALIAS_PAUSE,
  CB_ALIAS_RESUME,
  CB_ALIAS_DELETE,
  CB_ALIAS_DELETE_CANCEL,
  CB_ALIAS_DELETE_CONFIRM,
  CB_ALIAS_MOVE,
  CB_ALIAS_MOVE_TARGET,
  CB_ALIAS_MOVE_CONFIRM,
  CB_ALIAS_ORPHAN,
  CB_ALIAS_ORPHAN_DELETE,
  CB_ALIAS_SET_TOPIC,
  CB_ALIAS_CLEAR_TOPIC,
  CB_MENU_CLOSE,
  CB_ALIAS_SETTINGS,
  CB_SET_MODE,
  CB_TOGGLE_BODY_DEDUP,
  CB_TOGGLE_PRIVACY_MODE,
  CB_ALLOW_RULES,
  CB_DELETE_RULE,
  CB_ADD_RULE,
  CB_CANCEL_ADD_RULE,
  CB_QUICK_ALLOW,
  CB_QUICK_ALLOW_RULES,
  CB_FIRST_MAIL_ALLOW,
  CB_ALIAS_DEMO,
  CB_FIRST_MAIL_OPEN,
  CB_SENDER_INTENT,
  CB_SENDER_INTENT_BACK,
  CB_ACTIVATION_ALLOW,
  CB_ACTIVATION_RULES,
  CB_REJECTION_NOTICES_MUTE,
  CB_REJECTION_NOTICES_SET,
  CB_ALIAS_LABEL_EDIT,
  CB_ALIAS_LABEL_CLEAR,
  CB_ALIAS_LABEL_CANCEL,
  CB_LANGUAGE_SET,
  CB_LANGUAGE_CLOSE,
  CB_DELETE_ME_CONFIRM,
  CB_DELETE_ME_CANCEL,
} from "./callbacks.js";
import { createFreeTextFallback } from "./freeTextFallback.js";
import { chatMemberHandler } from "./handlers/chatMember.js";
import { migrateToChatIdHandler, migrateFromChatIdHandler } from "./chatMigration.js";
import {
  editChatSelectionMenu,
  editChatManagementMenu,
  sendChatSelectionMenu,
} from "./menu/chatMenu.js";
import {
  editAliasListMenu,
  editAliasDetailMenu,
  sendAliasDetailMenu,
  editAliasDeleteConfirmMenu,
} from "./menu/aliasMenu.js";
import { sendAllowRulesMenu, editAllowRulesMenu } from "./menu/allowRulesMenu.js";
import { findAliasById } from "../db/repos/aliases.js";
import { setAliasTopicWithCas } from "../db/repos/aliasRouting.js";
import {
  deleteAliasAtVersion,
  pauseAlias,
  resumeAlias,
  parseAliasLabelInput,
  setAliasLabel,
  setAliasRenderMode,
  toggleAliasBodyDedup,
  toggleAliasPrivacyMode,
} from "../aliases/settings.js";
import {
  editMovePickerMenu,
  editMoveConfirmMenu,
  executeAliasMove,
  resolveMoveAuthzPath,
} from "./menu/moveMenu.js";
import { editOrphanMenu, executeOrphanDelete } from "./menu/orphanMenu.js";
import { findChatById } from "../db/repos/chats.js";
import { findAllowRuleById, removeAllowRuleById } from "../db/repos/allowRules.js";
import {
  afterRejection,
  clearPending,
  clearPendingIfOnMessage,
  clearPendingOnMessage,
  matchPendingOnMessage,
  markPromptEnded,
  promptEnded,
  clearPromptEnded,
  getPending,
  retryWindowClosed,
  setPending,
  type PendingAction,
  type PendingNewEmail,
} from "./session.js";
import { canManageChat, canManageAlias } from "./authorization.js";
import { aliasResolutionError, resolveManageableAlias } from "./aliasResolver.js";
import { parseAllowValue } from "./allowValue.js";
import { getLogger } from "../utils/logger.js";
import { activationAllowCallback, activationRulesCallback } from "../activation/allowButton.js";
import { aliasDemoCallback } from "./aliasDemo.js";
import { firstMailAllowCallback, firstMailOpenCallback } from "../activation/firstMail.js";
import { RateLimiter } from "../utils/rateLimit.js";
import { InlineKeyboard } from "grammy";
import { hasActiveHostedUser } from "../billing/limits.js";
import { escapeHtml } from "../utils/html.js";
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  getMessages,
  resolveLocale,
  type Locale,
} from "../i18n/index.js";
import { admissionGate, staleTextGuard, tolerateLateCallbackAnswers } from "./updateGates.js";

export { assertHostedChatReady, assertHostedAliasReady } from "./middleware/authorization.js";

const PRE_AUTH_COMMANDS = new Set(["start", "privacy", "delete_me", "export_me"]);
const PRE_AUTH_CALLBACKS = new Set([
  CB_DELETE_ME_CONFIRM,
  CB_DELETE_ME_CANCEL,
  CB_REJECTION_NOTICES_MUTE,
]);

export interface CreateBotOptions {
  /** True once shutdown has begun; no handler starts after that. */
  isShuttingDown?: () => boolean;
  /** Text messages older than this are skipped (STALE_TEXT_UPDATE_MAX_AGE_S). */
  staleTextMaxAgeS?: number;
  /** Bot API client options (tests point `fetch` at a fake Bot API). */
  client?: ApiClientOptions;
}

export function createBot(token: string, options: CreateBotOptions = {}): Bot {
  const { isShuttingDown = () => false, staleTextMaxAgeS = 600, client } = options;
  const bot = new Bot(token, client ? { client } : undefined);
  bot.api.config.use(tolerateLateCallbackAnswers);
  const logger = getLogger();
  const preAuthLimiter = new RateLimiter(5, 60_000);
  preAuthLimiter.startSweep();

  // Global error handler
  bot.catch((err) => logBotError(logger, err));

  // ── Update gates, before every handler ─────────────────────────────────────
  bot.use(admissionGate(isShuttingDown));
  bot.use(staleTextGuard(staleTextMaxAgeS));

  // ── Auto-register groups ────────────────────────────────────────────────────
  bot.on("my_chat_member", chatMemberHandler);

  // ── Chat-id migration repair (group→supergroup upgrades) ───────────────────
  // Service messages, registered before auth: they carry no user command and
  // must repair aliases even when no authorized user is involved.
  bot.on("message:migrate_to_chat_id", migrateToChatIdHandler);
  bot.on("message:migrate_from_chat_id", migrateFromChatIdHandler);

  bot.use(async (ctx, next) => {
    if (!ctx.from || !isPreAuthPublicEntryPoint(ctx)) {
      await next();
      return;
    }
    if (!preAuthLimiter.check(`pre:${ctx.from.id}`)) {
      return;
    }
    await next();
  });

  // ── Commands exempt from auth ───────────────────────────────────────────────
  // /start: onboarding entry point
  // /privacy: GDPR — users must be able to read the policy without an account
  // /delete_me: GDPR right-to-erasure — must work even for revoked users
  // /export_me: GDPR right-of-access — must work even for revoked users
  bot.on("message:text", endPromptOnCommand);
  bot.command("start", startHandler);
  bot.command("privacy", privacyHandler);
  bot.command("delete_me", deleteMeHandler);
  bot.command("export_me", exportMeHandler);
  bot.callbackQuery(CB_DELETE_ME_CONFIRM, deleteMeConfirmCallback);
  bot.callbackQuery(CB_DELETE_ME_CANCEL, deleteMeCancelCallback);
  // rjn:mute: "Turn off these notices" on a rejected-sender notice. Like an
  // unsubscribe, it must work for an owner whose access was revoked; it only
  // ever writes the tapping user's own setting.
  bot.callbackQuery(CB_REJECTION_NOTICES_MUTE, rejectionNoticesMuteCallback);

  // ── Auth middleware ─────────────────────────────────────────────────────────
  bot.use(authMiddleware);

  // ── Pending action handler (text replies during multi-step flows) ───────────
  bot.on("message:text", handlePendingTextMessage);

  // ── Commands ────────────────────────────────────────────────────────────────
  bot.command("newemail", newemailHandler);
  bot.command("listemail", listemailHandler);
  bot.command("deleteemail", deleteemailHandler);
  bot.command("pauseemail", pauseemailHandler);
  bot.command("resumeemail", resumeemailHandler);
  bot.command("settings", settingsHandler);
  bot.command("allow", allowHandler);
  bot.command("label", labelHandler);
  bot.command("help", helpHandler);
  bot.command("language", languageHandler);
  bot.command("plan", planHandler);
  bot.command("usage", usageHandler);
  bot.command("billing", billingHandler);
  bot.command("donate", donateHandler);

  // Text that no command and no open prompt took: a hint with buttons in a DM
  bot.on("message:text", createFreeTextFallback());

  // lang:{locale} — set bot language
  bot.callbackQuery(CB_LANGUAGE_SET.pattern, languageCallbackHandler);

  // lang:close — dismiss the language menu
  bot.callbackQuery(CB_LANGUAGE_CLOSE, languageCloseCallbackHandler);

  // ── Inline keyboard callbacks ───────────────────────────────────────────────

  // cs — back to chat selection. The list names every chat the tapper
  // manages, so it is drawn only in the tapper's DM; a group message that
  // still carries this button (menus sent before the group menu got Close)
  // is closed instead.
  bot.callbackQuery(CB_CHAT_SELECTION, async (ctx) => {
    if (ctx.chat && ctx.chat.type !== "private") {
      // The button names no opener; only someone who manages the group may
      // close its menu.
      if (!(await assertChatAccess(ctx, BigInt(ctx.chat.id)))) return;
      await ctx.answerCallbackQuery();
      await closeMenuMessage(ctx);
      return;
    }
    await ctx.answerCallbackQuery();
    await replaceTappedMessage(ctx, () => editChatSelectionMenu(ctx, getDb()));
  });

  // cm:{chatId} — chat management menu
  bot.callbackQuery(CB_CHAT_MENU.pattern, async (ctx) => {
    const chatId = BigInt(ctx.match[1]);
    if (!(await assertChatAccess(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const chat = await findChatById(getDb(), chatId);
    if (!chat) {
      const messages = getMessages(await resolveLocale(ctx, getDb()));
      await ctx.answerCallbackQuery(messages.common.chatNotFoundShort);
      return;
    }
    await replaceTappedMessage(ctx, () =>
      editChatManagementMenu(ctx, getDb(), ctx.match[1], chat.title),
    );
  });

  // cl:{chatId} — alias list for a chat
  bot.callbackQuery(CB_ALIAS_LIST.pattern, async (ctx) => {
    const chatId = BigInt(ctx.match[1]);
    if (!(await assertChatAccess(ctx, chatId))) return;
    await ctx.answerCallbackQuery();
    const chat = await findChatById(getDb(), chatId);
    const title = chat?.title ?? `Chat ${ctx.match[1]}`;
    await replaceTappedMessage(ctx, () => editAliasListMenu(ctx, getDb(), chatId, title));
  });

  // cn:{chatId} — start new email flow
  bot.callbackQuery(CB_NEW_EMAIL.pattern, async (ctx) => {
    const chatId = BigInt(ctx.match[1]);
    if (!(await assertHostedChatReady(ctx, chatId))) return;
    if (!(await assertChatAccess(ctx, chatId, { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const chat = await findChatById(getDb(), chatId);
    const chatTitle = chat?.title ?? `Chat ${ctx.match[1]}`;

    await promptForEmailAliasName(
      ctx,
      chatId,
      chatTitle,
      topicInTargetChat(ctx.callbackQuery.message, chatId),
      "edit",
    );
  });

  // fa — first-run /start: the name prompt for this DM
  bot.callbackQuery(CB_FIRST_ALIAS, async (ctx) => {
    if (!ctx.from || ctx.chat?.type !== "private") {
      await ctx.answerCallbackQuery();
      return;
    }
    const chatId = BigInt(ctx.chat.id);
    if (!(await assertHostedChatReady(ctx, chatId))) return;
    if (!(await assertChatAccess(ctx, chatId, { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    const pending = getPending(ctx.from.id);
    // A second tap on the same welcome: its name prompt is already open.
    if (pending?.action === "newemail" && pending.chatId === chatId && !retryWindowClosed(pending))
      return;
    const db = getDb();
    // An older welcome tapped after the user made an alias or joined a group.
    if (!(await isFirstRun(db, ctx.api, ctx.from.id))) {
      await sendChatSelectionMenu(ctx, db);
    } else {
      const chat = await findChatById(db, chatId);
      const chatTitle = chat?.title ?? `Chat ${chatId}`;
      await promptForEmailAliasName(ctx, chatId, chatTitle, null, "reply");
      recordFirstRun("tapped");
    }
    // The welcome keeps its text (with the privacy line); only the button goes,
    // once what replaces it is on screen.
    await ctx.editMessageReplyMarkup().catch(() => {});
  });

  // ns:{chatId} — skip (random alias)
  bot.callbackQuery(CB_SKIP_ALIAS.pattern, async (ctx) => {
    const chatId = BigInt(ctx.match[1]);
    if (!(await assertHostedChatReady(ctx, chatId))) return;
    if (!(await assertChatAccess(ctx, chatId, { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const pending = pendingNewEmailHere(ctx, chatId);
    // A typed name is being created from this prompt right now, or already
    // was: the tap was sent before its buttons went.
    if (pending?.inFlight) return;
    const tapped = ctx.callbackQuery.message;
    if (!pending && tapped && promptEnded(tapped.chat.id, tapped.message_id)) return;
    if (pending) clearPending(ctx.from.id);
    // The prompt's own topic, so an alias made in a forum topic delivers
    // there; a button with no live prompt behind it falls back to the topic
    // of the message it sits on.
    const threadId =
      pending !== undefined
        ? (pending.messageThreadId ?? null)
        : topicInTargetChat(ctx.callbackQuery.message, chatId);
    const chat = await findChatById(getDb(), chatId);
    const chatTitle = chat?.title;
    forgetPromptOnTappedMessage(ctx);
    // Marked ended too: a message too old to delete only loses its buttons,
    // and a second tap already on its way must not make a second alias.
    if (tapped) markPromptEnded(tapped.chat.id, tapped.message_id);
    await closeMenuMessage(ctx);
    await createEmailAlias(ctx, "", chatId, threadId, chatTitle, {
      attempt: pending?.rejections ? "retry" : "first",
    });
  });

  // nc:{openerId} — cancel the name prompt; only its opener may. In a DM it
  // goes back to the chat list; in a group the prompt is just removed,
  // because that list names the tapper's other chats and plan for every
  // member to see.
  bot.callbackQuery(CB_NEW_CANCEL.pattern, async (ctx) => {
    if (!ctx.from || String(ctx.from.id) !== ctx.match[1]) {
      await ctx.answerCallbackQuery();
      return;
    }
    await cancelNamePrompt(ctx);
  });

  // nc — Cancel on a prompt sent before the button named its opener. In a
  // group, only someone who manages it may remove the prompt.
  bot.callbackQuery(CB_NEW_CANCEL_LEGACY, async (ctx) => {
    if (ctx.chat && ctx.chat.type !== "private") {
      if (!(await assertChatAccess(ctx, BigInt(ctx.chat.id)))) return;
    }
    await cancelNamePrompt(ctx);
  });

  // am:{aliasId} — alias detail menu
  bot.callbackQuery(CB_ALIAS_DETAIL.pattern, async (ctx) => {
    if (!ctx.from) return;
    const aliasId = ctx.match[1];
    if (await canManageAlias(getDb(), ctx.api, ctx.from.id, aliasId)) {
      await ctx.answerCallbackQuery();
      await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), aliasId));
      return;
    }
    // Every Back/Cancel in the move flow points here, including when that
    // flow was entered from orphan recovery — where the creator has no normal
    // access by design. Fall back to the recovery menu instead of a dead-end
    // "access denied"; editOrphanMenu re-checks eligibility and answers the
    // callback itself on every path.
    await editOrphanMenu(ctx, getDb(), aliasId);
  });

  // ap:{aliasId} — pause alias
  bot.callbackQuery(CB_ALIAS_PAUSE.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const paused = await pauseAlias(getDb(), ctx.match[1]);
    if (paused.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    // Already paused (a double tap): the menu shows the same state.
    await ctx.answerCallbackQuery(messages.aliasActions.pausedToast);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), ctx.match[1]));
  });

  // ar:{aliasId} — resume alias
  bot.callbackQuery(CB_ALIAS_RESUME.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const resumed = await resumeAlias(getDb(), ctx.match[1]);
    if (resumed.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    // Already active (a double tap): the menu shows the same state. With no
    // allow rule, the redrawn menu itself says no sender gets through.
    await ctx.answerCallbackQuery(messages.aliasActions.resumedToast);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), ctx.match[1]));
  });

  // ad:{aliasId} — ask for delete confirmation
  bot.callbackQuery(CB_ALIAS_DELETE.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await replaceTappedMessage(ctx, () => editAliasDeleteConfirmMenu(ctx, getDb(), ctx.match[1]));
  });

  // adx:{aliasId} — cancel delete confirmation
  bot.callbackQuery(CB_ALIAS_DELETE_CANCEL.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1]))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    await ctx.answerCallbackQuery(messages.aliasActions.keptToast);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), ctx.match[1]));
  });

  // adc:{aliasId} — confirmed delete alias
  bot.callbackQuery(CB_ALIAS_DELETE_CONFIRM.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const deletion = await deleteAliasAtVersion(getDb(), {
      aliasId: ctx.match[1],
      expectedVersion: Number(ctx.match[2]),
    });
    if (deletion.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    // The toast reports the OUTCOME, so it waits for the CAS. Answering
    // "Deleted." up front and then contradicting it is worse than a
    // slightly later toast.
    if (deletion.kind === "routing_changed") {
      await ctx.answerCallbackQuery();
      await ctx.reply(messages.aliasActions.routingChanged, { parse_mode: "HTML" });
      return;
    }
    const alias = deletion.alias;
    await ctx.answerCallbackQuery(messages.aliasActions.deletedToast);
    const chat = await findChatById(getDb(), alias.chatId);
    const title = chat?.title ?? alias.chatId.toString();
    await replaceTappedMessage(ctx, () => editAliasListMenu(ctx, getDb(), alias.chatId, title));
  });

  // Move entry points accept EITHER normal admin rights or the orphan
  // fallback, so an alias in a dead chat stays movable by its creator.
  const assertMoveAccess = async (
    ctx: Parameters<typeof assertAliasAccess>[0],
    aliasId: string,
  ): Promise<boolean> => {
    const path = await resolveMoveAuthzPath(getDb(), ctx, aliasId);
    if (!path) await ctx.answerCallbackQuery("⛔ Access denied");
    return path !== null;
  };

  // mv:{aliasId} — open the move picker
  bot.callbackQuery(CB_ALIAS_MOVE.pattern, async (ctx) => {
    if (!(await assertMoveAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await replaceTappedMessage(ctx, () => editMovePickerMenu(ctx, getDb(), ctx.match[1]));
  });

  // mt:{aliasId}:{chatId}:{version} — confirm a chosen move target
  bot.callbackQuery(CB_ALIAS_MOVE_TARGET.pattern, async (ctx) => {
    if (!(await assertMoveAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await replaceTappedMessage(ctx, () =>
      editMoveConfirmMenu(ctx, getDb(), ctx.match[1], BigInt(ctx.match[2]), Number(ctx.match[3])),
    );
  });

  // mc:{aliasId}:{chatId}:{version} — execute the move. Authorization is
  // re-resolved FRESH inside executeAliasMove; this is only the cheap gate.
  bot.callbackQuery(CB_ALIAS_MOVE_CONFIRM.pattern, async (ctx) => {
    if (!(await assertMoveAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await executeAliasMove(ctx, getDb(), ctx.match[1], BigInt(ctx.match[2]), Number(ctx.match[3]));
  });

  // orp:{aliasId} — orphan recovery menu (Move / Delete only).
  // editOrphanMenu answers the callback on every path.
  bot.callbackQuery(CB_ALIAS_ORPHAN.pattern, async (ctx) => {
    await editOrphanMenu(ctx, getDb(), ctx.match[1]);
  });

  // orpd:{aliasId}:{version} — orphan delete
  bot.callbackQuery(CB_ALIAS_ORPHAN_DELETE.pattern, async (ctx) => {
    await ctx.answerCallbackQuery();
    await executeOrphanDelete(ctx, getDb(), ctx.match[1], Number(ctx.match[2]));
  });

  // tp:{aliasId}:{version} — deliver in the topic this menu was opened in
  bot.callbackQuery(CB_ALIAS_SET_TOPIC.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const threadId = ctx.callbackQuery.message?.message_thread_id ?? null;
    const updated = await setAliasTopicWithCas(getDb(), {
      aliasId: ctx.match[1],
      expectedVersion: Number(ctx.match[2]),
      threadId: threadId === null ? null : BigInt(threadId),
    });
    if (!updated.ok) {
      await ctx.answerCallbackQuery();
      await ctx.reply(messages.aliasActions.routingChanged, { parse_mode: "HTML" });
      return;
    }
    await ctx.answerCallbackQuery(
      threadId === null ? messages.aliasMenu.topicCleared : messages.aliasMenu.topicSet,
    );
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), ctx.match[1]));
  });

  // tg:{aliasId}:{version} — clear the topic, deliver in General
  bot.callbackQuery(CB_ALIAS_CLEAR_TOPIC.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const updated = await setAliasTopicWithCas(getDb(), {
      aliasId: ctx.match[1],
      expectedVersion: Number(ctx.match[2]),
      threadId: null,
    });
    if (!updated.ok) {
      await ctx.answerCallbackQuery();
      await ctx.reply(messages.aliasActions.routingChanged, { parse_mode: "HTML" });
      return;
    }
    await ctx.answerCallbackQuery(messages.aliasMenu.topicCleared);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), ctx.match[1]));
  });

  // mx:{openerId} — dismiss a menu. Only the opener may close it (matters in
  // groups). If the message is too old to delete, strip its keyboard so the
  // button is never left inert.
  bot.callbackQuery(CB_MENU_CLOSE.pattern, async (ctx) => {
    if (ctx.from && String(ctx.from.id) !== ctx.match[1]) {
      await ctx.answerCallbackQuery();
      return;
    }
    await ctx.answerCallbackQuery();
    await closeMenuMessage(ctx);
  });

  // ac:{aliasId} — alias settings
  bot.callbackQuery(CB_ALIAS_SETTINGS.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await redrawAliasSettings(ctx, ctx.match[1], await resolveLocale(ctx, getDb()));
  });

  // set_mode:{aliasId}:{mode} — apply render mode
  bot.callbackQuery(CB_SET_MODE.pattern, async (ctx) => {
    const [, aliasId, mode] = ctx.match;
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    const locale = await resolveLocale(ctx, getDb());
    const messages = getMessages(locale);
    const updated = await setAliasRenderMode(getDb(), aliasId, mode);
    if (updated.kind === "invalid_mode") {
      await ctx.answerCallbackQuery(messages.settingsCommand.invalidModeToast);
      return;
    }
    await ctx.answerCallbackQuery(messages.settingsCommand.modeSetToast(updated.mode));
    await redrawAliasSettings(ctx, aliasId, locale);
  });

  // toggle_body_dedup:{aliasId} — toggle body-hash dedup for an alias
  bot.callbackQuery(CB_TOGGLE_BODY_DEDUP.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    const locale = await resolveLocale(ctx, getDb());
    const messages = getMessages(locale);
    const toggled = await toggleAliasBodyDedup(getDb(), aliasId);
    if (toggled.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    await ctx.answerCallbackQuery(messages.settingsCommand.bodyDedupToast(toggled.enabled));
    await redrawAliasSettings(ctx, aliasId, locale);
  });

  // toggle_privacy_mode:{aliasId} — toggle privacy mode for an alias
  bot.callbackQuery(CB_TOGGLE_PRIVACY_MODE.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    const locale = await resolveLocale(ctx, getDb());
    const messages = getMessages(locale);
    const toggled = await toggleAliasPrivacyMode(getDb(), aliasId);
    if (toggled.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    await ctx.answerCallbackQuery(messages.settingsCommand.privacyToast(toggled.enabled));
    await redrawAliasSettings(ctx, aliasId, locale);
  });

  // al:{aliasId} — allow rules menu
  bot.callbackQuery(CB_ALLOW_RULES.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1]))) return;
    await ctx.answerCallbackQuery();
    await replaceTappedMessage(ctx, () => editAllowRulesMenu(ctx, getDb(), ctx.match[1]));
  });

  // dr:{ruleId} — delete allow rule
  bot.callbackQuery(CB_DELETE_RULE.pattern, async (ctx) => {
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const rule = await findAllowRuleById(getDb(), ctx.match[1]);
    if (!rule) {
      await ctx.answerCallbackQuery(messages.common.ruleNotFoundShort);
      return;
    }
    if (!(await assertAliasAccess(ctx, rule.emailAddressId, { fresh: true }))) return;
    const removed = await removeAllowRuleById(getDb(), rule.id);
    await ctx.answerCallbackQuery(
      removed ? messages.allowCommand.removedToast : messages.common.ruleNotFoundShort,
    );
    await replaceTappedMessage(ctx, () => editAllowRulesMenu(ctx, getDb(), rule.emailAddressId));
  });

  // aa:{aliasId} — start add allow rule flow
  bot.callbackQuery(CB_ADD_RULE.pattern, async (ctx) => {
    if (!(await assertHostedAliasReady(ctx, ctx.match[1]))) return;
    if (!(await assertAliasAccess(ctx, ctx.match[1], { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const alias = await findAliasById(getDb(), ctx.match[1]);
    const promptMessage = ctx.callbackQuery.message;
    if (!alias || !promptMessage) return;

    const locale = await resolveLocale(ctx, getDb());
    const messages = getMessages(locale);
    const keyboard = buildQuickAllowKeyboard(alias.id, locale)
      .row()
      .text(messages.newemail.cancelButton, CB_CANCEL_ADD_RULE.build(alias.id));
    const prompt = messages.allowCommand.addRulePrompt(escapeHtml(alias.fullAddress));
    if (
      !(await showPromptOnTappedMessage(
        ctx,
        promptText(prompt, promptMessage.chat.type, messages),
        keyboard,
      ))
    ) {
      return;
    }
    // Reopening on a menu message whose earlier add-rule prompt ended: quick
    // picks on this fresh prompt work again.
    clearPromptEnded(promptMessage.chat.id, promptMessage.message_id);
    openPromptOnMessage(ctx.from.id, {
      action: "allowrule",
      aliasId: alias.id,
      aliasLocalPart: alias.localPart,
      promptChatId: promptMessage.chat.id,
      promptMessageId: promptMessage.message_id,
    });
  });

  // na:{aliasId} — cancel add allow rule
  bot.callbackQuery(CB_CANCEL_ADD_RULE.pattern, async (ctx) => {
    if (!(await assertAliasAccess(ctx, ctx.match[1]))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    await ctx.answerCallbackQuery(messages.aliasActions.cancelledToast);
    endPromptsOnTappedMessage(ctx);
    const tapped = ctx.callbackQuery.message;
    // A queued quick-allow pick from the cancelled prompt must not add a rule.
    if (tapped) markPromptEnded(tapped.chat.id, tapped.message_id);
    await replaceTappedMessage(ctx, () => editAllowRulesMenu(ctx, getDb(), ctx.match[1]));
  });

  // si:{aliasId}:{o|g|a} — "who will send to this address?" on the alias-created message
  bot.callbackQuery(CB_SENDER_INTENT.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertHostedAliasReady(ctx, aliasId))) return;
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const alias = await findAliasById(getDb(), aliasId);
    const promptMessage = ctx.callbackQuery.message;
    if (!alias || !promptMessage) return;
    const intent = SENDER_INTENT_BY_CODE[ctx.match[2] as keyof typeof SENDER_INTENT_BY_CODE];
    const chatId = promptMessage.chat.id;
    const messageId = promptMessage.message_id;
    // A tap that left before the prompt on this message was answered: its
    // buttons are gone, and it must not open a new prompt.
    if (promptEnded(chatId, messageId)) return;
    const open = getPending(ctx.from.id);
    if (
      open?.action === "allowrule" &&
      open.intent === intent &&
      open.promptChatId === chatId &&
      open.promptMessageId === messageId
    ) {
      return; // a double tap
    }

    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const shown = await showPromptOnTappedMessage(
      ctx,
      promptText(
        senderIntentPrompt(messages, intent, escapeHtml(alias.fullAddress)),
        promptMessage.chat.type,
        messages,
      ),
      new InlineKeyboard().text(
        messages.senderIntent.backButton,
        CB_SENDER_INTENT_BACK.build(aliasId),
      ),
    );
    if (!shown) return;
    // Re-check after the edit await: a concurrent answer on this message may
    // have ended the prompt while editMessageText was in flight.
    if (promptEnded(chatId, messageId)) return;
    openPromptOnMessage(ctx.from.id, {
      action: "allowrule",
      aliasId,
      aliasLocalPart: alias.localPart,
      intent,
      promptChatId: chatId,
      promptMessageId: messageId,
    });
    recordSenderIntent(intent, "picked");
  });

  bot.callbackQuery(CB_ALIAS_DEMO.pattern, aliasDemoCallback);

  // sf:{aliasId} — wait for the first mail
  bot.callbackQuery(CB_FIRST_MAIL_OPEN.pattern, firstMailOpenCallback);

  // fm:{deliveryLogId} — allow the sender of the first mail
  bot.callbackQuery(CB_FIRST_MAIL_ALLOW.pattern, firstMailAllowCallback);

  // sb:{aliasId} — the question, from the alias-created message or back from a prompt
  bot.callbackQuery(CB_SENDER_INTENT_BACK.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId))) return;
    await ctx.answerCallbackQuery();
    const tapped = ctx.callbackQuery.message;
    // Answered already: the buttons were on their way out when this was tapped.
    if (!tapped || promptEnded(tapped.chat.id, tapped.message_id)) return;
    forgetPromptOnTappedMessage(ctx);
    const alias = await findAliasById(getDb(), aliasId);
    if (!alias) return;
    const locale = await resolveLocale(ctx, getDb());
    await ctx
      .editMessageText(getMessages(locale).senderIntent.question(escapeHtml(alias.fullAddress)), {
        parse_mode: "HTML",
        reply_markup: buildSenderIntentKeyboard(aliasId, locale),
      })
      .catch(() => {});
  });

  // qa:{aliasId}:{domain} — quick-add allow domain, then the alias detail menu
  bot.callbackQuery(CB_QUICK_ALLOW.pattern, (ctx) =>
    quickAllow(ctx, ctx.match[1], ctx.match[2], "detail"),
  );

  // qr:{aliasId}:{domain} — quick-add allow domain, then the allow-rules menu
  bot.callbackQuery(CB_QUICK_ALLOW_RULES.pattern, (ctx) =>
    quickAllow(ctx, ctx.match[1], ctx.match[2], "rules"),
  );

  // rn:{aliasId}:{token} — one-tap allow from a first-bounce notice
  bot.callbackQuery(CB_ACTIVATION_ALLOW.pattern, (ctx) => activationAllowCallback(ctx));

  // rl:{aliasId} — allow-rules menu from a first-bounce notice, as a new message
  bot.callbackQuery(CB_ACTIVATION_RULES.pattern, activationRulesCallback);

  // rjn:{on|off} — the account toggle in bare /settings
  bot.callbackQuery(CB_REJECTION_NOTICES_SET.pattern, rejectionNoticesSetCallback);

  // ale:{aliasId} — start label-edit flow
  bot.callbackQuery(CB_ALIAS_LABEL_EDIT.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    await ctx.answerCallbackQuery();
    if (!ctx.from) return;
    const alias = await findAliasById(getDb(), aliasId);
    const promptMessage = ctx.callbackQuery.message;
    if (!alias || !promptMessage) return;

    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const keyboard = new InlineKeyboard().text(
      messages.label.cancelButton,
      CB_ALIAS_LABEL_CANCEL.build(aliasId),
    );
    const prompt = messages.label.prompt(
      escapeHtml(alias.fullAddress),
      alias.label ? escapeHtml(alias.label) : null,
    );
    if (
      !(await showPromptOnTappedMessage(
        ctx,
        promptText(prompt, promptMessage.chat.type, messages),
        keyboard,
      ))
    ) {
      return;
    }
    openPromptOnMessage(ctx.from.id, {
      action: "alias_label",
      aliasId,
      promptChatId: promptMessage.chat.id,
      promptMessageId: promptMessage.message_id,
    });
  });

  // alc:{aliasId} — clear label
  bot.callbackQuery(CB_ALIAS_LABEL_CLEAR.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const cleared = await setAliasLabel(getDb(), aliasId, null);
    if (cleared.kind === "not_found") {
      await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
      return;
    }
    await ctx.answerCallbackQuery(messages.label.clearedToast);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), aliasId));
  });

  // alx:{aliasId} — cancel label-edit
  bot.callbackQuery(CB_ALIAS_LABEL_CANCEL.pattern, async (ctx) => {
    const aliasId = ctx.match[1];
    if (!(await assertAliasAccess(ctx, aliasId))) return;
    endPromptsOnTappedMessage(ctx);
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    await ctx.answerCallbackQuery(messages.label.cancelledToast);
    await replaceTappedMessage(ctx, () => editAliasDetailMenu(ctx, getDb(), aliasId));
  });

  return bot;
}

function isPreAuthPublicEntryPoint(ctx: Context): boolean {
  const text = ctx.message?.text?.trim();
  if (text?.startsWith("/")) {
    const command = text.slice(1).split(/\s+/, 1)[0]?.split("@", 1)[0];
    return command ? PRE_AUTH_COMMANDS.has(command) : false;
  }
  const data = ctx.callbackQuery?.data;
  return data ? PRE_AUTH_CALLBACKS.has(data) : false;
}

/**
 * Pushes the localized bot-command menu (the autocomplete shown on `/` in
 * Telegram) to the Bot API for every supported locale, plus a default that
 * Telegram falls back to for unknown languages.
 *
 * Idempotent — Telegram stores the last value per `language_code`. Call once
 * at startup after `getMe` so the bot is initialized.
 */
export async function syncBotCommands(bot: Bot): Promise<void> {
  // Default (no language_code) — used by Telegram when the user's interface
  // language doesn't match any explicit variant. Set to the project's default.
  await bot.api.setMyCommands(getMessages(DEFAULT_LOCALE).botCommands);
  for (const locale of SUPPORTED_LOCALES) {
    if (locale === DEFAULT_LOCALE) continue;
    await bot.api.setMyCommands(getMessages(locale).botCommands, {
      language_code: locale,
    });
  }
}

/**
 * /label <alias-name> <text…> — sets an alias label.
 *
 * Use `/label <alias-name> --clear` to remove an existing label. Calling the
 * command without a label argument shows usage so users don't accidentally
 * wipe their existing label.
 */
async function labelHandler(ctx: Context): Promise<void> {
  if (!ctx.from) return;
  const locale = await resolveLocale(ctx, getDb());
  const messages = getMessages(locale);
  const raw = (ctx as Context & { match?: string }).match ?? "";
  const trimmed = String(raw).trim();
  if (!trimmed) {
    await ctx.reply(messages.label.usage, { parse_mode: "HTML" });
    return;
  }
  const firstSpace = trimmed.indexOf(" ");
  const aliasName = firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace);
  const labelInput = firstSpace === -1 ? "" : trimmed.slice(firstSpace + 1).trim();

  // No label text → show usage rather than silently clearing the label.
  if (!labelInput) {
    await ctx.reply(messages.label.usage, { parse_mode: "HTML" });
    return;
  }

  const result = await resolveManageableAlias(
    getDb(),
    ctx.api,
    ctx.from.id,
    BigInt(ctx.chat!.id),
    aliasName,
    ctx.chat!.type,
  );
  if (!result.ok) {
    await ctx.reply(aliasResolutionError(result, aliasName, ctx.chat!.type, locale), {
      parse_mode: "HTML",
    });
    return;
  }

  const alias = result.alias;
  const address = escapeHtml(alias.fullAddress);
  const labelled = await setAliasLabel(getDb(), alias.id, labelInput, { allowClearFlag: true });
  switch (labelled.kind) {
    case "set":
      await ctx.reply(messages.label.setSuccess(escapeHtml(labelled.label), address), {
        parse_mode: "HTML",
      });
      return;
    case "cleared":
      await ctx.reply(messages.label.cleared(address), { parse_mode: "HTML" });
      return;
    case "too_long":
      await ctx.reply(messages.label.tooLong);
      return;
    case "empty":
      await ctx.reply(messages.label.usage, { parse_mode: "HTML" });
      return;
    case "not_found":
      await ctx.reply(messages.common.aliasNotFound);
      return;
  }
}

/**
 * A command in a prompt's chat ends the prompt, buttons included, before any
 * command runs: also /start and the other commands handled before auth.
 */
export async function endPromptOnCommand(ctx: Context, next: NextFunction): Promise<void> {
  const text = ctx.message?.text ?? "";
  if (ctx.from && text.startsWith("/")) {
    const pending = getPending(ctx.from.id);
    if (pending && ctx.chat?.id === pending.promptChatId) {
      clearPending(ctx.from.id);
      await clearPromptKeyboard(ctx, pending);
    }
  }
  return next();
}

export async function handlePendingTextMessage(ctx: Context, next: NextFunction): Promise<void> {
  if (!ctx.from) return next();
  const text = ctx.message?.text ?? "";

  const pending = getPending(ctx.from.id);
  // A prompt is answered only in the chat it was shown in; elsewhere the
  // user's messages, commands included, leave it alone.
  if (!pending || ctx.chat?.id !== pending.promptChatId) return next();

  // A command in the prompt's chat ends the prompt, buttons included, and
  // runs as usual.
  if (text.startsWith("/")) {
    clearPending(ctx.from.id);
    await clearPromptKeyboard(ctx, pending);
    return next();
  }

  // A prompt that turned an answer down and then waited too long is over;
  // this text is not for it.
  if (retryWindowClosed(pending)) {
    clearPending(ctx.from.id);
    await clearPromptKeyboard(ctx, pending);
    return next();
  }

  if (pending.action === "newemail") {
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    if (!(await hasActiveHostedUser(getDb(), BigInt(ctx.from.id)))) {
      clearPending(ctx.from.id);
      await clearPromptKeyboard(ctx, pending);
      await ctx.reply(messages.common.hostedAccountInactive);
      return;
    }

    if (!(await canManageChat(ctx.api, ctx.from.id, pending.chatId, { fresh: true }))) {
      clearPending(ctx.from.id);
      await clearPromptKeyboard(ctx, pending);
      await ctx.reply(messages.common.accessDenied);
      return;
    }
    // Another message while this name is being created is not a name.
    if (pending.inFlight) return;
    const userId = ctx.from.id;
    const inFlight: PendingNewEmail = { ...pending, inFlight: true };
    setPending(userId, inFlight);
    // A name the user can fix keeps the prompt open for another try, within
    // the retry window and limit, and only in a DM: in a group the next
    // message is likely meant for the other members.
    const canRetry = ctx.chat?.type === "private" && afterRejection(pending) !== undefined;
    // Ends this prompt unless it was cancelled or replaced meanwhile (that
    // one stands). True when it was still this prompt.
    const endIfStillOurs = async (): Promise<boolean> => {
      if (getPending(userId) !== inFlight) return false;
      clearPending(userId);
      await clearPromptKeyboard(ctx, pending);
      return true;
    };
    let result: Awaited<ReturnType<typeof createEmailAlias>>;
    try {
      result = await createEmailAlias(
        ctx,
        text.trim(),
        pending.chatId,
        pending.messageThreadId ?? null,
        pending.chatTitle,
        { attempt: pending.rejections ? "retry" : "first", canRetry },
      );
    } catch (err) {
      // Never leave the prompt stuck in flight with live buttons.
      await endIfStillOurs();
      throw err;
    }
    if (getPending(userId) !== inFlight) return;
    const reopened =
      canRetry && result && isNameRejection(result) ? afterRejection(pending) : undefined;
    if (reopened) {
      // The prompt message and its buttons stay; the next text is another try.
      setPending(userId, reopened);
      return;
    }
    await endIfStillOurs();
    return;
  }

  if (pending.action === "alias_label") {
    const messages = getMessages(await resolveLocale(ctx, getDb()));
    const alias = await findAliasById(getDb(), pending.aliasId);
    if (!alias) {
      clearPending(ctx.from.id);
      await ctx.reply(messages.common.aliasNotFound);
      return;
    }
    if (!(await canManageAlias(getDb(), ctx.api, ctx.from.id, pending.aliasId, { fresh: true }))) {
      clearPending(ctx.from.id);
      await ctx.reply(messages.common.accessDenied);
      return;
    }
    // A label the user can fix keeps the prompt open for another try.
    const input = parseAliasLabelInput(text);
    if (input.kind === "empty") {
      await ctx.reply(messages.label.emptyInput);
      return;
    }
    if (input.kind === "too_long") {
      await ctx.reply(messages.label.tooLong);
      return;
    }
    // Ended before the write, so a second message meanwhile is not a label.
    clearPending(ctx.from.id);
    await clearPromptKeyboard(ctx, pending);
    const labelled = await setAliasLabel(
      getDb(),
      pending.aliasId,
      input.kind === "set" ? input.label : null,
    );
    if (labelled.kind === "not_found") {
      await ctx.reply(messages.common.aliasNotFound);
      return;
    }
    await sendAliasDetailMenu(ctx, getDb(), pending.aliasId);
    return;
  }

  if (pending.action !== "allowrule") return;

  const messages = getMessages(await resolveLocale(ctx, getDb()));
  const alias = await findAliasById(getDb(), pending.aliasId);
  if (!alias) {
    clearPending(ctx.from.id);
    await ctx.reply(messages.common.aliasNotFound);
    return;
  }
  if (!(await hasActiveHostedUser(getDb(), alias.createdBy))) {
    clearPending(ctx.from.id);
    await ctx.reply(messages.allowCommand.subscriptionInactive(escapeHtml(alias.localPart)), {
      parse_mode: "HTML",
    });
    return;
  }
  if (!(await canManageAlias(getDb(), ctx.api, ctx.from.id, pending.aliasId, { fresh: true }))) {
    clearPending(ctx.from.id);
    await ctx.reply(messages.common.accessDenied);
    return;
  }
  const answer = pending.intent
    ? parseSenderIntentAnswer(pending.intent, text)
    : parseAllowValue(text);
  if (!answer) {
    // The reply shows the format; in a DM the next text is another try,
    // within the retry window and limit.
    const reopened = ctx.chat?.type === "private" ? afterRejection(pending) : undefined;
    if (reopened) {
      setPending(ctx.from.id, reopened);
    } else if (pending.intent) {
      // The question comes back, so the alias-created message keeps a way on.
      clearPending(ctx.from.id);
      await restoreSenderQuestion(ctx, pending, alias.fullAddress);
    } else {
      clearPending(ctx.from.id);
      await clearPromptKeyboard(ctx, pending);
    }
    const invalid =
      pending.intent === "own" || pending.intent === "gmail"
        ? messages.senderIntent.invalidEmail
        : messages.allowCommand.invalidFormat;
    await ctx.reply(reopened ? `${invalid}\n\n${messages.allowCommand.retryHint}` : invalid, {
      parse_mode: "HTML",
    });
    return;
  }
  clearPending(ctx.from.id);
  await clearPromptKeyboard(ctx, pending);
  if (pending.intent) {
    // Stopped by the plan's rule limit: the question comes back, as a
    // one-rule answer may still fit.
    if (!(await saveSenderIntent(ctx, getDb(), alias, pending.intent, answer))) {
      await restoreSenderQuestion(ctx, pending, alias.fullAddress);
    }
    return;
  }
  if (!(await addAllowRuleForAlias(ctx, getDb(), alias, text))) {
    return;
  }
  await sendAllowRulesMenu(ctx, getDb(), pending.aliasId);
}

/**
 * The tapper's open name prompt behind the tapped button: same chat, same
 * message when its id is known, and for `chatId` when given. A stale button
 * (another prompt since, or one in another chat) gets undefined.
 */
function pendingNewEmailHere(ctx: Context, chatId?: bigint): PendingNewEmail | undefined {
  const here = tappedMessage(ctx);
  if (!ctx.from || !here) return undefined;
  const pending = matchPendingOnMessage(getPending(ctx.from.id), here, "newemail");
  if (chatId !== undefined && pending?.chatId !== chatId) return undefined;
  return pending;
}

/** Where the tapped button sits: its chat, and its message when Telegram sent it. */
function tappedMessage(ctx: Context): { chatId: number; messageId?: number } | undefined {
  if (!ctx.chat) return undefined;
  return { chatId: ctx.chat.id, messageId: ctx.callbackQuery?.message?.message_id };
}

/**
 * Edits the tapped message into a prompt. False when the prompt is not on
 * screen, so the caller registers nothing: no prompt listens for an answer
 * nobody was asked for. A redraw refused as not modified (a double tap) is
 * on screen already.
 */
async function showPromptOnTappedMessage(
  ctx: Context,
  text: string,
  keyboard: InlineKeyboard,
): Promise<boolean> {
  try {
    await ctx.editMessageText(text, { parse_mode: "HTML", reply_markup: keyboard });
    return true;
  } catch (error) {
    if (isMessageNotModified(error)) return true;
    getLogger().warn(
      { err: error, chatId: ctx.chat?.id, messageId: ctx.callbackQuery?.message?.message_id },
      "Prompt not shown: edit failed",
    );
    return false;
  }
}

/**
 * Registers a prompt that is on screen on its message. One prompt per
 * message: another member's open prompt on it ends here.
 */
function openPromptOnMessage(userId: number, pending: PendingAction): void {
  if (pending.promptMessageId !== undefined) {
    clearPendingOnMessage(pending.promptChatId, pending.promptMessageId);
  }
  setPending(userId, pending);
}

/**
 * Cancel on a prompt: the tapped message is redrawn, so every prompt shown
 * on it ends, the tapper's and another member's. A prompt the tapper opened
 * since in another chat or on another message stays open.
 */
function endPromptsOnTappedMessage(ctx: Context): void {
  const here = tappedMessage(ctx);
  if (!here) return;
  if (ctx.from) clearPendingIfOnMessage(ctx.from.id, here);
  if (here.messageId !== undefined) clearPendingOnMessage(here.chatId, here.messageId);
}

/**
 * qa / qr: a quick pick adds its domain as an allow rule, then shows the
 * alias detail menu (from the alias-created message) or the allow-rules
 * menu (from the add-rule prompt, which the pick answers).
 */
async function quickAllow(
  ctx: Parameters<typeof assertAliasAccess>[0],
  aliasId: string,
  domain: string,
  then: "detail" | "rules",
): Promise<void> {
  if (!(await assertHostedAliasReady(ctx, aliasId))) return;
  if (!(await assertAliasAccess(ctx, aliasId, { fresh: true }))) return;
  const tapped = ctx.callbackQuery.message;
  // A queued quick pick from an add-rule prompt that was already cancelled or
  // answered must not add the domain.
  if (then === "rules" && tapped && promptEnded(tapped.chat.id, tapped.message_id)) {
    await ctx.answerCallbackQuery();
    return;
  }
  const messages = getMessages(await resolveLocale(ctx, getDb()));
  const alias = await findAliasById(getDb(), aliasId);
  if (!alias) {
    await ctx.answerCallbackQuery(messages.common.aliasNotFoundShort);
    return;
  }
  await ctx.answerCallbackQuery(messages.allowCommand.addingToast);
  if (!(await addAllowRuleForAlias(ctx, getDb(), alias, domain))) return;
  if (then === "detail") {
    // The user sees the new state and next steps.
    await editAliasDetailMenu(ctx, getDb(), aliasId)
      .then(() => forgetPromptOnTappedMessage(ctx))
      .catch(() => {});
    return;
  }
  // A quick pick on the add-rule prompt answers it, whoever tapped it:
  // later text is no longer an allow rule, and a second queued quick pick
  // must not add another domain. A prompt open elsewhere stays.
  forgetPromptOnTappedMessage(ctx);
  if (tapped) markPromptEnded(tapped.chat.id, tapped.message_id);
  await editAllowRulesMenu(ctx, getDb(), aliasId).catch(() => {});
}

/** The alias settings screen, redrawn on the tapped message from the alias as stored now. */
async function redrawAliasSettings(ctx: Context, aliasId: string, locale: Locale): Promise<void> {
  const alias = await findAliasById(getDb(), aliasId);
  if (!alias) return;
  await ctx.editMessageText(buildAliasSettingsText(alias, locale), {
    parse_mode: "HTML",
    reply_markup: buildAliasSettingsKeyboard(alias, true, locale),
  });
  forgetPromptOnTappedMessage(ctx);
}

/**
 * Runs a callback redraw of the tapped message and forgets any prompt that
 * was previously shown on it once the redraw succeeds, so a hidden prompt
 * cannot consume the next message in a group.
 */
async function replaceTappedMessage(ctx: Context, redraw: () => Promise<unknown>): Promise<void> {
  await redraw();
  forgetPromptOnTappedMessage(ctx);
  const message = ctx.callbackQuery?.message;
  if (message) markPromptEnded(message.chat.id, message.message_id);
}

/** Ends the name prompt behind a Cancel tap; the toast and screen depend on the chat. */
async function cancelNamePrompt(ctx: Context): Promise<void> {
  const messages = getMessages(await resolveLocale(ctx, getDb()));
  await ctx.answerCallbackQuery(messages.newemail.cancelledToast);
  const here = tappedMessage(ctx);
  if (ctx.from && here) clearPendingIfOnMessage(ctx.from.id, here, "newemail");
  const tapped = ctx.callbackQuery?.message;
  // An Auto name tap sent just before this Cancel must not create an alias.
  if (tapped) markPromptEnded(tapped.chat.id, tapped.message_id);
  if (ctx.chat?.type !== "private") {
    await closeMenuMessage(ctx);
    return;
  }
  await replaceTappedMessage(ctx, () => editChatSelectionMenu(ctx, getDb()));
}

/**
 * A forum topic of the tapped message, only when that message is in the chat
 * the alias is for: a menu in the DM (which can have topics too) managing a
 * group must not hand the DM's topic to the group's alias.
 */
function topicInTargetChat(
  message:
    | { chat: { id: number }; is_topic_message?: boolean; message_thread_id?: number }
    | undefined,
  chatId: bigint,
): bigint | null {
  return message !== undefined && BigInt(message.chat.id) === chatId ? forumTopicOf(message) : null;
}

/** Ends the prompt of whoever opened the tapped message, which is about to go. */
function forgetPromptOnTappedMessage(ctx: Context): void {
  const message = ctx.callbackQuery?.message;
  if (message) clearPendingOnMessage(message.chat.id, message.message_id);
}

/** Deletes a menu message; one too old to delete loses its keyboard instead. */
async function closeMenuMessage(ctx: Context): Promise<void> {
  try {
    await ctx.deleteMessage();
  } catch {
    await ctx.editMessageReplyMarkup().catch(() => {});
  }
  forgetPromptOnTappedMessage(ctx);
  const message = ctx.callbackQuery?.message;
  if (message) markPromptEnded(message.chat.id, message.message_id);
}

/**
 * The bot's last-resort error log. A second tap that would redraw the same
 * message is refused by Telegram with "message is not modified"; nothing is
 * wrong, so it stays out of the error level.
 */
export function logBotError(
  logger: Pick<ReturnType<typeof getLogger>, "debug" | "error">,
  err: { error: unknown; ctx: { update: unknown } },
): void {
  if (isMessageNotModified(err.error)) {
    logger.debug({ err: err.error }, "Bot edit skipped: message not modified");
    return;
  }
  logger.error({ err: err.error, update: err.ctx.update }, "Bot error");
}

function isMessageNotModified(error: unknown): boolean {
  return error instanceof GrammyError && error.description.includes("message is not modified");
}

/** Puts "who will send to this address?" back on a closed sender-intent prompt. */
async function restoreSenderQuestion(
  ctx: Context,
  pending: { aliasId: string; promptChatId: number; promptMessageId?: number },
  fullAddress: string,
): Promise<void> {
  if (!pending.promptMessageId) return;
  // Its buttons work again, even if the prompt was marked ended a moment ago.
  clearPromptEnded(pending.promptChatId, pending.promptMessageId);
  const locale = await resolveLocale(ctx, getDb());
  await ctx.api
    .editMessageText(
      pending.promptChatId,
      pending.promptMessageId,
      getMessages(locale).senderIntent.question(escapeHtml(fullAddress)),
      { parse_mode: "HTML", reply_markup: buildSenderIntentKeyboard(pending.aliasId, locale) },
    )
    .catch(() => {});
}

async function clearPromptKeyboard(
  ctx: Context,
  pending: { promptChatId: number; promptMessageId?: number },
): Promise<void> {
  if (!pending.promptMessageId) return;
  markPromptEnded(pending.promptChatId, pending.promptMessageId);
  await ctx.api
    .editMessageReplyMarkup(pending.promptChatId, pending.promptMessageId, {
      reply_markup: undefined,
    })
    .catch(() => {});
}
