import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { Api } from "grammy";

vi.mock("../../../src/utils/logger.js", () => ({
  getLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// The query itself is covered on Postgres in tests/db/deliveryLogLifecycle.pg.test.ts.
const mockCountLost = vi.hoisted(() => vi.fn());
vi.mock("../../../src/db/repos/deliveryLogs.js", () => ({
  countRecentlyLostDeliveries: (...args: unknown[]): unknown => mockCountLost(...args),
}));

const mockWriteFile = vi.hoisted(() => vi.fn());
vi.mock("fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("fs/promises")>();
  mockWriteFile.mockImplementation(actual.writeFile);
  return { ...actual, writeFile: (...args: unknown[]): unknown => mockWriteFile(...args) };
});

const { runUptimeCheck, noteBackupResult, resetUptimeAlertStateForTests, healthchecksFailUrl } =
  await import("../../../src/utils/uptime.js");
const { notePreflightAuth, noteRawInboundOutcome, resetInboundHealthForTests } =
  await import("../../../src/observability/inboundHealth.js");

const { noteAttachmentsLost, resetAttachmentHealthForTests } =
  await import("../../../src/observability/attachmentHealth.js");

function makeDb(healthy: boolean) {
  return {
    execute: healthy
      ? vi.fn().mockResolvedValue([])
      : vi.fn().mockRejectedValue(new Error("DB down")),
  } as unknown as Parameters<typeof runUptimeCheck>[0];
}

function makeApi(): {
  api: Api;
  sendMessage: ReturnType<typeof vi.fn>;
  getMe: ReturnType<typeof vi.fn>;
} {
  const sendMessage = vi.fn().mockResolvedValue({});
  const getMe = vi.fn().mockResolvedValue({ id: 1, is_bot: true, first_name: "Bot" });
  return { api: { sendMessage, getMe } as unknown as Api, sendMessage, getMe };
}

const NO_ALERT = { healthchecksUrl: undefined, alertChatId: undefined };
const ALERTING = { healthchecksUrl: undefined, alertChatId: 999n };
const ANY_SIGNAL: unknown = expect.any(AbortSignal);

/** The alert threshold is 2 consecutive failures, so most cases need two runs. */
async function runTwice(...args: Parameters<typeof runUptimeCheck>) {
  await runUptimeCheck(...args);
  await runUptimeCheck(...args);
}

function alertTexts(sendMessage: ReturnType<typeof vi.fn>): string[] {
  return sendMessage.mock.calls.map((call) => (call as [number, string])[1]);
}

describe("runUptimeCheck", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    resetInboundHealthForTests();
    resetAttachmentHealthForTests();
    resetUptimeAlertStateForTests();
    mockCountLost.mockReset();
    mockCountLost.mockResolvedValue(0);
  });

  it("alerts on inbound while the preflight signature fails, and recovers on a valid one", async () => {
    const { api, sendMessage } = makeApi();
    notePreflightAuth(false);
    await runTwice(makeDb(true), api, ALERTING);
    expect(alertTexts(sendMessage)).toEqual([expect.stringContaining("failed (inbound)")]);

    notePreflightAuth(true);
    await runUptimeCheck(makeDb(true), api, ALERTING);
    expect(alertTexts(sendMessage)[1]).toContain("recovered (inbound)");
  });

  it("alerts on inbound stall when the worker contract is failing with no accepts", async () => {
    const db = makeDb(true);
    const { api, sendMessage } = makeApi();
    noteRawInboundOutcome("rejected", "unsupported_signature_version");

    await runTwice(db, api, ALERTING);

    expect(sendMessage).toHaveBeenCalledWith(
      999,
      expect.stringContaining("inbound"),
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("does not alert on inbound when mail is flowing despite the app being otherwise healthy", async () => {
    const db = makeDb(true);
    const { api, sendMessage } = makeApi();
    noteRawInboundOutcome("accepted", "accepted");

    await runTwice(db, api, ALERTING);

    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does not send alert when DB is healthy", async () => {
    const db = makeDb(true);
    const { api, sendMessage } = makeApi();
    await runUptimeCheck(db, api, NO_ALERT);
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("sends Telegram alert when DB is down and alertChatId is set", async () => {
    const db = makeDb(false);
    const { api, sendMessage } = makeApi();
    await runTwice(db, api, ALERTING);
    expect(sendMessage).toHaveBeenCalledWith(
      999,
      expect.stringContaining("db"),
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("does not throw when DB is down and api is null", async () => {
    const db = makeDb(false);
    await expect(runUptimeCheck(db, null, NO_ALERT)).resolves.not.toThrow();
  });

  it("does not throw when DB is down and alertChatId is not set", async () => {
    const db = makeDb(false);
    const { api, sendMessage } = makeApi();
    await expect(runTwice(db, api, NO_ALERT)).resolves.not.toThrow();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("pings the configured healthchecks URL when all probes are healthy", async () => {
    const db = makeDb(true);
    const { api, sendMessage } = makeApi();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal("fetch", fetchMock);

    await runUptimeCheck(db, api, {
      healthchecksUrl: "https://hc.example/ping",
      alertChatId: 999n,
    });

    expect(fetchMock).toHaveBeenCalledWith(
      "https://hc.example/ping",
      expect.objectContaining({ signal: ANY_SIGNAL }),
    );
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("does not throw when the healthchecks ping fails", async () => {
    const db = makeDb(true);
    const { api } = makeApi();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    await expect(
      runUptimeCheck(db, api, {
        healthchecksUrl: "https://hc.example/ping",
        alertChatId: undefined,
      }),
    ).resolves.not.toThrow();
  });

  it("reports disk probe failures through the alert channel", async () => {
    const db = makeDb(true);
    const { api, sendMessage } = makeApi();
    const config = {
      ...ALERTING,
      probeDirs: ["/definitely-missing-email-to-telegram-probe-dir"],
    };

    await runTwice(db, api, config);

    expect(sendMessage).toHaveBeenCalledWith(
      999,
      expect.stringContaining("disk"),
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("does not throw when sending the Telegram alert fails", async () => {
    const db = makeDb(false);
    const { api, sendMessage } = makeApi();
    sendMessage.mockRejectedValue(new Error("telegram down"));

    await expect(runTwice(db, api, ALERTING)).resolves.not.toThrow();
  });

  describe("silent failures", () => {
    const HOUR_MS = 60 * 60 * 1000;
    let dir: string;

    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "etg-uptime-"));
    });

    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    /** Alert texts after two runs, the alert threshold. */
    async function alertsFor(config: Partial<Parameters<typeof runUptimeCheck>[2]>) {
      const { api, sendMessage } = makeApi();
      await runTwice(makeDb(true), api, { ...ALERTING, ...config });
      return alertTexts(sendMessage);
    }

    it("probes the disk with a whole block and removes the file", async () => {
      mockWriteFile.mockClear();

      expect(await alertsFor({ probeDirs: [dir] })).toEqual([]);

      const [, data] = mockWriteFile.mock.calls[0] as [string, Buffer];
      expect(data).toHaveLength(4096);
      expect(await readdir(dir)).toEqual([]);
    });

    it("reports a full disk", async () => {
      const full = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
      mockWriteFile.mockRejectedValueOnce(full).mockRejectedValueOnce(full);

      expect(await alertsFor({ probeDirs: [dir] })).toEqual([
        expect.stringContaining("failed (disk)"),
      ]);
    });

    it("alerts on three lost deliveries in the last hour, not on two", async () => {
      mockCountLost.mockResolvedValue(2);
      expect(await alertsFor({})).toEqual([]);

      mockCountLost.mockResolvedValue(3);
      expect(await alertsFor({})).toEqual([expect.stringContaining("failed (lost_mail)")]);

      const [, since, ignored] = mockCountLost.mock.calls[0] as [unknown, Date, unknown];
      expect(Math.abs(Date.now() - HOUR_MS - since.getTime())).toBeLessThan(5_000);
      expect(ignored).toBeNull();
    });

    it("alerts on three mails that lost photos in the last hour, not on two", async () => {
      mockCountLost.mockResolvedValue(2);
      noteAttachmentsLost("log-old", false, Date.now() - HOUR_MS - 1000);
      noteAttachmentsLost("log-1", false);
      noteAttachmentsLost("log-2", false);
      // The same mail again, now for a recipient-side reason: still one.
      noteAttachmentsLost("log-2", true);
      expect(await alertsFor({})).toEqual([]);

      noteAttachmentsLost("log-3", true);
      expect(await alertsFor({ ignoreRecipientSideLosses: true })).toEqual([]);
      expect(await alertsFor({})).toEqual([expect.stringContaining("failed (lost_mail)")]);
    });

    it("leaves out recipient-side losses when asked to", async () => {
      await alertsFor({ ignoreRecipientSideLosses: true });
      expect(mockCountLost.mock.calls[0][2]).toMatchObject({
        errorClasses: ["forbidden", "chat_not_found"],
      });
    });

    it("reports a failing loss query while the database answers", async () => {
      mockCountLost.mockRejectedValue(new Error("statement timeout"));
      expect(await alertsFor({})).toEqual([expect.stringContaining("failed (lost_mail)")]);
    });

    it("neither fails nor recovers lost mail while the database is down", async () => {
      const { api, sendMessage } = makeApi();
      mockCountLost.mockResolvedValue(5);
      await runTwice(makeDb(true), api, ALERTING);
      sendMessage.mockClear();
      mockCountLost.mockClear();

      await runTwice(makeDb(false), api, ALERTING);

      expect(mockCountLost).not.toHaveBeenCalled();
      expect(alertTexts(sendMessage)).toEqual([expect.stringContaining("failed (db)")]);
    });

    async function writePending(name: string, createdAt: string): Promise<void> {
      await mkdir(join(dir, "2026-12-01"), { recursive: true });
      await writeFile(
        join(dir, "2026-12-01", `${name}.eml.pending.json`),
        JSON.stringify({ rawEmailPath: `${name}.eml`, createdAt }),
      );
    }

    it("accepts a recent pending raw email and an empty or missing directory", async () => {
      expect(await alertsFor({ rawEmailDir: join(dir, "missing") })).toEqual([]);
      await writePending("recent", new Date(Date.now() - 50 * 60 * 1000).toISOString());
      expect(await alertsFor({ rawEmailDir: dir })).toEqual([]);
    });

    it.each([
      ["older than an hour", () => new Date(Date.now() - 61 * 60 * 1000).toISOString()],
      ["with an unreadable timestamp", () => "not a date"],
    ])("alerts on a pending raw email %s", async (_name, createdAt) => {
      await writePending("recent", new Date().toISOString());
      await writePending("old", createdAt());
      expect(await alertsFor({ rawEmailDir: dir })).toEqual([
        expect.stringContaining("failed (pending_mail)"),
      ]);
    });

    async function writeDump(name: string, ageMs: number): Promise<void> {
      const path = join(dir, name);
      await writeFile(path, "dump");
      const at = new Date(Date.now() - ageMs);
      await utimes(path, at, at);
    }

    it("accepts a fresh dump, encrypted or not", async () => {
      await writeDump("backup-2026-12-01.sql.gz", 100 * HOUR_MS);
      await writeDump("backup-2026-12-05.sql.gz.etg", 25 * HOUR_MS);
      expect(await alertsFor({ backupDir: dir })).toEqual([]);
    });

    it("alerts on a stale newest dump and does not count temp or metadata files", async () => {
      await writeDump("backup-2026-12-01.sql.gz", 27 * HOUR_MS);
      await writeDump("backup-2026-12-02.sql.gz.123-abc.tmp", 0);
      await writeDump("backup-2026-12-02.meta", 0);
      expect(await alertsFor({ backupDir: dir })).toEqual([
        expect.stringContaining("failed (backup)"),
      ]);
    });

    it("gives a new install without any dump time for its first night", async () => {
      expect(await alertsFor({ backupDir: dir })).toEqual([]);

      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 27 * HOUR_MS });
      try {
        expect(await alertsFor({ backupDir: dir })).toEqual([
          expect.stringContaining("failed (backup)"),
        ]);
      } finally {
        vi.useRealTimers();
      }
    });

    it("alerts on a failed run until a newer dump exists", async () => {
      await writeDump("backup-2026-12-01.sql.gz", 24 * HOUR_MS);
      noteBackupResult(false, Date.now() - HOUR_MS);
      expect(await alertsFor({ backupDir: dir })).toEqual([
        expect.stringContaining("failed (backup)"),
      ]);

      await writeDump("backup-2026-12-02.sql.gz", 0);
      const { api, sendMessage } = makeApi();
      await runUptimeCheck(makeDb(true), api, { ...ALERTING, backupDir: dir });
      expect(alertTexts(sendMessage)).toEqual([expect.stringContaining("recovered (backup)")]);
    });

    it("clears a failed run on the next success", async () => {
      await writeDump("backup-2026-12-01.sql.gz", 2 * HOUR_MS);
      noteBackupResult(false, Date.now() - HOUR_MS);
      noteBackupResult(true);
      expect(await alertsFor({ backupDir: dir })).toEqual([]);
    });

    it("alerts when the backup directory cannot be read", async () => {
      expect(await alertsFor({ backupDir: join(dir, "missing") })).toEqual([
        expect.stringContaining("failed (backup)"),
      ]);
    });
  });

  describe("alert debounce", () => {
    it("stays silent after a single failing check", async () => {
      const db = makeDb(false);
      const { api, sendMessage } = makeApi();

      await runUptimeCheck(db, api, ALERTING);

      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("alerts exactly once across a sustained outage", async () => {
      const db = makeDb(false);
      const { api, sendMessage } = makeApi();

      for (let i = 0; i < 5; i++) await runUptimeCheck(db, api, ALERTING);

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("resets the failure count when a dimension recovers between blips", async () => {
      const { api, sendMessage } = makeApi();

      await runUptimeCheck(makeDb(false), api, ALERTING);
      await runUptimeCheck(makeDb(true), api, ALERTING);
      await runUptimeCheck(makeDb(false), api, ALERTING);

      // Two failures, but not consecutive, so neither reached the threshold.
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("tracks dimensions independently", async () => {
      const { api, sendMessage } = makeApi();
      const withDisk = {
        ...ALERTING,
        probeDirs: ["/definitely-missing-email-to-telegram-probe-dir"],
      };

      // db fails once then recovers; disk fails throughout.
      await runUptimeCheck(makeDb(false), api, withDisk);
      await runUptimeCheck(makeDb(true), api, withDisk);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [, text] = sendMessage.mock.calls[0] as [number, string];
      expect(text).toContain("disk");
      expect(text).not.toContain("db");
    });
  });

  describe("healthchecks fail signal", () => {
    const HC = { healthchecksUrl: "https://hc.example/ping", alertChatId: undefined };

    function stubFetch() {
      const fetchMock = vi.fn().mockResolvedValue({ ok: true });
      vi.stubGlobal("fetch", fetchMock);
      return fetchMock;
    }

    it("sends nothing on a single failing check", async () => {
      const fetchMock = stubFetch();

      await runUptimeCheck(makeDb(false), null, HC);

      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("POSTs /fail naming the failing dimensions once the threshold is reached", async () => {
      const fetchMock = stubFetch();
      const config = { ...HC, probeDirs: ["/definitely-missing-email-to-telegram-probe-dir"] };

      await runTwice(makeDb(false), null, config);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://hc.example/ping/fail",
        expect.objectContaining({
          method: "POST",
          body: "health probe failed: db, disk",
          signal: ANY_SIGNAL,
        }),
      );
    });

    it("keeps signalling every run while the outage lasts", async () => {
      const fetchMock = stubFetch();

      for (let i = 0; i < 4; i++) await runUptimeCheck(makeDb(false), null, HC);

      expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it("signals even when the Telegram alert could not be delivered", async () => {
      const fetchMock = stubFetch();
      const { api, sendMessage } = makeApi();
      sendMessage.mockRejectedValue(new Error("telegram down"));

      await runTwice(makeDb(false), api, { ...HC, alertChatId: 999n });

      expect(fetchMock).toHaveBeenCalledWith(
        "https://hc.example/ping/fail",
        expect.objectContaining({ method: "POST" }),
      );
    });

    it("sends the success ping again after recovery", async () => {
      const fetchMock = stubFetch();

      await runTwice(makeDb(false), null, HC);
      fetchMock.mockClear();
      await runUptimeCheck(makeDb(true), null, HC);

      expect(fetchMock).toHaveBeenCalledWith("https://hc.example/ping", expect.anything());
    });

    it("does not throw when the fail signal request errors", async () => {
      vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

      await expect(runTwice(makeDb(false), null, HC)).resolves.not.toThrow();
    });

    it.each([
      ["https://hc-ping.com/abc-uuid", "https://hc-ping.com/abc-uuid/fail"],
      ["https://hc-ping.com/abc-uuid/", "https://hc-ping.com/abc-uuid/fail"],
      ["https://hc-ping.com/pingkey/my-slug", "https://hc-ping.com/pingkey/my-slug/fail"],
      [
        "https://hc-ping.com/pingkey/my-slug?create=1",
        "https://hc-ping.com/pingkey/my-slug/fail?create=1",
      ],
    ])("joins %s to %s", (input, expected) => {
      expect(healthchecksFailUrl(input)).toBe(expected);
    });
  });

  describe("recovery notice", () => {
    it("announces recovery for a dimension that was alerted", async () => {
      const { api, sendMessage } = makeApi();

      await runTwice(makeDb(false), api, ALERTING);
      sendMessage.mockClear();
      await runUptimeCheck(makeDb(true), api, ALERTING);

      expect(sendMessage).toHaveBeenCalledTimes(1);
      const [, text] = sendMessage.mock.calls[0] as [number, string];
      expect(text).toContain("recovered");
      expect(text).toContain("db");
    });

    it("stays silent when a dimension recovers without ever alerting", async () => {
      const { api, sendMessage } = makeApi();

      await runUptimeCheck(makeDb(false), api, ALERTING);
      await runUptimeCheck(makeDb(true), api, ALERTING);

      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("does not repeat the recovery notice on later healthy checks", async () => {
      const { api, sendMessage } = makeApi();

      await runTwice(makeDb(false), api, ALERTING);
      sendMessage.mockClear();
      await runUptimeCheck(makeDb(true), api, ALERTING);
      await runUptimeCheck(makeDb(true), api, ALERTING);

      expect(sendMessage).toHaveBeenCalledTimes(1);
    });

    it("retries the recovery notice when the all-clear failed to send", async () => {
      const { api, sendMessage } = makeApi();

      await runTwice(makeDb(false), api, ALERTING);
      sendMessage.mockClear();
      sendMessage.mockRejectedValueOnce(new Error("telegram down"));

      await runUptimeCheck(makeDb(true), api, ALERTING);
      await runUptimeCheck(makeDb(true), api, ALERTING);

      expect(sendMessage).toHaveBeenCalledTimes(2);
      const [, text] = sendMessage.mock.calls[1] as [number, string];
      expect(text).toContain("recovered");
    });

    it("still alerts if the dimension fails again before the all-clear was delivered", async () => {
      const { api, sendMessage } = makeApi();

      // Alert lands, then the recovery notice fails to send. A subsequent
      // outage must not be suppressed by the stale alert bookkeeping.
      sendMessage.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error("telegram down"));

      await runTwice(makeDb(false), api, ALERTING);
      await runUptimeCheck(makeDb(true), api, ALERTING);
      sendMessage.mockClear();
      await runTwice(makeDb(false), api, ALERTING);

      const texts = sendMessage.mock.calls.map((call) => (call as [number, string])[1]);
      expect(texts.some((text) => text.includes("health probe failed"))).toBe(true);
    });
  });

  describe("failed alert delivery", () => {
    it("retries the alert on the next check when the send failed", async () => {
      const db = makeDb(false);
      const { api, sendMessage } = makeApi();
      sendMessage.mockRejectedValueOnce(new Error("telegram down"));

      // Reaches the threshold on run 2, where the send fails; run 3 must retry
      // rather than treat the outage as already reported.
      await runUptimeCheck(db, api, ALERTING);
      await runUptimeCheck(db, api, ALERTING);
      await runUptimeCheck(db, api, ALERTING);

      expect(sendMessage).toHaveBeenCalledTimes(2);
    });
  });

  describe("telegram probe retry", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("treats a single transient getMe failure as healthy", async () => {
      const db = makeDb(true);
      const { api, sendMessage, getMe } = makeApi();
      getMe.mockRejectedValueOnce(new Error("502: Bad Gateway"));

      const first = runUptimeCheck(db, api, ALERTING);
      await vi.advanceTimersByTimeAsync(2000);
      await first;

      const second = runUptimeCheck(db, api, ALERTING);
      await vi.advanceTimersByTimeAsync(2000);
      await second;

      expect(getMe).toHaveBeenCalledTimes(3);
      expect(sendMessage).not.toHaveBeenCalled();
    });

    it("reports telegram as down when every attempt fails", async () => {
      const db = makeDb(true);
      const { api, sendMessage, getMe } = makeApi();
      getMe.mockRejectedValue(new Error("502: Bad Gateway"));

      for (let i = 0; i < 2; i++) {
        const run = runUptimeCheck(db, api, ALERTING);
        await vi.advanceTimersByTimeAsync(2000);
        await run;
      }

      expect(sendMessage).toHaveBeenCalledWith(
        999,
        expect.stringContaining("telegram"),
        expect.objectContaining({ parse_mode: "HTML" }),
      );
    });
  });
});
