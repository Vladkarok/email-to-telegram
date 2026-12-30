/**
 * Scenarios 4 and 5: Telegram failures on the first send and what the retry
 * worker makes of them.
 *
 * - Flood wait (429): the sender's three immediate tries fail, the log is
 *   left `failed`, and one retry-worker run delivers it as attempt 2. The
 *   mail is charged once, at acceptance.
 * - Flood wait on the photos: the text stays delivered, and the retry worker
 *   retries refused photos with increasing delays before falling back to links.
 * - Bot kicked (403): permanent at once, no retry, and the charge refunded.
 * - Dead route (deleted topic, or a kick the probe confirms): the alias is
 *   paused, its owner gets one DM, and further mail is rejected. Any other
 *   403, or an alias on the owner's own DM, stays active.
 * - Chat migrated (400 migrate_to_chat_id): the alias is re-pointed to the
 *   new chat and the retry delivers there.
 */
import { describe, expect, it } from "vitest";
import { hasTestDatabase } from "../helpers/pgTestDb.js";
import { markBotHealthy, setApi } from "./entrypoints.js";
import {
  ALIAS_ADDRESS,
  ALIAS_CHAT,
  ALLOWED_DOMAIN,
  ALLOWED_SENDER,
  OWNER,
  SCENARIO_TEST_TIMEOUT_MS,
  envelopeFor,
  useScenarioHarness,
} from "./harness.js";
import { TELEGRAM_ERRORS } from "./fakeTelegram.js";
import { buildMail, PNG_BYTES, type Attachment } from "./mail.js";

/** A basic group about to become a supergroup. */
const LEGACY_GROUP = -5_001n;
const SUPERGROUP = -1_005_000_000_001n;

