import { describe, it, expect, vi, beforeEach } from "vitest";
import { Readable } from "node:stream";
import {
  resetRichMessageAvailabilityForTests,
  sendTelegramMessage,
  sendTelegramPhotos,
  type SendPhotosResult,
  type SendResult,
} from "../../../src/telegram/sender.js";
import { ATTEMPT_WAIT_BUDGET_MS, WaitBudget } from "../../../src/telegram/waitBudget.js";
import { GrammyError } from "grammy";
import type { Api } from "grammy";
import { metricsRegistry, resetMetricsForTests } from "../../../src/observability/metrics.js";

const loggerMocks = vi.hoisted(() => ({ warn: vi.fn(), error: vi.fn() }));
vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => loggerMocks,
}));

function migrateError(newChatId = -1002222333444): GrammyError {
  return new GrammyError(
    "Call to 'sendMessage' failed! (400: Bad Request: group chat was upgraded to a supergroup chat)",
    {
      ok: false,
      error_code: 400,
      description: "Bad Request: group chat was upgraded to a supergroup chat",
      parameters: { migrate_to_chat_id: newChatId },
    },
    "sendMessage",
    {},
  );
}

function botApiError(
  errorCode: number,
  description: string,
  extra: Record<string, unknown> = {},
): Error & { error_code: number; description: string } {
  return Object.assign(new Error(description), {
    error_code: errorCode,
    description,
    ...extra,
  });
}

const mockOpenAttachmentStream = vi.fn();
vi.mock("../../../src/storage/disk.js", () => ({
  openAttachmentStream: (...args: unknown[]): unknown => mockOpenAttachmentStream(...args),
}));

// Each openAttachmentStream call yields a fresh stream + a dispose spy; the
// spies are collected so tests can assert temp files are released.
let disposeSpies: ReturnType<typeof vi.fn>[] = [];
function stubAttachmentStreams(): void {
  disposeSpies = [];
  mockOpenAttachmentStream.mockImplementation(() => {
    const dispose = vi.fn().mockResolvedValue(undefined);
    disposeSpies.push(dispose);
    return Promise.resolve({
      stream: Readable.from(Buffer.from("decrypted-image")),
      size: 15,
      dispose,
    });
  });
}

interface MockApi extends Api {
  sendMessage: ReturnType<typeof vi.fn>;
  sendRichMessage: ReturnType<typeof vi.fn>;
  sendPhoto: ReturnType<typeof vi.fn>;
  sendMediaGroup: ReturnType<typeof vi.fn>;
}

function makeApi(
  sendFn: () => Promise<unknown>,
  richFn: () => Promise<unknown> = () => Promise.resolve({ message_id: 99 }),
): MockApi {
  return {
    sendMessage: vi.fn(sendFn),
    sendRichMessage: vi.fn(richFn),
    sendPhoto: vi.fn(),
    sendMediaGroup: vi.fn(),
  } as unknown as MockApi;
}

async function ineligibleCount(reason: string): Promise<number> {
  const text = await metricsRegistry.getSingleMetricAsString(
    "email_to_telegram_rich_ineligible_total",
  );
  const line = text.split("\n").find((l) => l.includes(`reason="${reason}"`));
  return Number(line?.split(" ").pop() ?? NaN);
}

async function ineligibleTotal(): Promise<number> {
  const reasons = [
    "input_limit",
    "text_limit",
    "block_limit",
    "column_limit",
    "depth_limit",
    "delivery_budget",
  ];
  let total = 0;
  for (const reason of reasons) total += await ineligibleCount(reason);
  return total;
}

