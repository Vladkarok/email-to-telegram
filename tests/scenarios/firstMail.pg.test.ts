/**
 * Scenario: "Accept the first mail". An alias with no allow rules rejects
 * everything until its owner opens the window; then one authenticated mail is
 * delivered with an offer to allow its sender, and the alias rejects again.
 */
import type { CallbackQueryContext, Context, InlineKeyboard } from "grammy";
import pino from "pino";
import { describe, expect, it } from "vitest";
import {
  firstMailAllowCallback,
  firstMailOpenCallback,
  offerFirstMailSender,
} from "../../src/activation/firstMail.js";
import { addAllowRuleForOwner } from "../../src/aliases/allowRules.js";
import { createAliasForChat } from "../../src/aliases/creation.js";
import { pauseAlias, resumeAlias } from "../../src/aliases/settings.js";
import { getMessages } from "../../src/i18n/index.js";
import { aliasDemoCallback } from "../../src/telegram/aliasDemo.js";
import { CB_ALIAS_DEMO } from "../../src/telegram/callbacks.js";
import { replyForAliasCreation } from "../../src/telegram/commands/newemail.js";
import { getPending, markPromptEnded, setPending } from "../../src/telegram/session.js";
import { createMockCtx } from "../helpers/mockContext.js";
import { hasTestDatabase } from "../helpers/pgTestDb.js";
import { getDb, getPlanDefinition, runCleanup } from "./entrypoints.js";
import {
  ALIAS_ADDRESS,
  ALLOWED_DOMAIN,
  ALLOWED_SENDER,
  HOSTED_DOMAIN,
  OTHER_DOMAIN,
  OTHER_SENDER,
  OWNER,
  SCENARIO_TEST_TIMEOUT_MS,
  envelopeFor,
  useScenarioHarness,
} from "./harness.js";
import { buildMail, publishSenderDomain } from "./mail.js";

type KeyboardReply = [string, { reply_markup: InlineKeyboard }];
const en = getMessages("en");
let nextMessageId = 500;

function mailFrom(from: string, { signed = true }: { signed?: boolean } = {}): Promise<Buffer> {
  return buildMail({
    from,
    to: ALIAS_ADDRESS,
    subject: `Hello from ${from}`,
    text: "Confirm your address.",
    ...(signed ? { signAs: from.split("@")[1] } : {}),
  });
}