describe.skipIf(!hasTestDatabase)(
  "scenario: Telegram failure and retry",
  { timeout: SCENARIO_TEST_TIMEOUT_MS },
  () => {
    const h = useScenarioHarness();
    const envelope = envelopeFor(ALLOWED_SENDER);

    async function acceptMail(subject: string, attachments?: Attachment[]): Promise<string> {
      const mail = await buildMail({
        from: ALLOWED_SENDER,
        to: ALIAS_ADDRESS,
        subject,
        text: `${subject}: body.`,
        attachments,
        signAs: ALLOWED_DOMAIN,
      });
      const preflight = await h.preflight(envelope);
      expect(preflight.json()).toEqual({ accept: true });
      const raw = await h.raw(mail, envelope);
      expect(raw.statusCode).toBe(202);
      await h.waitForSettledDeliveries();
      const logs = await h.deliveryLogs();
      expect(logs).toHaveLength(1);
      return logs[0].id;
    }

    /** A retry-worker run as the timer would start it once the log is due. */
    async function retryWhenDue(): Promise<void> {
      await h.backdateDeliveries(3);
      markBotHealthy();
      await h.runRetryWorker();
    }

    it("leaves a flood-waited mail failed, then delivers it on retry as attempt 2", async () => {
      await h.seedAlias();
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.floodWait, {
        times: 3,
        chatId: ALIAS_CHAT,
      });

      const logId = await acceptMail("Flood wait");
      expect((await h.deliveryLogs())[0].final_status).toBe("failed");
      expect(await h.attempts(logId)).toEqual([
        {
          attempt_no: 1,
          status: "failed",
          target_chat_id: ALIAS_CHAT.toString(),
          error_class: "flood_wait",
        },
      ]);
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(3);
      expect((await h.usage()).delivered).toBe(1);

      // The worker leaves a log alone until it is two minutes old, so a run
      // right away cannot race the live sender.
      markBotHealthy();
      await h.runRetryWorker();
      expect((await h.deliveryLogs())[0].final_status).toBe("failed");
      expect(await h.attempts(logId)).toHaveLength(1);
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(3);

      await retryWhenDue();

      expect((await h.deliveryLogs())[0].final_status).toBe("delivered");
      expect(await h.attempts(logId)).toEqual([
        {
          attempt_no: 1,
          status: "failed",
          target_chat_id: ALIAS_CHAT.toString(),
          error_class: "flood_wait",
        },
        {
          attempt_no: 2,
          status: "succeeded",
          target_chat_id: ALIAS_CHAT.toString(),
          error_class: null,
        },
      ]);
      const sends = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(sends).toHaveLength(4);
      expect(String(sends[3].payload["text"])).toContain("Flood wait");
      expect(sends.filter((call) => call.messageId !== undefined)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);

      // A later run finds nothing left to do.
      await h.runRetryWorker();
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(4);
      expect(await h.attempts(logId)).toHaveLength(2);
    });

    const longFlood = {
      error_code: 429,
      description: "Too Many Requests: retry after 60",
      parameters: { retry_after: 60 },
    };

    async function photosDue(logId: string): Promise<void> {
      // Simulate a later tick after a restart. Backdating SQL alone does
      // not advance the monotonic flood clock of the original process.
      setApi(h.telegram.newClient());
      // Postgres now() can be a fraction of a millisecond ahead of JS Date.now().
      await h.query(
        "update delivery_logs set photos_due_at = now() - interval '1 second' where id = $1",
        [logId],
      );
      await h.runRetryWorker();
    }

    it.each([1, 2, 3])("retries %i held photos once, replying to the original text", async (n) => {
      await h.seedAlias();
      const method = n === 1 ? "sendPhoto" : "sendMediaGroup";
      h.telegram.failNext(method, longFlood, { chatId: ALIAS_CHAT });
      const photos = Array.from({ length: n }, (_, i) => ({
        filename: `photo-${i}.png`,
        contentType: "image/png",
        content: PNG_BYTES,
      }));
      const logId = await acceptMail("Photo flood", photos);
      await retryWhenDue();
      expect(h.telegram.callsTo(method, ALIAS_CHAT)).toHaveLength(1);
      await photosDue(logId);
      await h.runRetryWorker();
      const sends = h.telegram.callsToChat(ALIAS_CHAT);
      expect(sends.map((call) => call.method)).toEqual(["sendMessage", method, method]);
      expect(sends[2].files).toEqual(sends[1].files);
      expect(sends[2].files.map((f) => f.filename)).toEqual(photos.map((p) => p.filename));
      expect(sends[2].payload["reply_parameters"]).toEqual({
        message_id: sends[0].messageId,
        allow_sending_without_reply: true,
      });
      expect(await h.query("select id from attachment_links")).toHaveLength(0);
      expect(
        await h.query("select id from delivery_logs where pending_photo_ids is not null"),
      ).toHaveLength(0);
      expect(await h.attempts(logId)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);
    });

    it("defers a second short 429 even if the remaining immediate budget could cover it", async () => {
      await h.seedAlias();
      h.telegram.failNext("sendPhoto", TELEGRAM_ERRORS.floodWait, { chatId: ALIAS_CHAT, times: 2 });
      const logId = await acceptMail("Short flood", [
        { filename: "test.png", contentType: "image/png", content: PNG_BYTES },
      ]);
      expect(h.telegram.callsTo("sendPhoto", ALIAS_CHAT)).toHaveLength(2);
      expect(await h.query("select id from attachment_links")).toHaveLength(0);
      markBotHealthy();
      await photosDue(logId);
      expect(h.telegram.callsTo("sendPhoto", ALIAS_CHAT)).toHaveLength(3);
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
    });

    it("persists 5/10/20 minute backoff across restarts and links only after exhaustion", async () => {
      await h.seedAlias();
      h.telegram.failNext("sendPhoto", longFlood, { chatId: ALIAS_CHAT });
      h.telegram.failNext("sendPhoto", TELEGRAM_ERRORS.floodWait, { chatId: ALIAS_CHAT, times: 3 });

      const logId = await acceptMail("Photo flood", [
        { filename: "cat.png", contentType: "image/png", content: PNG_BYTES },
      ]);
      const textId = h.telegram.callsTo("sendMessage", ALIAS_CHAT)[0].messageId;
      expect((await h.deliveryLogs())[0].final_status).toBe("delivered");
      expect(h.telegram.callsToChat(ALIAS_CHAT)).toHaveLength(2);

      // Not before Telegram allows it.
      await retryWhenDue();
      expect(h.telegram.callsToChat(ALIAS_CHAT)).toHaveLength(2);

      for (const [stage, minutes] of [5, 10, 20].entries()) {
        const [row] = await h.query<{ stage: number; seconds: number }>(
          "select photo_retry_stage as stage, extract(epoch from (photos_due_at - now()))::int as seconds from delivery_logs where id = $1",
          [logId],
        );
        expect(row.stage).toBe(stage);
        expect(row.seconds).toBeGreaterThanOrEqual(minutes * 60 - 3);
        expect(row.seconds).toBeLessThanOrEqual(minutes * 60 + 15);
        await photosDue(logId);
        expect(h.telegram.callsTo("sendPhoto", ALIAS_CHAT)).toHaveLength(stage + 2);
        expect(await h.query("select id from attachment_links")).toHaveLength(0);
      }
      await photosDue(logId);
      await h.runRetryWorker();

      const sends = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(sends).toHaveLength(2);
      expect(h.telegram.callsTo("sendPhoto", ALIAS_CHAT)).toHaveLength(4);
      expect(sends[1].payload["reply_parameters"]).toMatchObject({ message_id: textId });
      const url = /https?:\S+\/dl\/\S+/.exec(String(sends[1].payload["text"]))?.[0];
      const download = await h.download(url ?? "");
      expect(download.statusCode).toBe(200);
      expect(download.rawPayload.equals(PNG_BYTES)).toBe(true);
      expect(await h.attempts(logId)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);
    });

    it("closes a mail to a chat that kicked the bot at once and refunds the charge", async () => {
      await h.seedAlias();
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.botKicked, { chatId: ALIAS_CHAT });

      const logId = await acceptMail("Kicked");
      expect((await h.deliveryLogs())[0].final_status).toBe("permanently_failed");
      expect(await h.attempts(logId)).toEqual([
        {
          attempt_no: 1,
          status: "failed",
          target_chat_id: ALIAS_CHAT.toString(),
          error_class: "forbidden",
        },
      ]);
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(0);

      await retryWhenDue();

      expect((await h.deliveryLogs())[0].final_status).toBe("permanently_failed");
      expect(await h.attempts(logId)).toHaveLength(1);
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(0);
    });

    async function aliasStatus(aliasId: string): Promise<string> {
      const [row] = await h.query<{ status: string }>(
        "select status from email_addresses where id = $1",
        [aliasId],
      );
      return row.status;
    }

    it("pauses an alias whose topic was deleted, DMs the owner once and rejects later mail", async () => {
      const alias = await h.seedAlias();
      await h.query("update email_addresses set message_thread_id = 77 where id = $1", [alias.id]);
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.topicDeleted, {
        chatId: ALIAS_CHAT,
        times: 10,
      });

      await acceptMail("Deleted topic");

      expect((await h.deliveryLogs())[0].final_status).toBe("permanently_failed");
      expect((await h.usage()).delivered).toBe(0);
      expect(await aliasStatus(alias.id)).toBe("paused");
      // One send into the topic, and nothing into General.
      const sends = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(sends).toHaveLength(1);
      expect(sends[0].payload["message_thread_id"]).toBe(77);
      const notices = h.telegram.callsTo("sendMessage", OWNER);
      expect(notices).toHaveLength(1);
      expect(String(notices[0].payload["text"])).toContain(ALIAS_ADDRESS);
      expect(JSON.stringify(notices[0].payload["reply_markup"])).toContain(alias.id);

      expect((await h.preflight(envelope)).json()).toMatchObject({ accept: false });
      await retryWhenDue();
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      expect(h.telegram.callsTo("sendMessage", OWNER)).toHaveLength(1);
    });

    it("pauses after a kick that the membership probe confirms", async () => {
      const alias = await h.seedAlias();
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.botKicked, { chatId: ALIAS_CHAT });
      h.telegram.failNext("getChatMember", TELEGRAM_ERRORS.botKicked, { chatId: ALIAS_CHAT });

      await acceptMail("Kicked for good");

      expect(await aliasStatus(alias.id)).toBe("paused");
      expect(h.telegram.callsTo("sendMessage", OWNER)).toHaveLength(1);
      expect((await h.preflight(envelope)).json()).toMatchObject({ accept: false });
    });

    it("keeps the alias active after a 403 that does not mean the chat is gone", async () => {
      const alias = await h.seedAlias();
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.noRights, { chatId: ALIAS_CHAT });

      await acceptMail("No rights");

      expect((await h.deliveryLogs())[0].final_status).toBe("permanently_failed");
      expect(await aliasStatus(alias.id)).toBe("active");
      expect(h.telegram.callsTo("getChatMember")).toHaveLength(0);
      expect(h.telegram.callsTo("sendMessage", OWNER)).toHaveLength(0);
      expect((await h.preflight(envelope)).json()).toEqual({ accept: true });
    });

    it("keeps an alias on the owner's own DM active when that chat is unreachable", async () => {
      const alias = await h.seedAlias();
      await h.query("update email_addresses set chat_id = $2 where id = $1", [
        alias.id,
        OWNER.toString(),
      ]);
      h.telegram.failNext(
        "sendMessage",
        { error_code: 400, description: "Bad Request: chat not found" },
        { chatId: OWNER },
      );

      await acceptMail("Own DM");

      expect((await h.deliveryLogs())[0].final_status).toBe("permanently_failed");
      expect(await aliasStatus(alias.id)).toBe("active");
      expect(h.telegram.callsTo("sendMessage", OWNER)).toHaveLength(1);
    });

    it("re-points the alias when the chat migrated and delivers there on retry", async () => {
      const alias = await h.seedAlias({ chatId: LEGACY_GROUP, chatType: "group" });
      h.telegram.failNext("sendMessage", TELEGRAM_ERRORS.migrated(SUPERGROUP), {
        chatId: LEGACY_GROUP,
      });

      const logId = await acceptMail("Migrated");
      expect((await h.deliveryLogs())[0].final_status).toBe("failed");
      expect(await h.attempts(logId)).toEqual([
        {
          attempt_no: 1,
          status: "failed",
          target_chat_id: LEGACY_GROUP.toString(),
          error_class: "migrated",
        },
      ]);
      expect(h.telegram.callsTo("sendMessage", LEGACY_GROUP)).toHaveLength(1);
      expect(await h.aliasChatId(alias.id)).toBe(SUPERGROUP.toString());
      expect(
        await h.query(
          "select id::text as id, is_active from chats where id in ($1, $2) order by id",
          [LEGACY_GROUP.toString(), SUPERGROUP.toString()],
        ),
      ).toEqual([
        { id: SUPERGROUP.toString(), is_active: true },
        { id: LEGACY_GROUP.toString(), is_active: false },
      ]);

      await retryWhenDue();

      expect((await h.deliveryLogs())[0].final_status).toBe("delivered");
      expect(
        (await h.attempts(logId)).map((a) => [a.attempt_no, a.status, a.target_chat_id]),
      ).toEqual([
        [1, "failed", LEGACY_GROUP.toString()],
        [2, "succeeded", SUPERGROUP.toString()],
      ]);
      const delivered = h.telegram.callsTo("sendMessage", SUPERGROUP);
      expect(delivered).toHaveLength(1);
      expect(String(delivered[0].payload["text"])).toContain("Migrated");
      expect(h.telegram.callsTo("sendMessage", LEGACY_GROUP)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);
    });
  },
);