describe("sendTelegramMessage", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetMetricsForTests();
    resetRichMessageAvailabilityForTests();
    loggerMocks.warn.mockReset();
    loggerMocks.error.mockReset();
  });

  it("sends a message successfully on first attempt", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 1 }));
    const result = await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Hello",
      parseMode: "HTML",
    });
    expect(result.ok).toBe(true);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
  });

  it("includes message_thread_id when threadId is set", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 42 }));
    await sendTelegramMessage(api, {
      chatId: 100n,
      threadId: 5n,
      text: "Thread msg",
      parseMode: "HTML",
    });
    expect(api.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ message_thread_id: 5 }),
    );
  });

  it("disables Telegram link previews for delivery messages", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 42 }));
    await sendTelegramMessage(api, {
      chatId: 100n,
      threadId: null,
      text: "https://example.com/file",
      parseMode: "HTML",
    });
    expect(api.sendMessage).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ link_preview_options: { is_disabled: true } }),
    );
  });

  it("retries on failure and succeeds on second attempt", async () => {
    let calls = 0;
    const api = makeApi(() => {
      calls++;
      if (calls === 1) return Promise.reject(new Error("rate limited"));
      return Promise.resolve({ message_id: 7 });
    });

    const promise = sendTelegramMessage(api, {
      chatId: 200n,
      threadId: null,
      text: "Retry me",
      parseMode: "HTML",
    });
    // Advance past the first retry delay (1 second)
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(true);
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
  });

  it("returns error after 3 failed attempts", async () => {
    const api = makeApi(() => Promise.reject(new Error("telegram down")));

    const promise = sendTelegramMessage(api, {
      chatId: 300n,
      threadId: null,
      text: "Always fails",
      parseMode: "HTML",
    });
    await vi.runAllTimersAsync();
    const result = await promise;
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/telegram down/i);
    expect(api.sendMessage).toHaveBeenCalledTimes(3);
  });

  it("does not throw even when all retries fail", async () => {
    const api = makeApi(() => Promise.reject(new Error("fatal")));
    const promise = sendTelegramMessage(api, {
      chatId: 400n,
      threadId: null,
      text: "Fatal",
      parseMode: "HTML",
    });
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toMatchObject({ ok: false });
  });

  it("returns an error when Telegram send attempts time out", async () => {
    const api = makeApi(() => new Promise(() => {}));
    const promise = sendTelegramMessage(api, {
      chatId: 400n,
      threadId: null,
      text: "Timeout",
    });

    await vi.runAllTimersAsync();

    await expect(promise).resolves.toMatchObject({
      ok: false,
      error: "sendMessage timed out",
    });
    expect(api.sendMessage).toHaveBeenCalledTimes(3);
  });

  it("stops retrying the old chat id immediately on a migrate error", async () => {
    const api = makeApi(() => Promise.reject(migrateError()));

    const promise = sendTelegramMessage(api, {
      chatId: -100200n,
      threadId: null,
      text: "Migrated away",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.ok).toBe(false);
    expect(api.sendMessage).toHaveBeenCalledTimes(1);
    expect(result.failure).toEqual({
      code: 400,
      description: "Bad Request: group chat was upgraded to a supergroup chat",
      transient: false,
      migrateToChatId: -1002222333444n,
      retryAfter: null,
    });
  });

  it("returns the structured failure alongside the error string", async () => {
    const api = makeApi(() => Promise.reject(new Error("telegram down")));

    const promise = sendTelegramMessage(api, {
      chatId: 300n,
      threadId: null,
      text: "Always fails",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.ok).toBe(false);
    expect(result.failure).toEqual({
      code: null,
      description: "telegram down",
      transient: false,
      migrateToChatId: null,
      retryAfter: null,
    });
  });

  describe("retry_after", () => {
    const flood = (seconds: number): Error =>
      botApiError(429, `Too Many Requests: retry after ${seconds}`, {
        parameters: { retry_after: seconds },
      });

    /** Resolves with the result and how long the send waited. */
    async function timed(
      api: Api,
      extra: { richHtml?: string } = {},
      budget?: WaitBudget,
    ): Promise<{ result: SendResult; waitedMs: number }> {
      const start = Date.now();
      let waitedMs = NaN;
      const promise = sendTelegramMessage(
        api,
        { chatId: 1n, threadId: null, text: "Hi", ...extra },
        budget,
      ).finally(() => {
        waitedMs = Date.now() - start;
      });
      await vi.runAllTimersAsync();
      return { result: await promise, waitedMs };
    }

    it("waits as long as Telegram asked before the next try", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 1 }));
      api.sendMessage.mockRejectedValueOnce(flood(7));
      const { result, waitedMs } = await timed(api);
      expect(result.ok).toBe(true);
      expect(waitedMs).toBe(7000);
    });

    it("keeps the normal backoff when Telegram asked for less", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 1 }));
      api.sendMessage.mockRejectedValueOnce(flood(0)).mockRejectedValueOnce(flood(1));
      expect((await timed(api)).waitedMs).toBe(3000);
    });

    it("applies to a rich send", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 1 }));
      api.sendRichMessage.mockRejectedValueOnce(flood(5));
      const { result, waitedMs } = await timed(api, { richHtml: "<p>Hi</p>" });
      expect(result.ok).toBe(true);
      expect(waitedMs).toBe(5000);
      expect(api.sendMessage).not.toHaveBeenCalled();
    });

    it("gives up at once on a wait longer than the budget", async () => {
      const api = makeApi(() => Promise.reject(flood(60)));
      const { result, waitedMs } = await timed(api);
      expect(result).toMatchObject({ ok: false, failure: { code: 429, retryAfter: 60 } });
      expect(waitedMs).toBe(0);
      expect(api.sendMessage).toHaveBeenCalledTimes(1);
    });

    it("keeps the waits of all tries together within the budget", async () => {
      const api = makeApi(() => Promise.reject(flood(12)));
      const { waitedMs } = await timed(api);
      expect(api.sendMessage).toHaveBeenCalledTimes(2);
      expect(waitedMs).toBe(12_000);
      expect(waitedMs).toBeLessThanOrEqual(ATTEMPT_WAIT_BUDGET_MS);
    });

    it("shares a budget handed in by the caller across sends", async () => {
      const budget = new WaitBudget(10_000);
      const api = makeApi(() => Promise.resolve({ message_id: 1 }));
      api.sendMessage.mockRejectedValueOnce(flood(6));
      expect((await timed(api, {}, budget)).result.ok).toBe(true);
      api.sendMessage.mockRejectedValueOnce(flood(6));
      expect((await timed(api, {}, budget)).result.ok).toBe(false);
    });
  });

  it("omits parse_mode when one is not provided", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 8 }));

    await sendTelegramMessage(api, {
      chatId: 500n,
      threadId: null,
      text: "No parse mode",
    });

    const [, text, options] = vi.mocked(api.sendMessage).mock.calls[0] as [
      unknown,
      string,
      Record<string, unknown>,
    ];

    expect(text).toBe("No parse mode");
    expect(options).not.toHaveProperty("parse_mode");
  });

  it("sends preflighted rich HTML with thread metadata and entity detection disabled", async () => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 1 }),
      () => Promise.resolve({ message_id: 77 }),
    );

    const result = await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: 9n,
      text: "Classic fallback",
      parseMode: "HTML",
      richHtml: "<h2>Report</h2><table bordered compact><tr><td>OK</td></tr></table>",
    });

    expect(result).toMatchObject({ ok: true, telegramMessageId: 77 });
    const [chatId, richMessage, options] = api.sendRichMessage.mock.calls[0] as [
      number,
      { html?: string; skip_entity_detection?: boolean },
      { message_thread_id?: number },
    ];
    expect(chatId).toBe(123);
    expect(richMessage.html).toContain("<table bordered compact>");
    expect(richMessage.skip_entity_detection).toBe(true);
    expect(options).toEqual({ message_thread_id: 9 });
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("falls back exactly once after a structured rich-content 400", async () => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () =>
        Promise.reject(
          botApiError(400, "Bad Request: can't parse rich message HTML: unsupported attribute"),
        ),
    );

    const result = await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic fallback",
      parseMode: "HTML",
      richHtml: "<table bordered compact><tr><td>Report</td></tr></table>",
    });

    expect(result).toMatchObject({ ok: true, telegramMessageId: 8 });
    expect(api.sendRichMessage).toHaveBeenCalledOnce();
    expect(api.sendMessage).toHaveBeenCalledOnce();
  });

  it("returns the classic fallback failure rather than the rejected rich failure", async () => {
    const api = makeApi(
      () => Promise.reject(botApiError(403, "Forbidden: bot was blocked")),
      () => Promise.reject(botApiError(400, "Bad Request: can't parse rich message HTML")),
    );

    const result = await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic fallback",
      richHtml: "<p>Rich</p>",
    });

    expect(result).toMatchObject({
      ok: false,
      failure: { code: 403, description: "Forbidden: bot was blocked" },
    });
    expect(api.sendRichMessage).toHaveBeenCalledOnce();
    expect(api.sendMessage).toHaveBeenCalledOnce();
  });

  it("latches rich delivery off after a method-unavailable 404", async () => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => Promise.reject(botApiError(404, "Not Found: method not found")),
    );
    const options = {
      chatId: 123n,
      threadId: null,
      text: "Classic fallback",
      richHtml: "<p>Rich</p>",
    } as const;

    await sendTelegramMessage(api, options);
    await sendTelegramMessage(api, options);

    expect(api.sendRichMessage).toHaveBeenCalledOnce();
    expect(api.sendMessage).toHaveBeenCalledTimes(2);
  });

  describe("rich ineligibility counter", () => {
    it("counts one classic success that had no rich payload because of a limit", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));

      const result = await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        parseMode: "HTML",
        richIneligibleReason: "block_limit",
      });

      expect(result.ok).toBe(true);
      expect(api.sendRichMessage).not.toHaveBeenCalled();
      expect(await ineligibleCount("block_limit")).toBe(1);
      expect(await ineligibleTotal()).toBe(1);
    });

    it("counts each acknowledged send, resends included", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));
      const options = {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richIneligibleReason: "delivery_budget",
      } as const;

      await sendTelegramMessage(api, options);
      await sendTelegramMessage(api, options);

      expect(await ineligibleCount("delivery_budget")).toBe(2);
    });

    it("does not count a classic send without a reason", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));

      await sendTelegramMessage(api, { chatId: 123n, threadId: null, text: "Classic" });

      expect(await ineligibleTotal()).toBe(0);
    });

    it("does not count a rich success", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));

      await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richHtml: "<p>Rich</p>",
      });

      expect(api.sendRichMessage).toHaveBeenCalledOnce();
      expect(await ineligibleTotal()).toBe(0);
    });

    it("does not count a rich payload Telegram rejected, even though classic then succeeds", async () => {
      const api = makeApi(
        () => Promise.resolve({ message_id: 5 }),
        () => Promise.reject(botApiError(400, "Bad Request: can't parse rich message HTML")),
      );

      const result = await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richHtml: "<p>Rich</p>",
      });

      expect(result.ok).toBe(true);
      expect(api.sendMessage).toHaveBeenCalledOnce();
      expect(await ineligibleTotal()).toBe(0);
    });

    it("does not count the disabled rich switch", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));

      await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richHtml: "<p>Rich</p>",
        richMessagesEnabled: false,
      });

      expect(await ineligibleTotal()).toBe(0);
    });

    it("does not count an over-limit body while the rich switch is off", async () => {
      const api = makeApi(() => Promise.resolve({ message_id: 5 }));

      await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richIneligibleReason: "block_limit",
        richMessagesEnabled: false,
      });

      expect(await ineligibleTotal()).toBe(0);
    });

    it("does not count a failed classic attempt", async () => {
      const api = makeApi(() => Promise.reject(botApiError(403, "Forbidden: bot was blocked")));

      const result = await sendTelegramMessage(api, {
        chatId: 123n,
        threadId: null,
        text: "Classic",
        richIneligibleReason: "text_limit",
      });

      expect(result.ok).toBe(false);
      expect(await ineligibleTotal()).toBe(0);
    });
  });

  it("honors the runtime rich-message kill switch", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 8 }));
    await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
      richMessagesEnabled: false,
    });

    expect(api.sendRichMessage).not.toHaveBeenCalled();
    expect(api.sendMessage).toHaveBeenCalledOnce();
  });

  it.each([
    ["migration", migrateError()],
    ["forbidden", botApiError(403, "Forbidden: bot was blocked")],
    ["chat not found", botApiError(400, "Bad Request: chat not found")],
    ["thread not found", botApiError(400, "Bad Request: message thread not found")],
    ["closed topic", botApiError(400, "Bad Request: topic was closed")],
  ])("does not switch transports for %s failures", async (_name, failure) => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => Promise.reject(failure),
    );

    const result = await sendTelegramMessage(api, {
      chatId: -100n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });

    expect(result.ok).toBe(false);
    expect(api.sendRichMessage).toHaveBeenCalledOnce();
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it.each([
    [429, "Too Many Requests: retry after 1"],
    [500, "Internal Server Error"],
  ])("retries rich transient %s failures without a classic send", async (code, description) => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => Promise.reject(botApiError(code, description)),
    );

    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.ok).toBe(false);
    expect(api.sendRichMessage).toHaveBeenCalledTimes(3);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("does not switch transports when a deterministic rejection follows an ambiguous attempt", async () => {
    let richCalls = 0;
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => {
        richCalls++;
        return Promise.reject(
          richCalls === 1
            ? botApiError(500, "Internal Server Error")
            : botApiError(400, "Bad Request: can't parse rich message HTML"),
        );
      },
    );

    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toMatchObject({
      ok: false,
      failure: { code: 400, description: "Bad Request: can't parse rich message HTML" },
    });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("falls back once when a flood limit was the only failure before the rejection", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 8 }));
    api.sendRichMessage
      .mockRejectedValueOnce(botApiError(429, "Too Many Requests: retry after 1"))
      .mockRejectedValueOnce(botApiError(400, "Bad Request: can't parse rich message HTML"));

    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();

    expect(await promise).toMatchObject({ ok: true, telegramMessageId: 8 });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).toHaveBeenCalledOnce();
  });

  it("does not fall back when an ambiguous attempt came before a flood limit", async () => {
    const api = makeApi(() => Promise.resolve({ message_id: 8 }));
    api.sendRichMessage
      .mockRejectedValueOnce(botApiError(500, "Internal Server Error"))
      .mockRejectedValueOnce(botApiError(429, "Too Many Requests: retry after 1"))
      .mockRejectedValueOnce(botApiError(400, "Bad Request: can't parse rich message HTML"));

    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();

    expect(await promise).toMatchObject({ ok: false, failure: { code: 400 } });
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("latches an unsupported rich method after an earlier ambiguous attempt", async () => {
    let richCalls = 0;
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => {
        richCalls++;
        return Promise.reject(
          richCalls === 1
            ? botApiError(500, "Internal Server Error")
            : botApiError(404, "Not Found: method not found"),
        );
      },
    );
    const options = {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    } as const;

    const first = sendTelegramMessage(api, options);
    await vi.runAllTimersAsync();
    await expect(first).resolves.toMatchObject({ ok: false, failure: { code: 404 } });
    expect(api.sendMessage).not.toHaveBeenCalled();

    await sendTelegramMessage(api, options);
    expect(api.sendRichMessage).toHaveBeenCalledTimes(2);
    expect(api.sendMessage).toHaveBeenCalledOnce();
  });

  it("retries an ambiguous rich network failure without switching transports", async () => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => Promise.reject(new Error("network fetch failed")),
    );
    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result.ok).toBe(false);
    expect(api.sendRichMessage).toHaveBeenCalledTimes(3);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("times out rich attempts without risking a duplicate classic send", async () => {
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () => new Promise(() => {}),
    );
    const promise = sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: "Classic",
      richHtml: "<p>Rich</p>",
    });
    await vi.runAllTimersAsync();
    const result = await promise;

    expect(result).toMatchObject({ ok: false, error: "sendRichMessage timed out" });
    expect(api.sendRichMessage).toHaveBeenCalledTimes(3);
    expect(api.sendMessage).not.toHaveBeenCalled();
  });

  it("does not expose message content through Telegram failure logs", async () => {
    const sentinel = "PAYLOAD_SENTINEL_DO_NOT_LOG";
    const api = makeApi(
      () => Promise.resolve({ message_id: 8 }),
      () =>
        Promise.reject(
          botApiError(400, "Bad Request: can't parse rich message HTML", {
            request: { rich_message: { html: `<p>${sentinel}</p>` } },
          }),
        ),
    );

    await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: sentinel,
      richHtml: `<p>${sentinel}</p>`,
    });

    expect(JSON.stringify(loggerMocks.warn.mock.calls)).not.toContain(sentinel);
  });

  it("does not expose classic message content through Telegram failure logs", async () => {
    const sentinel = "CLASSIC_PAYLOAD_SENTINEL_DO_NOT_LOG";
    const api = makeApi(() =>
      Promise.reject(
        botApiError(400, "Bad Request: can't parse entities", {
          request: { text: sentinel },
        }),
      ),
    );

    await sendTelegramMessage(api, {
      chatId: 123n,
      threadId: null,
      text: sentinel,
      parseMode: "HTML",
    });

    expect(JSON.stringify(loggerMocks.warn.mock.calls)).not.toContain(sentinel);
  });
});

