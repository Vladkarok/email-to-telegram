/**
 * Scenario: real Cloudflare Worker -> real Fastify server -> real Postgres +
 * disk + fake Telegram.
 *
 * Unlike the other scenario files (which call harness.preflight/harness.raw
 * with server-side signWorkerRequest), this suite executes the actual Worker
 * entrypoint (`cloudflare-worker/src/worker.ts`) and its WebCrypto HMAC
 * signing, verifying that the Worker and VPS wire/signature contract agree.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import workerModule from "../../cloudflare-worker/src/worker.ts";
import { overwritePendingRawEmailMeta, writeRawEmail } from "../../src/storage/disk.js";
import { hasTestDatabase } from "../helpers/pgTestDb.js";
import { getPlanDefinition, markBotHealthy } from "./entrypoints.js";
import {
  ALIAS_ADDRESS,
  ALIAS_CHAT,
  ALLOWED_DOMAIN,
  ALLOWED_SENDER,
  HOSTED_DOMAIN,
  LOCAL_PART,
  OWNER,
  PUBLIC_BASE_URL,
  SCENARIO_TEST_TIMEOUT_MS,
  useScenarioHarness,
} from "./harness.js";
import { buildMail } from "./mail.js";

interface WorkerEnv {
  WORKER_SECRET: string;
  VPS_URL: string;
}

interface WorkerMessage {
  from: string;
  to: string;
  headers: Headers;
  raw: ReadableStream;
  rawSize: number;
  setReject: ReturnType<typeof vi.fn<(reason: string) => void>>;
  forward: ReturnType<typeof vi.fn<(rcptTo: string, headers?: Headers) => Promise<void>>>;
  reply: ReturnType<typeof vi.fn<(message: unknown) => Promise<void>>>;
}

interface WorkerContext {
  waitUntil: ReturnType<typeof vi.fn<(promise: Promise<unknown>) => void>>;
  passThroughOnException: ReturnType<typeof vi.fn<() => void>>;
}

const emailWorker = workerModule as unknown as {
  email(message: WorkerMessage, env: WorkerEnv, ctx: WorkerContext): Promise<void>;
};

function createWorkerMessage(rawBytes: Buffer, from = ALLOWED_SENDER): WorkerMessage {
  const bytes = new Uint8Array(rawBytes);
  return {
    from,
    to: ALIAS_ADDRESS,
    headers: new Headers({ "Authentication-Results": "mx.cloudflare.net; spf=pass" }),
    raw: new ReadableStream({
      start(controller) {
        controller.enqueue(bytes);
        controller.close();
      },
    }),
    rawSize: bytes.byteLength,
    setReject: vi.fn<(reason: string) => void>(),
    forward: vi.fn<(rcptTo: string, headers?: Headers) => Promise<void>>(() => Promise.resolve()),
    reply: vi.fn<(message: unknown) => Promise<void>>(() => Promise.resolve()),
  };
}

function createWorkerContext(): WorkerContext {
  return {
    waitUntil: vi.fn<(promise: Promise<unknown>) => void>(),
    passThroughOnException: vi.fn<() => void>(),
  };
}

function toRequestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe.skipIf(!hasTestDatabase)(
  "scenario: Cloudflare Worker ingestion",
  { timeout: SCENARIO_TEST_TIMEOUT_MS },
  () => {
    const h = useScenarioHarness();

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    function wireWorkerFetch(): { env: WorkerEnv; paths: string[] } {
      const paths: string[] = [];
      vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(toRequestUrl(input));
        paths.push(url.pathname);
        const body = init?.body as unknown;
        let payload: Buffer | string | undefined;
        if (body instanceof Uint8Array) {
          payload = Buffer.from(body);
        } else if (typeof body === "string") {
          payload = body;
        } else if (body instanceof ArrayBuffer) {
          payload = Buffer.from(body);
        }

        const response = await h.app.inject({
          method: (init?.method ?? "GET") as "GET" | "POST",
          url: url.pathname,
          headers: init?.headers as Record<string, string>,
          payload,
        });

        const responseHeaders = Object.fromEntries(
          Object.entries(response.headers).map(([key, value]) => [key, String(value)]),
        );
        return new Response(response.rawPayload, {
          status: response.statusCode,
          headers: responseHeaders,
        });
      });

      return {
        env: {
          WORKER_SECRET: h.config.workerSecret,
          VPS_URL: PUBLIC_BASE_URL,
        },
        paths,
      };
    }

    it("accepts a hosted message through real Worker WebCrypto signing, raw route, and async delivery", async () => {
      await h.seedAlias();
      const { env, paths } = wireWorkerFetch();
      const rawMail = await buildMail({
        from: ALLOWED_SENDER,
        to: ALIAS_ADDRESS,
        subject: "Worker E2E",
        text: "Hello from the real Worker",
        signAs: ALLOWED_DOMAIN,
      });
      const message = createWorkerMessage(rawMail);

      await emailWorker.email(message, env, createWorkerContext());
      await h.waitForSettledDeliveries();

      expect(paths).toEqual(["/inbound/preflight", "/inbound/raw"]);
      expect(message.setReject).not.toHaveBeenCalled();
      const sends = h.telegram.callsTo("sendMessage", ALIAS_CHAT);
      expect(sends).toHaveLength(1);
      expect(String(sends[0].payload["text"])).toContain("Hello from the real Worker");

      const logs = await h.deliveryLogs();
      expect(logs).toHaveLength(1);
      expect(logs[0].final_status).toBe("delivered");
      expect(await h.attempts(logs[0].id)).toHaveLength(1);
      expect((await h.usage()).delivered).toBe(1);
      expect(await h.rawFiles()).toHaveLength(1);
      const [storage] = await h.query<{ raw_email_bytes: string }>(
        "select raw_email_bytes::text as raw_email_bytes from user_storage_usage where user_id = $1",
        [OWNER.toString()],
      );
      expect(BigInt(storage.raw_email_bytes)).toBeGreaterThan(0n);
    });

    it("delivers mail addressed in another case, signed over the address as typed", async () => {
      await h.seedAlias();
      const { env, paths } = wireWorkerFetch();
      const to = ALIAS_ADDRESS.toUpperCase();
      const rawMail = await buildMail({
        from: ALLOWED_SENDER,
        to,
        subject: "Mixed case",
        text: "Hello in capitals",
        signAs: ALLOWED_DOMAIN,
      });
      const message = { ...createWorkerMessage(rawMail), to };

      await emailWorker.email(message, env, createWorkerContext());
      await h.waitForSettledDeliveries();

      expect(paths).toEqual(["/inbound/preflight", "/inbound/raw"]);
      expect(message.setReject).not.toHaveBeenCalled();
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(1);
      expect((await h.deliveryLogs())[0].final_status).toBe("delivered");
    });

    it("permanently rejects and cleans up disk files when queue-time storage quota denies the raw upload", async () => {
      await h.seedAlias();
      const { env, paths } = wireWorkerFetch();
      const rawMail = await buildMail({
        from: ALLOWED_SENDER,
        to: ALIAS_ADDRESS,
        subject: "Over storage at queue time",
        text: "Passes raw pre-check, fails queue admission once attachment bytes are counted.",
        signAs: ALLOWED_DOMAIN,
        attachments: [
          {
            filename: "payload.bin",
            contentType: "application/octet-stream",
            content: Buffer.alloc(4096, 0x41),
          },
        ],
      });
      // Leave room for rawMail.length so admitRawPrecheck passes and writes the
      // .eml to disk; queue admission adds parsed attachment bytes and exceeds the
      // storage cap, exercising terminal rejection + raw-file cleanup.
      const storageLimit = getPlanDefinition("free").limits.storageBytes;
      await h.query(
        `insert into user_storage_usage (user_id, raw_email_bytes, attachment_bytes)
         values ($1, $2, 0)`,
        [OWNER.toString(), String(storageLimit - rawMail.length)],
      );
      const message = createWorkerMessage(rawMail);

      await emailWorker.email(message, env, createWorkerContext());
      await h.waitForSettledDeliveries();

      expect(paths).toEqual(["/inbound/preflight", "/inbound/raw"]);
      expect(message.setReject).toHaveBeenCalledWith("550 Mailbox unavailable");
      expect(h.telegram.callsTo("sendMessage", ALIAS_CHAT)).toHaveLength(0);
      expect(await h.deliveryLogs()).toHaveLength(0);
      expect(await h.rawFiles()).toEqual([]);
      expect((await h.usage()).rejected).toBe(1);
    });

    describe("a mail with too many lines", () => {
      const tooManyLines = () =>
        buildMail({
          from: ALLOWED_SENDER,
          to: ALIAS_ADDRESS,
          subject: "Many lines",
          text: "\r\n".repeat(500_001),
        });

      async function expectNothingKept(): Promise<void> {
        // Neither the .eml nor its metadata file next to it.
        expect(await h.rawFiles()).toEqual([]);
        expect(await h.deliveryLogs()).toHaveLength(0);
        expect(await h.usage()).toEqual({ delivered: 0, rejected: 0, egressBytes: 0 });
        expect(h.telegram.calls).toEqual([]);
      }

      it("is rejected permanently and leaves no file when uploaded", async () => {
        await h.seedAlias();
        const { env, paths } = wireWorkerFetch();
        const message = createWorkerMessage(await tooManyLines());

        await emailWorker.email(message, env, createWorkerContext());

        expect(paths).toEqual(["/inbound/preflight", "/inbound/raw"]);
        // The Worker's answer to a 413.
        expect(message.setReject).toHaveBeenCalledWith(
          "Message size exceeds fixed maximum message size",
        );
        await expectNothingKept();
      });

      it("is discarded by raw recovery when an earlier request left it behind", async () => {
        await h.seedAlias();
        const rawEmailPath = join(h.rawEmailDir, "2026-01-01", `${randomUUID()}.eml`);
        await writeRawEmail(rawEmailPath, await tooManyLines());
        await overwritePendingRawEmailMeta({
          rawEmailPath,
          localPart: LOCAL_PART,
          recipientDomain: HOSTED_DOMAIN,
          envelopeFrom: ALLOWED_SENDER,
          rawEmailEncryptionMode: "none",
          rawEmailWrappedDek: null,
          rawEmailKekKeyId: null,
          createdAt: new Date(Date.now() - 10 * 60_000).toISOString(),
        });
        expect(await h.rawFiles()).toHaveLength(2);

        markBotHealthy();
        await h.runRetryWorker();

        await expectNothingKept();
      });
    });

    it("permanently rejects at preflight when hosted inbound blocklist matches, without uploading raw mail", async () => {
      await h.seedAlias();
      await h.query(
        `insert into hosted_inbound_blocks (block_type, value, reason)
         values ('sender_domain', $1, 'abuse')`,
        [ALLOWED_DOMAIN],
      );
      const { env, paths } = wireWorkerFetch();
      const rawMail = await buildMail({
        from: ALLOWED_SENDER,
        to: ALIAS_ADDRESS,
        subject: "Blocked",
        text: "Should never be uploaded",
        signAs: ALLOWED_DOMAIN,
      });
      const message = createWorkerMessage(rawMail);

      await emailWorker.email(message, env, createWorkerContext());

      expect(paths).toEqual(["/inbound/preflight"]);
      expect(message.setReject).toHaveBeenCalledWith("550 Mailbox unavailable");
      expect(h.telegram.calls).toEqual([]);
      expect(await h.deliveryLogs()).toHaveLength(0);
      expect(await h.usage()).toEqual({ delivered: 0, rejected: 0, egressBytes: 0 });
      expect(await h.rawFiles()).toEqual([]);
    });
  },
);