describe.skipIf(!hasTestDatabase)(
  "scenario: accept the first mail",
  { timeout: SCENARIO_TEST_TIMEOUT_MS },
  () => {
    const h = useScenarioHarness();

    /** The owner's own chat, so the owner may manage the alias without a Telegram lookup. */
    async function seedBareAlias(): Promise<string> {
      return (await h.seedAlias({ allow: [], chatId: OWNER, chatType: "private" })).id;
    }

    async function tap(
      callback: (ctx: CallbackQueryContext<Context>) => Promise<void>,
      id: string,
      from = OWNER,
      messageId = nextMessageId++,
    ) {
      const ctx = createMockCtx({ fromId: Number(from), chatType: "private" });
      Object.assign(ctx, {
        match: ["", id],
        callbackQuery: { message: { message_id: messageId, chat: ctx.chat } },
      });
      await callback(ctx as unknown as CallbackQueryContext<Context>);
      return ctx;
    }

    async function send(from: string, options?: { signed?: boolean }): Promise<number> {
      const response = await h.raw(await mailFrom(from, options), envelopeFor(from));
      await h.waitForSettledDeliveries();
      await h.waitForNotices();
      return response.statusCode;
    }

    /** Until some other connection waits for a lock. */
    async function waitForLockWaiter(): Promise<void> {
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [row] = await h.query<{ n: number }>(
          "select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        );
        if (row.n > 0) return;
        if (Date.now() > deadline) throw new Error("nothing waits for a lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    }

    const rules = () =>
      h.query<{ match_type: string; match_value: string }>(
        "select match_type, match_value from allow_rules order by match_value",
      );

    /** The callback data of the offer under a delivered first mail. */
    function offers(): Array<{ text: string; data: string }> {
      return h.telegram.callsTo("sendMessage").flatMap((call) => {
        const markup = call.payload["reply_markup"] as
          | { inline_keyboard: Array<Array<{ callback_data?: string }>> }
          | undefined;
        const data = markup?.inline_keyboard
          .flat()
          .map((button) => button.callback_data ?? "")
          .find((value) => value.startsWith("fm:"));
        return data ? [{ text: String(call.payload["text"]), data }] : [];
      });
    }

    it("rejects before the tap, then delivers one mail and allows its sender with a tap", async () => {
      const aliasId = await seedBareAlias();
      expect((await h.preflight(envelopeFor(ALLOWED_SENDER))).json()).toMatchObject({
        accept: false,
      });

      const opened = await tap(firstMailOpenCallback, aliasId);
      expect(opened.editMessageText.mock.calls[0]?.[0]).toBe(
        en.firstMail.waiting(ALIAS_ADDRESS, 15, en.senderIntent.thisChat),
      );
      expect((await h.preflight(envelopeFor(ALLOWED_SENDER))).json()).toEqual({ accept: true });

      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      expect(log.final_status).toBe("delivered");
      const [offer] = offers();
      expect(offer).toEqual({
        text: en.firstMail.offer(ALIAS_ADDRESS, ALLOWED_DOMAIN),
        data: `fm:${log.id}`,
      });
      expect(await rules()).toEqual([]);

      const allowed = await tap(firstMailAllowCallback, log.id);
      expect(allowed.editMessageText.mock.calls[0]?.[0]).toBe(
        en.senderIntent.appSaved(ALIAS_ADDRESS, ALLOWED_DOMAIN, en.senderIntent.thisChat),
      );
      expect(await rules()).toEqual([{ match_type: "domain", match_value: ALLOWED_DOMAIN }]);

      expect(await send(ALLOWED_SENDER)).toBe(202);
      expect(await send(OTHER_SENDER)).toBe(403);
      // Only the first mail brings an offer, and it works once.
      expect(offers()).toHaveLength(1);
      const again = await tap(firstMailAllowCallback, log.id);
      expect(again.answerCallbackQuery).toHaveBeenCalledWith({
        text: en.activationNotice.expired,
        show_alert: true,
      });
    });

    it("a demo leaves the original window and quota intact for the first real mail", async () => {
      await seedBareAlias();
      await h.query("delete from email_addresses");
      const created = await createAliasForChat(
        getDb(),
        {
          createdBy: OWNER,
          chatId: OWNER,
          threadId: null,
          requestedName: ALIAS_ADDRESS.split("@")[0],
        },
        { appMode: "hosted", hostedMailDomain: HOSTED_DOMAIN, mailDomain: HOSTED_DOMAIN },
      );
      expect(created).toMatchObject({ kind: "created", alias: { fullAddress: ALIAS_ADDRESS } });

      const ctx = createMockCtx({ fromId: Number(OWNER), chatType: "private" });
      await replyForAliasCreation(ctx, created, undefined, "en");
      const [, creation] = ctx.reply.mock.calls[0] as KeyboardReply;
      const demo = creation.reply_markup.inline_keyboard[0].find(
        (button) => button.text === en.aliasDemo.show,
      );
      if (!demo || !("callback_data" in demo)) throw new Error("Missing demo callback");
      const match = CB_ALIAS_DEMO.pattern.exec(demo.callback_data);
      expect(match).not.toBeNull();
      Object.assign(ctx, {
        match,
        callbackQuery: { message: { date: 1, message_id: nextMessageId++, chat: ctx.chat } },
      });
      const activation = () =>
        h.query("select accept_first_until::text, first_delivered_at from alias_activation");
      const before = await activation();
      expect(before).toHaveLength(1);
      expect(before[0].accept_first_until).toBeTypeOf("string");
      expect(before[0].first_delivered_at).toBeNull();
      await aliasDemoCallback(ctx as unknown as CallbackQueryContext<Context>);
      expect(ctx.reply).toHaveBeenCalledTimes(2);
      const [text, options] = ctx.reply.mock.calls[1] as KeyboardReply;
      expect(text).toContain(en.aliasDemo.subject);
      expect(text).toContain(ALIAS_ADDRESS);
      expect(options.reply_markup.inline_keyboard).toEqual([
        [{ text: en.aliasDemo.copy, copy_text: { text: ALIAS_ADDRESS } }],
      ]);
      expect(await activation()).toEqual(before);
      expect(await h.deliveryLogs()).toEqual([]);
      expect(await h.query("select 1 from delivery_attempts")).toEqual([]);
      expect(await h.usage()).toEqual({ delivered: 0, rejected: 0, egressBytes: 0 });
      expect(await rules()).toEqual([]);

      expect((await h.preflight(envelopeFor(ALLOWED_SENDER))).json()).toEqual({ accept: true });
      expect(await send(ALLOWED_SENDER)).toBe(202);
      expect(await h.usage()).toMatchObject({ delivered: 1 });
      expect(offers().map((offer) => offer.text)).toEqual([
        en.firstMail.offer(ALIAS_ADDRESS, ALLOWED_DOMAIN),
      ]);
      expect(await send(OTHER_SENDER)).toBe(403);
    });

    it("another admin extending the wait keeps the creator's demo and copy buttons", async () => {
      const { id, chatId } = await h.seedAlias({ allow: [] });
      const ctx = createMockCtx({ fromId: 7099, chatId: Number(chatId) });
      ctx.api.getChatMember = (() => Promise.resolve({ status: "administrator" })) as never;
      Object.assign(ctx, {
        match: ["", id],
        callbackQuery: { message: { message_id: nextMessageId++, chat: ctx.chat, date: 1 } },
      });
      await firstMailOpenCallback(ctx as unknown as CallbackQueryContext<Context>);
      const [, edit] = ctx.editMessageText.mock.calls[0] as KeyboardReply;
      expect(edit.reply_markup.inline_keyboard[0]).toEqual([
        { text: en.aliasDemo.copy, copy_text: { text: ALIAS_ADDRESS } },
        { text: en.aliasDemo.show, callback_data: CB_ALIAS_DEMO.build(id, 0) },
      ]);
    });

    it("rejects a mail that waited for a lock until the window was over", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      const raw = await mailFrom(ALLOWED_SENDER);
      const owner = await h.pg.client();
      try {
        await owner.query("begin");
        await owner.query("select pg_advisory_xact_lock($1)", [OWNER.toString()]);
        const sending = h.raw(raw, envelopeFor(ALLOWED_SENDER));
        await waitForLockWaiter();
        // Over now, though not yet when the waiting transaction began.
        await h.query("update alias_activation set accept_first_until = clock_timestamp()");
        await owner.query("commit");
        expect((await sending).statusCode).toBe(403);
      } finally {
        await owner.end();
      }
      expect(await h.deliveryLogs()).toEqual([]);
    });

    it("closes after one mail", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER)).toBe(202);
      expect(await send(OTHER_SENDER)).toBe(403);
      expect((await h.preflight(envelopeFor(ALLOWED_SENDER))).json()).toMatchObject({
        accept: false,
      });
      expect(await h.deliveryLogs()).toHaveLength(1);
    });

    it("lets exactly one of several simultaneous mails in", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      const mails = await Promise.all(
        [ALLOWED_SENDER, OTHER_SENDER, ALLOWED_SENDER, OTHER_SENDER].map(async (from) => ({
          from,
          raw: await mailFrom(from),
        })),
      );
      const codes = await Promise.all(
        mails.map(async ({ from, raw }) => (await h.raw(raw, envelopeFor(from))).statusCode),
      );
      await h.waitForSettledDeliveries();
      await h.waitForNotices();
      expect(codes.sort()).toEqual([202, 403, 403, 403]);
      expect(await h.deliveryLogs()).toHaveLength(1);
      expect(await h.usage()).toMatchObject({ delivered: 1 });
    });

    it("keeps waiting after a mail that does not authenticate", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER, { signed: false })).toBe(403);
      expect(await h.deliveryLogs()).toEqual([]);
      expect(await send(ALLOWED_SENDER)).toBe(202);
    });

    it("rejects once the window is over", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      await h.query("update alias_activation set accept_first_until = now() - interval '1 second'");
      expect((await h.preflight(envelopeFor(ALLOWED_SENDER))).json()).toMatchObject({
        accept: false,
      });
      expect(await send(ALLOWED_SENDER)).toBe(403);
      expect(await h.deliveryLogs()).toEqual([]);
    });

    it("a mail that an allow rule covers leaves the window open", async () => {
      const aliasId = await seedBareAlias();
      await h.query(
        "insert into allow_rules (email_address_id, match_type, match_value) values ($1, 'domain', $2)",
        [aliasId, ALLOWED_DOMAIN],
      );
      await tap(firstMailOpenCallback, aliasId);
      expect(await send(ALLOWED_SENDER)).toBe(202);
      expect(offers()).toEqual([]);
      expect(await send(OTHER_SENDER)).toBe(202);
      expect(offers().map((offer) => offer.text)).toEqual([
        en.firstMail.offer(ALIAS_ADDRESS, OTHER_DOMAIN),
      ]);
    });

    it("naming a sender ends the wait, so no other sender gets in", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      const outcome = await addAllowRuleForOwner(
        getDb(),
        { id: aliasId, createdBy: OWNER },
        { matchType: "domain", normalized: ALLOWED_DOMAIN },
      );
      expect(outcome).toEqual({ kind: "added" });
      expect(await send(OTHER_SENDER)).toBe(403);
      expect(await send(ALLOWED_SENDER)).toBe(202);
      expect(offers()).toEqual([]);
    });

    it("a second window leaves the first offer usable, and its tap leaves the window open", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [first] = await h.deliveryLogs();
      await tap(firstMailOpenCallback, aliasId);
      await tap(firstMailAllowCallback, first.id);
      expect(await rules()).toEqual([{ match_type: "domain", match_value: ALLOWED_DOMAIN }]);
      expect(await send(OTHER_SENDER)).toBe(202);
      expect(offers()).toHaveLength(2);
    });

    it("an alias in privacy mode shows only the domain of an exact address", async () => {
      publishSenderDomain("gmail.com");
      const aliasId = await seedBareAlias();
      await h.query("update email_addresses set privacy_mode_enabled = true");
      await tap(firstMailOpenCallback, aliasId);
      expect(await send("someone@gmail.com")).toBe(202);
      expect(JSON.stringify(h.telegram.callsToChat(OWNER))).not.toContain("someone@");
      expect(offers()[0].text).toBe(en.firstMail.offer(ALIAS_ADDRESS, "…@gmail.com"));
      const [log] = await h.deliveryLogs();
      const allowed = await tap(firstMailAllowCallback, log.id);
      expect(JSON.stringify(allowed.editMessageText.mock.calls)).not.toContain("someone@");
      expect(await rules()).toEqual([
        { match_type: "exact_email", match_value: "someone@gmail.com" },
      ]);
    });

    it("an alias that moves during the access check neither waits nor gets the rule", async () => {
      const aliasId = await seedBareAlias();
      const stranger = 7_099n;
      await h.query("insert into chats (id, title, type) values ($1, 'Other', 'supergroup')", [
        "-1001700000055",
      ]);
      // The stranger administers the chat the alias leaves while it is checked.
      const tapWhileMoving = async (
        callback: (ctx: CallbackQueryContext<Context>) => Promise<void>,
        id: string,
      ) => {
        await h.query("update email_addresses set chat_id = -1001700000055");
        const ctx = createMockCtx({ fromId: Number(stranger), chatId: -1001700000055 });
        Object.assign(ctx, {
          match: ["", id],
          callbackQuery: { message: { message_id: nextMessageId++, chat: ctx.chat } },
        });
        ctx.api.getChatMember = (async () => {
          await h.query(
            "update email_addresses set chat_id = $1, routing_version = routing_version + 1",
            [OWNER.toString()],
          );
          return { status: "administrator" };
        }) as never;
        await callback(ctx as unknown as CallbackQueryContext<Context>);
        return ctx;
      };

      const opened = await tapWhileMoving(firstMailOpenCallback, aliasId);
      expect(opened.answerCallbackQuery).toHaveBeenCalledWith({
        text: en.firstMail.notActive,
        show_alert: true,
      });
      expect(await send(ALLOWED_SENDER)).toBe(403);

      await tap(firstMailOpenCallback, aliasId);
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      await tapWhileMoving(firstMailAllowCallback, log.id);
      expect(await rules()).toEqual([]);
    });

    it("an offer left in the chat an alias moved away from is over", async () => {
      publishSenderDomain("gmail.com");
      const aliasId = await seedBareAlias();
      await h.query("update email_addresses set privacy_mode_enabled = true");
      await tap(firstMailOpenCallback, aliasId);
      expect(await send("someone@gmail.com")).toBe(202);
      const [log] = await h.deliveryLogs();
      await h.query("update email_addresses set privacy_mode_enabled = false");

      const ctx = createMockCtx({ fromId: Number(OWNER), chatId: -1001700000055 });
      Object.assign(ctx, {
        match: ["", log.id],
        callbackQuery: { message: { message_id: nextMessageId++, chat: ctx.chat } },
      });
      await firstMailAllowCallback(ctx as unknown as CallbackQueryContext<Context>);

      expect(ctx.editMessageText).not.toHaveBeenCalled();
      expect(await rules()).toEqual([]);
    });

    it("makes no offer in a chat the alias left while the mail was on its way", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      const input = {
        log: pino({ level: "silent" }),
        deliveryLogId: log.id,
        route: { chatId: OWNER, threadId: null },
        privacyMode: true,
      };
      h.telegram.reset();
      await h.query("update delivery_logs set first_mail_sender = 'someone@gmail.com'");
      // Privacy mode went off after the mail: its offer still hides the address.
      await offerFirstMailSender(getDb(), h.telegram.api, input);
      expect(offers().map((offer) => offer.text)).toEqual([
        en.firstMail.offer(ALIAS_ADDRESS, "…@gmail.com"),
      ]);

      h.telegram.reset();
      await h.query(
        "insert into chats (id, title, type) values (-1001700000055, 'New', 'supergroup')",
      );
      await h.query("update email_addresses set chat_id = -1001700000055");
      await offerFirstMailSender(getDb(), h.telegram.api, input);
      expect(h.telegram.calls).toEqual([]);
    });

    it("waits for a move under way before it opens the window", async () => {
      const aliasId = await seedBareAlias();
      const mover = await h.pg.client();
      try {
        await mover.query("begin");
        await mover.query("update email_addresses set routing_version = routing_version + 1");
        const opening = tap(firstMailOpenCallback, aliasId);
        await waitForLockWaiter();
        await mover.query("commit");
        const ctx = await opening;
        expect(ctx.answerCallbackQuery).toHaveBeenCalledWith({
          text: en.firstMail.notActive,
          show_alert: true,
        });
        expect(await h.query("select 1 from alias_activation")).toEqual([]);
      } finally {
        await mover.end();
      }
    });

    it("two taps at once add one rule, and a spent offer does not bring it back", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      await Promise.all([1, 2, 3].map(() => tap(firstMailAllowCallback, log.id)));
      expect(await rules()).toHaveLength(1);
      await h.query("delete from allow_rules");
      await tap(firstMailAllowCallback, log.id);
      expect(await rules()).toEqual([]);
    });

    it("the offer is over even when Telegram refuses the answer to the tap", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      const ctx = createMockCtx({ fromId: Number(OWNER), chatType: "private" });
      Object.assign(ctx, {
        match: ["", log.id],
        callbackQuery: { message: { message_id: nextMessageId++, chat: ctx.chat } },
      });
      ctx.answerCallbackQuery.mockRejectedValue(new Error("query is too old"));
      await firstMailAllowCallback(ctx as unknown as CallbackQueryContext<Context>).catch(() => {});
      expect(await rules()).toHaveLength(1);
      await h.query("delete from allow_rules");
      await tap(firstMailAllowCallback, log.id);
      expect(await rules()).toEqual([]);
    });

    it("over the hourly cap asks the sending server to try again, and keeps waiting", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      await h.seedRecentDeliveries(aliasId, getPlanDefinition("free").limits.aliasEmailsPerHour);
      expect(await send(ALLOWED_SENDER)).toBe(503);
      expect(await h.rawFiles()).toEqual([]);
      await h.query("delete from delivery_logs");
      expect(await send(ALLOWED_SENDER)).toBe(202);
    });

    it("a mail whose sender is allowed while it is checked gets in by that rule", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      const owner = await h.pg.client();
      try {
        await owner.query("begin");
        await owner.query("select pg_advisory_xact_lock($1)", [OWNER.toString()]);
        const sending = send(ALLOWED_SENDER);
        await waitForLockWaiter();
        await owner.query(
          "insert into allow_rules (email_address_id, match_type, match_value) values ($1, 'domain', $2)",
          [aliasId, ALLOWED_DOMAIN],
        );
        await owner.query("update alias_activation set accept_first_until = null");
        await owner.query("commit");
        expect(await sending).toBe(202);
      } finally {
        await owner.end();
      }
      expect(offers()).toEqual([]);
    });

    it("a pause ends the wait", async () => {
      const aliasId = await seedBareAlias();
      await tap(firstMailOpenCallback, aliasId);
      await pauseAlias(getDb(), aliasId);
      await resumeAlias(getDb(), aliasId);
      expect(await send(ALLOWED_SENDER)).toBe(403);
    });

    it("does nothing on a message whose prompt was just answered", async () => {
      const aliasId = await seedBareAlias();
      markPromptEnded(Number(OWNER), 41);
      const ctx = await tap(firstMailOpenCallback, aliasId, OWNER, 41);
      expect(ctx.editMessageText).not.toHaveBeenCalled();
      expect(await h.query("select 1 from alias_activation")).toEqual([]);
    });

    it("ends the sender prompt open on the tapped message", async () => {
      const aliasId = await seedBareAlias();
      setPending(Number(OWNER), {
        action: "allowrule",
        aliasId,
        aliasLocalPart: "inbox",
        promptChatId: Number(OWNER),
        promptMessageId: 42,
      });
      await tap(firstMailOpenCallback, aliasId, OWNER, 42);
      expect(getPending(Number(OWNER))).toBeUndefined();
    });

    it("offers the exact address at a public mailbox provider", async () => {
      publishSenderDomain("gmail.com");
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send("someone@gmail.com")).toBe(202);
      const [log] = await h.deliveryLogs();
      await tap(firstMailAllowCallback, log.id);
      expect(await rules()).toEqual([
        { match_type: "exact_email", match_value: "someone@gmail.com" },
      ]);
    });

    it("a paused alias cannot wait, and a stranger can neither open nor allow", async () => {
      const aliasId = await seedBareAlias();
      const stranger = 7_099n;
      const refused = await tap(firstMailOpenCallback, aliasId, stranger);
      expect(refused.answerCallbackQuery).toHaveBeenCalledWith("⛔ Access denied");
      expect(await h.query("select 1 from alias_activation")).toEqual([]);

      await tap(firstMailOpenCallback, aliasId);
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      await tap(firstMailAllowCallback, log.id, stranger);
      expect(await rules()).toEqual([]);

      await h.query("update email_addresses set status = 'paused'");
      const paused = await tap(firstMailOpenCallback, aliasId);
      expect(paused.answerCallbackQuery).toHaveBeenCalledWith({
        text: en.firstMail.notActive,
        show_alert: true,
      });
    });

    it("cleanup forgets the sender of an offer nobody used in 7 days", async () => {
      await tap(firstMailOpenCallback, await seedBareAlias());
      expect(await send(ALLOWED_SENDER)).toBe(202);
      const [log] = await h.deliveryLogs();
      const cleanup = () =>
        runCleanup(getDb(), {
          attachmentDir: h.attachmentDir,
          rawEmailDir: h.rawEmailDir,
          attachmentTtlHours: h.config.attachmentTtlHours,
          rawEmailTtlHours: h.config.rawEmailTtlHours,
          deliveryLogRetentionDays: h.config.deliveryLogRetentionDays,
        });
      const sender = async () =>
        (await h.query<{ s: string | null }>("select first_mail_sender as s from delivery_logs"))[0]
          .s;
      await cleanup();
      expect(await sender()).toBe(ALLOWED_DOMAIN);
      await h.query("update delivery_logs set received_at = now() - interval '8 days'");
      await cleanup();
      expect(await sender()).toBeNull();
      await tap(firstMailAllowCallback, log.id);
      expect(await rules()).toEqual([]);
    });
  },
);
