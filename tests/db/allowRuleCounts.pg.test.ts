/**
 * countAllowRulesByAliasIds against a real Postgres (TEST_DATABASE_URL, see
 * tests/helpers/pgTestDb.ts): one grouped query, aliases without rules absent.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "../../src/db/schema.js";
import { createPgTestDatabase, hasTestDatabase, type PgTestDatabase } from "../helpers/pgTestDb.js";
import { countAllowRulesByAliasIds } from "../../src/db/repos/allowRules.js";

const USER = 9101n;
const CHAT = -9102n;

describe.skipIf(!hasTestDatabase)("countAllowRulesByAliasIds (postgres)", () => {
  let testDb: PgTestDatabase;
  const ids: string[] = [];

  beforeAll(async () => {
    testDb = await createPgTestDatabase();
    await testDb.migrate();
    await testDb.db.insert(schema.users).values({ id: USER, isAllowed: true, locale: "en" });
    await testDb.db.insert(schema.chats).values({ id: CHAT, title: "Chat", type: "supergroup" });
    for (const name of ["none", "one", "two"]) {
      const [alias] = await testDb.db
        .insert(schema.emailAddresses)
        .values({
          localPart: name,
          fullAddress: `${name}@mail.example.com`,
          chatId: CHAT,
          createdBy: USER,
          status: "active",
        })
        .returning();
      ids.push(alias.id);
    }
    await testDb.db.insert(schema.allowRules).values([
      { emailAddressId: ids[1], matchType: "domain", matchValue: "a.com" },
      { emailAddressId: ids[2], matchType: "domain", matchValue: "b.com" },
      { emailAddressId: ids[2], matchType: "exact_email", matchValue: "x@c.com" },
    ]);
  });

  afterAll(async () => {
    await testDb.drop();
  });

  it("counts rules per alias and omits aliases with none", async () => {
    const counts = await countAllowRulesByAliasIds(testDb.db, ids);
    expect(counts.get(ids[0])).toBeUndefined();
    expect(counts.get(ids[1])).toBe(1);
    expect(counts.get(ids[2])).toBe(2);
  });

  it("returns an empty map for no ids", async () => {
    expect((await countAllowRulesByAliasIds(testDb.db, [])).size).toBe(0);
  });
});
