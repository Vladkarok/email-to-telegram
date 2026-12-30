/**
 * Scenario 1: a signed mail with an image and a PDF goes through preflight,
 * raw upload and delivery; the PDF's download link serves the stored bytes,
 * repeats for 10 minutes from the first download and charges egress each time.
 *
 * Scenario 1b: the same mail arrives while the in-flight cap is full, so the
 * route only queues it; the retry worker stores and delivers both
 * attachments (once, however often it retries), and cleanup later gives the
 * reserved storage back.
 *
 * Scenario 1c: a deferred mail whose alias is paused before the retry: the
 * retry worker closes the log and gives the reserved attachment storage back.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { hasTestDatabase } from "../helpers/pgTestDb.js";
import { getDb, markBotHealthy, pipelineTracker, runCleanup } from "./entrypoints.js";
import {
  ALIAS_ADDRESS,
  ALIAS_CHAT,
  ALLOWED_DOMAIN,
  ALLOWED_SENDER,
  PUBLIC_BASE_URL,
  OWNER,
  SCENARIO_TEST_TIMEOUT_MS,
  envelopeFor,
  useScenarioHarness,
} from "./harness.js";
import { PDF_BYTES, PNG_BYTES, buildMail } from "./mail.js";

describe.skipIf(!hasTestDatabase)(
  "scenario: mail with attachments",
  { timeout: SCENARIO_TEST_TIMEOUT_MS },
  () => {
    const h = useScenarioHarness();

    it("delivers the text, the photo and a download link that repeats for 10 minutes", async () => {
      const alias = await h.seedAlias();
      const mail = await buildMail({
        from: `Alerts <${ALLOWED_SENDER}>`,
        to: ALIAS_ADDRESS,
        subject: "Monthly report",
        text: "The report and the chart are attached.",
        attachments: [
          { filename: "chart.png", contentType: "image/png", content: PNG_BYTES },
          { filename: "report.pdf", contentType: "application/pdf", content: PDF_BYTES },
        ],
        signAs: ALLOWED_DOMAIN,
      });
      const envelope = envelopeFor(ALLOWED_SENDER);

      const preflight = await h.preflight(envelope);
      expect(preflight.statusCode).toBe(200);
      expect(preflight.json()).toEqual({ accept: true });

      const raw = await h.raw(mail, envelope);
      expect(raw.statusCode).toBe(202);
      expect(raw.json()).toEqual({ status: "accepted" });
      await h.waitForSettledDeliveries();

      // The log, its one attempt and the charge.
      const logs = await h.deliveryLogs();
      expect(logs).toHaveLength(1);
      const [log] = logs;
      expect(log).toMatchObject({ final_status: "delivered", has_attachments: true });
      expect(await h.attempts(log.id)).toEqual([
        {
          attempt_no: 1,
          status: "succeeded",
          target_chat_id: ALIAS_CHAT.toString(),
          error_class: null,
        },
      ]);
      expect((await h.usage()).delivered).toBe(1);

      // Telegram: the text with the PDF link, then the image as a photo replying to it.
      const texts = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(texts).toHaveLength(1);
      const text = String(texts[0].payload["text"]);
      expect(text).toContain("Monthly report");
      expect(text).toContain("report.pdf");
      expect(text).not.toContain("chart.png");
      const links = text.match(/https:\/\/\S+\/dl\/[^\s"<>]+/g) ?? [];
      expect(links).toHaveLength(1);
      const link = links[0] ?? "";
      expect(link.startsWith(`${PUBLIC_BASE_URL}/dl/`)).toBe(true);

      const photos = h.telegram.callsTo("sendPhoto", ALIAS_CHAT);
      expect(photos).toHaveLength(1);
      expect(photos[0].files).toEqual([
        { field: "photo", filename: "chart.png", bytes: PNG_BYTES },
      ]);
      expect(photos[0].payload["reply_parameters"]).toEqual({
        message_id: texts[0].messageId,
        allow_sending_without_reply: true,
      });
      expect(h.telegram.callsToChat(ALIAS_CHAT)).toHaveLength(2);

      // Both attachments are stored as rows and as files with the original bytes.
      const attachments = await h.attachments(log.id);
      expect(
        attachments.map(({ original_filename, content_type, size_bytes }) => ({
          original_filename,
          content_type,
          size_bytes,
        })),
      ).toEqual([
        { original_filename: "chart.png", content_type: "image/png", size_bytes: PNG_BYTES.length },
        {
          original_filename: "report.pdf",
          content_type: "application/pdf",
          size_bytes: PDF_BYTES.length,
        },
      ]);
      const [png, pdf] = attachments;
      expect(png.storage_path.startsWith(join(h.attachmentDir, log.id))).toBe(true);
      expect(await readFile(png.storage_path)).toEqual(PNG_BYTES);
      expect(await readFile(pdf.storage_path)).toEqual(PDF_BYTES);
      const [linkRow] = await h.query<{ n: number }>(
        "select count(*)::int as n from attachment_links where attachment_id = $1",
        [pdf.id],
      );
      expect(linkRow.n).toBe(1);

      // The raw mail stays on disk for the log (retry, privacy view), its pending marker gone.
      expect(log.raw_email_path).not.toBeNull();
      expect(await readFile(log.raw_email_path ?? "")).toEqual(mail);
      expect(await h.rawFiles()).toHaveLength(1);

      const { pathname } = new URL(link);
      const downloadedAt = async (): Promise<string | null> => {
        const [row] = await h.query<{ at: string | null }>(
          "select downloaded_at::text as at from attachment_links where attachment_id = $1",
          [pdf.id],
        );
        return row.at;
      };
      const egressBefore = (await h.usage()).egressBytes;

      // A HEAD (link preview, download manager) neither claims nor charges.
      expect((await h.app.inject({ method: "HEAD", url: pathname })).statusCode).toBe(404);
      expect(await downloadedAt()).toBeNull();
      expect((await h.usage()).egressBytes).toBe(egressBefore);

      // The link serves the exact bytes and charges them as egress.
      const download = await h.download(link);
      expect(download.statusCode).toBe(200);
      expect(download.rawPayload).toEqual(PDF_BYTES);
      expect(download.headers["content-disposition"]).toContain('filename="report.pdf"');
      expect((await h.usage()).egressBytes).toBe(egressBefore + PDF_BYTES.length);

      // A repeat 9 minutes later serves and charges again, and does not move
      // the first use; one minute later the link is gone.
      await h.query(
        "update attachment_links set downloaded_at = downloaded_at - interval '9 minutes'",
      );
      const firstUse = await downloadedAt();
      const repeat = await h.download(link);
      expect(repeat.statusCode).toBe(200);
      expect(repeat.rawPayload).toEqual(PDF_BYTES);
      expect((await h.usage()).egressBytes).toBe(egressBefore + 2 * PDF_BYTES.length);
      expect(await downloadedAt()).toBe(firstUse);

      await h.query(
        "update attachment_links set downloaded_at = downloaded_at - interval '1 minute'",
      );
      const reuse = await h.download(link);
      expect(reuse.statusCode).toBe(410);
      expect(reuse.json()).toEqual({ error: "link expired or already used" });
      expect((await h.usage()).egressBytes).toBe(egressBefore + 2 * PDF_BYTES.length);

      // Nothing was sent anywhere but the alias's chat.
      expect(h.telegram.calls.every((call) => call.chatId === ALIAS_CHAT.toString())).toBe(true);
      expect(await h.aliasChatId(alias.id)).toBe(ALIAS_CHAT.toString());
    });

    it("stores and delivers a deferred mail's attachments on retry, once, and cleanup frees them", async () => {
      await h.seedAlias();
      const mail = await buildMail({
        from: `Alerts <${ALLOWED_SENDER}>`,
        to: ALIAS_ADDRESS,
        subject: "Deferred report",
        text: "The report and the chart are attached.",
        attachments: [
          { filename: "chart.png", contentType: "image/png", content: PNG_BYTES },
          { filename: "report.pdf", contentType: "application/pdf", content: PDF_BYTES },
        ],
        signAs: ALLOWED_DOMAIN,
      });
      const attachmentBytes = PNG_BYTES.length + PDF_BYTES.length;
      const storage = async (): Promise<{ attachment: string; raw: string }> => {
        const [row] = await h.query<{ attachment: string; raw: string }>(
          `select attachment_bytes::text as attachment, raw_email_bytes::text as raw
           from user_storage_usage where user_id = $1`,
          [OWNER.toString()],
        );
        return row;
      };

      // Fill the in-flight cap: the route answers 202 and leaves the log queued.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blockers = Array.from({ length: h.config.maxInflightDeliveries }, () =>
        pipelineTracker.run(() => gate),
      );
      try {
        const raw = await h.raw(mail, envelopeFor(ALLOWED_SENDER));
        expect(raw.statusCode).toBe(202);
      } finally {
        release();
        await Promise.all(blockers);
      }

      // Queued only: storage reserved, nothing stored or sent.
      const [queued] = await h.deliveryLogs();
      expect(queued).toMatchObject({ final_status: "received", has_attachments: true });
      expect(await h.attachments(queued.id)).toEqual([]);
      expect(await h.attachmentFiles()).toEqual([]);
      expect(h.telegram.calls).toEqual([]);
      expect((await storage()).attachment).toBe(String(attachmentBytes));

      // The retry worker prepares the attachments and delivers the whole mail.
      markBotHealthy();
      await h.backdateDeliveries(5);
      await h.runRetryWorker();

      const [delivered] = await h.deliveryLogs();
      expect(delivered).toMatchObject({ id: queued.id, final_status: "delivered" });
      const stored = await h.attachments(queued.id);
      expect(stored.map((row) => row.original_filename)).toEqual(["chart.png", "report.pdf"]);
      const [png, pdf] = stored;
      expect(await readFile(png.storage_path)).toEqual(PNG_BYTES);
      expect(await readFile(pdf.storage_path)).toEqual(PDF_BYTES);
      expect(await h.attachmentFiles()).toHaveLength(2);
      expect((await storage()).attachment).toBe(String(attachmentBytes));

      const texts = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(texts).toHaveLength(1);
      const text = String(texts[0].payload["text"]);
      expect(text).toContain("report.pdf");
      expect(text).toMatch(new RegExp(`${PUBLIC_BASE_URL}/dl/\\S+`));
      const photos = h.telegram.callsTo("sendPhoto", ALIAS_CHAT);
      expect(photos).toHaveLength(1);
      expect(photos[0].files).toEqual([
        { field: "photo", filename: "chart.png", bytes: PNG_BYTES },
      ]);

      // A second retry of the same log (here: handed back as after a chat
      // migration) reuses the stored rows: no second copy, no second charge.
      await h.query("update delivery_logs set final_status = 'failed' where id = $1", [queued.id]);
      await h.runRetryWorker();

      expect((await h.deliveryLogs())[0]).toMatchObject({ final_status: "delivered" });
      expect(await h.attachments(queued.id)).toEqual(stored);
      expect(await h.attachmentFiles()).toHaveLength(2);
      expect((await storage()).attachment).toBe(String(attachmentBytes));
      expect(h.telegram.callsTo("sendPhoto", ALIAS_CHAT)).toHaveLength(2);
      const [linkRow] = await h.query<{ n: number }>(
        "select count(*)::int as n from attachment_links where attachment_id = $1",
        [pdf.id],
      );
      expect(linkRow.n).toBe(2);

      // Past retention, cleanup removes the files and rows and frees the storage.
      await h.query(
        "update attachments set created_at = created_at - interval '3650 days' where delivery_log_id = $1",
        [queued.id],
      );
      await h.backdateDeliveries(3650 * 24 * 60);
      await runCleanup(getDb(), {
        attachmentDir: h.attachmentDir,
        rawEmailDir: h.rawEmailDir,
        attachmentTtlHours: h.config.attachmentTtlHours,
        rawEmailTtlHours: h.config.rawEmailTtlHours,
        deliveryLogRetentionDays: h.config.deliveryLogRetentionDays,
      });

      expect(await h.attachments(queued.id)).toEqual([]);
      expect(await h.attachmentFiles()).toEqual([]);
      expect(await h.rawFiles()).toEqual([]);
      expect(await storage()).toEqual({ attachment: "0", raw: "0" });
    });
    it("gives a deferred mail's reserved attachment storage back when its alias is paused before the retry", async () => {
      const alias = await h.seedAlias();
      const mail = await buildMail({
        from: `Alerts <${ALLOWED_SENDER}>`,
        to: ALIAS_ADDRESS,
        subject: "Deferred report",
        text: "The report and the chart are attached.",
        attachments: [
          { filename: "chart.png", contentType: "image/png", content: PNG_BYTES },
          { filename: "report.pdf", contentType: "application/pdf", content: PDF_BYTES },
        ],
        signAs: ALLOWED_DOMAIN,
      });
      const attachmentBytes = async (): Promise<string> => {
        const [row] = await h.query<{ attachment: string }>(
          "select attachment_bytes::text as attachment from user_storage_usage where user_id = $1",
          [OWNER.toString()],
        );
        return row.attachment;
      };

      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const blockers = Array.from({ length: h.config.maxInflightDeliveries }, () =>
        pipelineTracker.run(() => gate),
      );
      try {
        const raw = await h.raw(mail, envelopeFor(ALLOWED_SENDER));
        expect(raw.statusCode).toBe(202);
      } finally {
        release();
        await Promise.all(blockers);
      }

      const [queued] = await h.deliveryLogs();
      expect(queued).toMatchObject({ final_status: "received", has_attachments: true });
      expect(await attachmentBytes()).toBe(String(PNG_BYTES.length + PDF_BYTES.length));

      await h.query("update email_addresses set status = 'paused' where id = $1", [alias.id]);
      markBotHealthy();
      await h.backdateDeliveries(5);
      await h.runRetryWorker();

      expect((await h.deliveryLogs())[0]).toMatchObject({
        id: queued.id,
        final_status: "permanently_failed",
      });
      expect(await h.attachments(queued.id)).toEqual([]);
      expect(await h.attachmentFiles()).toEqual([]);
      expect(h.telegram.calls).toEqual([]);
      expect(await attachmentBytes()).toBe("0");

      // A second pass (the log is closed) gives nothing back twice.
      await h.runRetryWorker();
      expect(await attachmentBytes()).toBe("0");
    });
  },
);
