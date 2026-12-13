import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq, and, count, ne, inArray } from "drizzle-orm";
import { allowRules, emailAddresses, type AllowRule, type NewAllowRule } from "../schema.js";
import type * as schema from "../schema.js";

type Db = NodePgDatabase<typeof schema>;

export type AllowMatchType = "exact_email" | "domain";

export async function addAllowRule(
  db: Db,
  data: Pick<NewAllowRule, "emailAddressId" | "matchType" | "matchValue">,
): Promise<AllowRule> {
  const [rule] = await db.insert(allowRules).values(data).returning();
  if (!rule) throw new Error("addAllowRule: no row returned");
  return rule;
}

export async function findAllowRuleByMatch(
  db: Db,
  data: Pick<NewAllowRule, "emailAddressId" | "matchType" | "matchValue">,
): Promise<AllowRule | null> {
  const [rule] = await db
    .select()
    .from(allowRules)
    .where(
      and(
        eq(allowRules.emailAddressId, data.emailAddressId),
        eq(allowRules.matchType, data.matchType),
        eq(allowRules.matchValue, data.matchValue),
      ),
    )
    .limit(1);
  return rule ?? null;
}

/** Deletes the alias's rules with this value; returns how many went. */
export async function removeAllowRule(
  db: Db,
  data: Pick<NewAllowRule, "emailAddressId" | "matchValue">,
): Promise<number> {
  const removed = await db
    .delete(allowRules)
    .where(
      and(
        eq(allowRules.emailAddressId, data.emailAddressId),
        eq(allowRules.matchValue, data.matchValue),
      ),
    )
    .returning({ id: allowRules.id });
  return removed.length;
}

/** Deletes one allow rule by its primary key; returns whether a row went. */
export async function removeAllowRuleById(db: Db, id: string): Promise<boolean> {
  const removed = await db
    .delete(allowRules)
    .where(eq(allowRules.id, id))
    .returning({ id: allowRules.id });
  return removed.length > 0;
}

export async function findAllowRuleById(db: Db, id: string): Promise<AllowRule | null> {
  const [rule] = await db.select().from(allowRules).where(eq(allowRules.id, id)).limit(1);
  return rule ?? null;
}

export async function listAllowRules(db: Db, emailAddressId: string): Promise<AllowRule[]> {
  return db.select().from(allowRules).where(eq(allowRules.emailAddressId, emailAddressId));
}

export async function countAllowRulesByUser(db: Db, userId: bigint): Promise<number> {
  const [row] = await db
    .select({ count: count() })
    .from(allowRules)
    .innerJoin(emailAddresses, eq(emailAddresses.id, allowRules.emailAddressId))
    .where(and(eq(emailAddresses.createdBy, userId), ne(emailAddresses.status, "deleted")));
  return row?.count ?? 0;
}

export async function checkPreflightAllowRules(db: Db, emailAddressId: string): Promise<boolean> {
  const rules = await listAllowRules(db, emailAddressId);
  return rules.length > 0;
}

/**
 * Allow-rule counts for several aliases in one grouped query. Aliases with no
 * rules are absent from the map, so callers should treat a missing id as 0.
 */
export async function countAllowRulesByAliasIds(
  db: Db,
  emailAddressIds: string[],
): Promise<Map<string, number>> {
  if (emailAddressIds.length === 0) return new Map();
  const rows = await db
    .select({ emailAddressId: allowRules.emailAddressId, count: count() })
    .from(allowRules)
    .where(inArray(allowRules.emailAddressId, emailAddressIds))
    .groupBy(allowRules.emailAddressId);
  return new Map(rows.map((r) => [r.emailAddressId, r.count]));
}
