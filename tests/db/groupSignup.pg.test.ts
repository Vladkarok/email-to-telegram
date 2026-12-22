/**
 * Who gets a hosted account from a group, through the whole bot and a real
 * Postgres (TEST_DATABASE_URL, see tests/helpers/pgTestDb.ts).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Bot } from "grammy";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import { FakeBotApi, FAKE_BOT_INFO } from "../helpers/fakeBotApi.js";
import { hostedOnboardingAttempts, users } from "../../src/db/schema.js";
import { getMessages } from "../../src/i18n/index.js";
import { createLogger, setLogger } from "../../src/utils/logger.js";

let testDb: PgTestDatabase;
vi.mock("../../src/db/client.js", () => ({ getDb: () => testDb.db }));
vi.mock("../../src/config.js", () => ({
  getConfig: () => ({ appMode: "hosted", billingProvider: "none" }),
}));

const { createBot } = await import("../../src/telegram/bot.js");

setLogger(createLogger("silent"));

const GROUP = { id: -1001234567890, type: "supergroup", title: "Team" };

describe.skipIf(!hasTestDatabase)("hosted signup from a group", () => {
  let api: FakeBotApi;
  let bot: Bot;

  beforeAll(async () => {
    testDb = await createPgTestDatabase();
    await testDb.migrate();
    api = new FakeBotApi();
    bot = createBot("123:test", { client: api.client });
    bot.botInfo = FAKE_BOT_INFO;
  }, 60_000);

  afterAll(async () => {
    await testDb.drop();
  });

  async function send(fromId: number, text: string, chat: object = GROUP): Promise<void> {
    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 5,
        date: Math.floor(Date.now() / 1000),
        chat,
        from: { id: fromId, is_bot: false, first_name: "Member" },
        text,
        ...(text.startsWith("/")
          ? { entities: [{ type: "bot_command", offset: 0, length: text.length }] }
          : {}),
      },
    } as never);
  }

  async function stored(): Promise<{ userIds: bigint[]; signups: number }> {
    const rows = await testDb.db.select({ id: users.id }).from(users);
    const buckets = await testDb.db.select().from(hostedOnboardingAttempts);
    const global = buckets.find((bucket) => bucket.bucketType === "global");
    return { userIds: rows.map((row) => row.id), signups: global?.attempts ?? 0 };
  }

  it("creates accounts for people who use the bot, not for people who chat", async () => {
    await send(501, "good morning");
    await send(502, "/roll");
    expect(await stored()).toEqual({ userIds: [], signups: 0 });
    expect(api.calls).toEqual([]);

    await send(503, "/help");
    expect(await stored()).toEqual({ userIds: [503n], signups: 1 });
    expect(api.callsTo("sendMessage")).toHaveLength(1);

    await send(504, "hello?", { id: 504, type: "private", first_name: "Member" });
    expect(await stored()).toEqual({ userIds: [503n, 504n], signups: 2 });
    expect(api.callsTo("sendMessage").at(-1)?.payload["text"]).toBe(
      getMessages("en").freeText.hint,
    );
  });
});