describe("sendTelegramPhotos", () => {
  beforeEach(() => {
    mockOpenAttachmentStream.mockReset();
    stubAttachmentStreams();
  });

  it("streams the decrypted attachment before sending a single photo", async () => {
    const api = {
      sendMessage: vi.fn(),
      sendPhoto: vi.fn(() => Promise.resolve({ message_id: 1 })),
      sendMediaGroup: vi.fn(),
    } as unknown as MockApi;

    const result = await sendTelegramPhotos(api, {
      chatId: 100n,
      threadId: null,
      photos: [
        {
          id: "att-1",
          storagePath: "/data/attachments/att-1.bin",
          filename: "graph.png",
          encryptionMode: "local-v1",
          wrappedDek: "wrapped",
          kekKeyId: "test-key",
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(mockOpenAttachmentStream).toHaveBeenCalledWith(
      expect.objectContaining({ id: "att-1", encryptionMode: "local-v1" }),
    );
    expect(api.sendPhoto).toHaveBeenCalledOnce();
    // Temp file released after the send.
    expect(disposeSpies).toHaveLength(1);
    expect(disposeSpies[0]).toHaveBeenCalledOnce();
  });

  it("sends multiple photos as a media group with thread and reply metadata", async () => {
    const api = {
      sendMessage: vi.fn(),
      sendPhoto: vi.fn(),
      sendMediaGroup: vi.fn(() => Promise.resolve([{ message_id: 1 }])),
    } as unknown as MockApi;

    const result = await sendTelegramPhotos(api, {
      chatId: 100n,
      threadId: 7n,
      replyToMessageId: 55,
      photos: [
        {
          id: "att-1",
          storagePath: "/data/attachments/att-1.bin",
          filename: "graph-1.png",
          encryptionMode: "local-v1",
          wrappedDek: "wrapped",
          kekKeyId: "test-key",
        },
        {
          id: "att-2",
          storagePath: "/data/attachments/att-2.bin",
          filename: "graph-2.png",
          encryptionMode: "local-v1",
          wrappedDek: "wrapped",
          kekKeyId: "test-key",
        },
      ],
    });

    expect(result.ok).toBe(true);
    expect(api.sendMediaGroup).toHaveBeenCalledWith(
      100,
      expect.any(Array),
      expect.objectContaining({
        message_thread_id: 7,
        reply_parameters: { message_id: 55, allow_sending_without_reply: true },
      }),
    );
  });

  it("collects failed photo chunks without throwing", async () => {
    const api = {
      sendMessage: vi.fn(),
      sendPhoto: vi.fn(() => Promise.reject(new Error("telegram down"))),
      sendMediaGroup: vi.fn(),
    } as unknown as MockApi;

    const result = await sendTelegramPhotos(api, {
      chatId: 100n,
      threadId: null,
      photos: [
        {
          id: "att-1",
          storagePath: "/data/attachments/att-1.bin",
          filename: "graph.png",
          encryptionMode: "local-v1",
          wrappedDek: "wrapped",
          kekKeyId: "test-key",
        },
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.failedPhotos).toHaveLength(1);
    expect(result.failedPhotos[0]?.id).toBe("att-1");
    // Temp file released even when the send fails.
    expect(disposeSpies[0]).toHaveBeenCalledOnce();
  });

  function makePhotos(count: number) {
    return Array.from({ length: count }, (_, i) => ({
      id: `att-${i + 1}`,
      storagePath: `/data/attachments/att-${i + 1}.bin`,
      filename: `graph-${i + 1}.png`,
      encryptionMode: "local-v1",
      wrappedDek: "wrapped",
      kekKeyId: "test-key",
    }));
  }

  describe("rate limits", () => {
    const flood = (seconds: number): Error =>
      botApiError(429, `Too Many Requests: retry after ${seconds}`, {
        parameters: { retry_after: seconds },
      });

    function photoApi(): MockApi {
      return {
        sendMessage: vi.fn(),
        sendPhoto: vi.fn(() => Promise.resolve({ message_id: 1 })),
        sendMediaGroup: vi.fn(() => Promise.resolve([{ message_id: 1 }])),
      } as unknown as MockApi;
    }

    async function send(
      api: Api,
      count: number,
      budget?: WaitBudget,
    ): Promise<{ result: SendPhotosResult; waitedMs: number }> {
      const start = Date.now();
      let waitedMs = NaN;
      const promise = sendTelegramPhotos(
        api,
        { chatId: 100n, threadId: null, photos: makePhotos(count) },
        budget,
      ).finally(() => {
        waitedMs = Date.now() - start;
      });
      await vi.runAllTimersAsync();
      return { result: await promise, waitedMs };
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("sends a chunk once more after a 429, from freshly opened streams", async () => {
      const api = photoApi();
      api.sendMediaGroup.mockRejectedValueOnce(flood(4));

      const { result, waitedMs } = await send(api, 2);

      expect(result).toEqual({
        ok: true,
        failedPhotos: [],
        retryPhotoIds: [],
        failure: undefined,
        blocked: false,
      });
      expect(waitedMs).toBe(4000);
      expect(api.sendMediaGroup).toHaveBeenCalledTimes(2);
      expect(mockOpenAttachmentStream).toHaveBeenCalledTimes(4);
      for (const dispose of disposeSpies) expect(dispose).toHaveBeenCalledOnce();
    });

    it("paces concurrent topics together, disposes race losers and leaves other chats free", async () => {
      const api = photoApi();
      const deliver = (chatId: bigint, threadId: bigint) =>
        sendTelegramPhotos(api, { chatId, threadId, photos: makePhotos(1) });
      const work = Promise.all([
        deliver(-1n, 1n),
        deliver(-1n, 2n),
        deliver(-1n, 3n),
        deliver(-2n, 1n),
      ]);
      await vi.advanceTimersByTimeAsync(0);
      const results = await work;
      expect(api.sendPhoto.mock.calls.map(([chat]) => Number(chat))).toEqual([-1, -2]);
      expect(results.filter((r) => r.paced).map((r) => r.retryPhotoIds)).toEqual([
        ["att-1"],
        ["att-1"],
      ]);
      expect(disposeSpies).toHaveLength(4);
      for (const dispose of disposeSpies) expect(dispose).toHaveBeenCalledOnce();
      const next = deliver(-1n, 4n);
      await vi.advanceTimersByTimeAsync(2999);
      expect(api.sendPhoto).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(252);
      expect((await next).ok).toBe(true);
    });

    it("spaces a split album by the number of pictures already dispatched", async () => {
      const { result, waitedMs } = await send(photoApi(), 11);
      expect(result.ok).toBe(true);
      expect(waitedMs).toBeGreaterThanOrEqual(10_000);
      expect(waitedMs).toBeLessThanOrEqual(10_250);
    });

    it("hands an unsent group tail to the worker before opening more streams", async () => {
      const api = photoApi();
      const pending = sendTelegramPhotos(api, {
        chatId: -1n,
        threadId: null,
        photos: makePhotos(11),
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(await pending).toMatchObject({ paced: true, retryPhotoIds: ["att-11"] });
      expect(api.sendMediaGroup).toHaveBeenCalledOnce();
      expect(api.sendPhoto).not.toHaveBeenCalled();
      expect(disposeSpies).toHaveLength(10);
    });

    it("respects a longer text flood even after a shorter photo refusal", async () => {
      const api = photoApi();
      api.sendMessage.mockRejectedValueOnce(flood(60));
      let refuse!: (error: Error) => void;
      api.sendPhoto.mockReturnValueOnce(
        new Promise((_, reject) => {
          refuse = reject;
        }),
      );
      const one = sendTelegramPhotos(api, { chatId: 100n, threadId: null, photos: makePhotos(1) });
      await vi.advanceTimersByTimeAsync(0);
      await sendTelegramMessage(api, { chatId: 100n, threadId: null, text: "mail" });
      refuse(flood(1));
      await vi.advanceTimersByTimeAsync(1001);
      expect((await one).retryPhotoIds).toEqual(["att-1"]);
      await vi.advanceTimersByTimeAsync(20_000);
      const two = await sendTelegramPhotos(api, {
        chatId: 100n,
        threadId: null,
        photos: makePhotos(1),
      });
      expect(two.paced).toBe(true);
      expect(api.sendPhoto).toHaveBeenCalledOnce();
      expect(disposeSpies).toHaveLength(1);
    });

    it("gives up after the second 429", async () => {
      const api = photoApi();
      api.sendPhoto.mockRejectedValue(flood(1));
      const { result } = await send(api, 1);
      expect(api.sendPhoto).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ ok: false, failure: { code: 429, retryAfter: 1 } });
      expect(result.retryPhotoIds).toEqual(["att-1"]);
      expect(result.failedPhotos).toHaveLength(1);
    });

    it("does not wait longer than the budget allows", async () => {
      const api = photoApi();
      api.sendPhoto.mockRejectedValue(flood(4));
      const { result, waitedMs } = await send(api, 1, new WaitBudget(3000));
      expect(api.sendPhoto).toHaveBeenCalledTimes(1);
      expect(waitedMs).toBe(0);
      expect(result.ok).toBe(false);
    });

    it("stops at a flood wait the budget does not cover, with every photo missing", async () => {
      const api = photoApi();
      api.sendMediaGroup.mockRejectedValue(flood(30));

      const { result, waitedMs } = await send(api, 11);

      expect(api.sendMediaGroup).toHaveBeenCalledOnce();
      expect(api.sendPhoto).not.toHaveBeenCalled();
      expect(waitedMs).toBe(0);
      expect(result).toMatchObject({ ok: false, blocked: true, failure: { code: 429 } });
      expect(result.failedPhotos.map((p) => p.id)).toEqual(makePhotos(11).map((p) => p.id));
    });

    it("leaves photos that were already sent out of the missing ones", async () => {
      const api = photoApi();
      api.sendMediaGroup
        .mockResolvedValueOnce([{ message_id: 1 }])
        .mockRejectedValueOnce(flood(30));

      const { result } = await send(api, 21);

      expect(api.sendMediaGroup).toHaveBeenCalledTimes(2);
      expect(api.sendPhoto).not.toHaveBeenCalled();
      expect(result.blocked).toBe(true);
      expect(result.failedPhotos.map((p) => p.id)).toEqual(
        makePhotos(21)
          .slice(10)
          .map((p) => p.id),
      );
    });

    it("reports a flood wait on the last photos too, when nothing is left to send", async () => {
      const api = photoApi();
      api.sendPhoto.mockRejectedValue(flood(30));
      const { result } = await send(api, 11);
      expect(result.blocked).toBe(true);
      expect(result.failedPhotos.map((p) => p.id)).toEqual(["att-11"]);
    });

    it("waits out the flood limit of a failed retry before the next photos", async () => {
      const api = photoApi();
      const start = Date.now();
      let nextSentAt = NaN;
      api.sendMediaGroup.mockRejectedValueOnce(flood(2)).mockRejectedValueOnce(flood(5));
      api.sendPhoto.mockImplementation(() => {
        nextSentAt = Date.now() - start;
      });

      // Exactly the two waits: neither may be charged twice.
      const { result } = await send(api, 11, new WaitBudget(7000));

      expect(nextSentAt).toBe(7000);
      expect(api.sendMediaGroup).toHaveBeenCalledTimes(2);
      expect(result.blocked).toBe(false);
      expect(result.failedPhotos).toHaveLength(10);
    });

    it("reports the flood limit next to an earlier failure of another kind", async () => {
      const api = photoApi();
      api.sendMediaGroup
        .mockRejectedValueOnce(botApiError(500, "Internal Server Error"))
        .mockRejectedValueOnce(flood(30));

      const { result } = await send(api, 21);

      expect(api.sendPhoto).not.toHaveBeenCalled();
      expect(result).toMatchObject({ blocked: true, failure: { code: 500 } });
      expect(result.failedPhotos).toHaveLength(21);
      expect(result.retryPhotoIds).toEqual(
        makePhotos(21)
          .slice(10)
          .map((p) => p.id),
      );
    });

    it("does not defer a photo when its immediate retry may have arrived", async () => {
      const api = photoApi();
      api.sendPhoto.mockRejectedValueOnce(flood(1)).mockRejectedValueOnce(new Error("timeout"));
      const { result } = await send(api, 1);
      expect(result.failedPhotos).toHaveLength(1);
      expect(result.retryPhotoIds).toEqual([]);
    });

    it("does not start the next chunk after the deferred upload deadline", async () => {
      const api = photoApi();
      const deadline = Date.now() + 1000;
      api.sendMediaGroup.mockImplementationOnce(() => {
        vi.setSystemTime(deadline);
      });
      const result = await sendTelegramPhotos(api, {
        chatId: 100n,
        threadId: null,
        photos: makePhotos(11),
        deadline,
      });
      expect(api.sendMediaGroup).toHaveBeenCalledOnce();
      expect(api.sendPhoto).not.toHaveBeenCalled();
      expect(result.failedPhotos.map((p) => p.id)).toEqual(["att-11"]);
      expect(result.retryPhotoIds).toEqual([]);
    });

    it("never repeats photos after a timeout, which may have arrived", async () => {
      const api = photoApi();
      api.sendPhoto.mockReturnValue(new Promise(() => {}));
      const { result } = await send(api, 1);
      expect(api.sendPhoto).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({
        ok: false,
        failure: { code: null, description: "sendPhoto timed out" },
      });
    });

    it.each([
      ["a server error", botApiError(502, "Bad Gateway")],
      ["a network error", new Error("fetch failed")],
      ["a refusal", botApiError(400, "Bad Request: PHOTO_INVALID_DIMENSIONS")],
      // Not an answer from Telegram, whatever it says.
      ["a transport error quoting a 429", new Error("429: Too Many Requests: retry after 1")],
    ])("does not repeat photos after %s", async (_name, err) => {
      const api = photoApi();
      api.sendPhoto.mockRejectedValue(err);
      await send(api, 1);
      expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    });
  });

  it("closes an opened stream that has no disposer when another photo fails to open", async () => {
    const stream = Readable.from(Buffer.from("image"));
    mockOpenAttachmentStream
      .mockResolvedValueOnce({ stream, size: 5 })
      .mockRejectedValueOnce(new Error("ENOENT"));
    const api = { sendMediaGroup: vi.fn() } as unknown as MockApi;

    const result = await sendTelegramPhotos(api, {
      chatId: 100n,
      threadId: null,
      photos: makePhotos(2),
    });

    expect(result.failedPhotos).toHaveLength(2);
    expect(api.sendMediaGroup).not.toHaveBeenCalled();
    expect(stream.destroyed).toBe(true);
  });

  it("aborts remaining chunks and surfaces the migrate hint on a migrate error", async () => {
    const api = {
      sendMessage: vi.fn(),
      sendPhoto: vi.fn(),
      sendMediaGroup: vi.fn(() => Promise.reject(migrateError())),
    } as unknown as MockApi;

    // 11 photos → two chunks (10 + 1); the first chunk hits the migrate error.
    const result = await sendTelegramPhotos(api, {
      chatId: -100200n,
      threadId: null,
      photos: makePhotos(11),
    });

    expect(result.ok).toBe(false);
    expect(api.sendMediaGroup).toHaveBeenCalledTimes(1);
    expect(api.sendPhoto).not.toHaveBeenCalled();
    // Every photo failed: the sent chunk plus the never-attempted remainder.
    expect(result.failedPhotos).toHaveLength(11);
    expect(result.failure).toMatchObject({
      code: 400,
      transient: false,
      migrateToChatId: -1002222333444n,
    });
    // Only the first chunk was ever opened; its temp files were released.
    expect(disposeSpies).toHaveLength(10);
    for (const dispose of disposeSpies) {
      expect(dispose).toHaveBeenCalledOnce();
    }
  });

  it("keeps sending later chunks on non-migrate failures and surfaces the first failure", async () => {
    const api = {
      sendMessage: vi.fn(),
      sendPhoto: vi.fn(() => Promise.resolve({ message_id: 2 })),
      sendMediaGroup: vi.fn(() => Promise.reject(new Error("telegram down"))),
    } as unknown as MockApi;

    vi.useFakeTimers();
    const pending = sendTelegramPhotos(api, {
      chatId: 100n,
      threadId: null,
      photos: makePhotos(11),
    });
    await vi.runAllTimersAsync();
    const result = await pending;

    expect(result.ok).toBe(false);
    expect(api.sendMediaGroup).toHaveBeenCalledTimes(1);
    expect(api.sendPhoto).toHaveBeenCalledTimes(1);
    expect(result.failedPhotos).toHaveLength(10);
    expect(result.failure).toMatchObject({
      code: null,
      description: "telegram down",
      migrateToChatId: null,
    });
  });
});
