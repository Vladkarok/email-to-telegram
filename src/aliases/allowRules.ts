/**
 * Adding and removing an alias's allow rules: the rules every caller shares,
 * with no Telegram in sight. The `/allow add` command, the quick-add buttons,
 * the pending text reply and the activation button all end in
 * `insertAllowRule`; each caller keeps its own transaction and locks (see
 * Appendix A3 of the 2026-11-21 deepen-delivery-and-admission contract).
 * `/allow remove` uses `removeAllowRuleFromAlias` to match by normalized
 * value, while the rules menu's delete button removes a specific row by
 * primary key via `removeAllowRuleById`.
 */
import { eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import { emailAddresses, type EmailAddress } from "../db/schema.js";
import { closeFirstMailWindow } from "../db/repos/aliasActivation.js";
import { addAllowRule, findAllowRuleByMatch, removeAllowRule } from "../db/repos/allowRules.js";
import { checkAllowRuleCreateLimit, type LimitResult } from "../billing/limits.js";
import type { ParsedAllowValue } from "../telegram/allowValue.js";

type Db = NodePgDatabase<typeof schema>;

/** The alias state a caller authorized against; see `insertAllowRule`. */
export interface ExpectedAliasSnapshot {
  chatId: bigint;
  routingVersion: number;
}

export type AllowRuleInsertResult =
  | { kind: "added" }
  | { kind: "duplicate" }
  | { kind: "limit"; limit: Exclude<LimitResult, { ok: true }> }
  | { kind: "stale" };

/**
 * Adds one allow rule: duplicate check, plan limit, insert. Runs on the
 * caller's handle, so the caller decides the transaction and the locks (the
 * owner's lock). With `expected`, the alias row is
 * locked first (`FOR UPDATE`) and nothing is written unless the alias is
 * still active, owned by `ownerId`, and on that chat and routing version.
 *
 * Naming a sender ends the wait for a first mail ("Accept the first mail"), so
 * no other sender gets in. `keepFirstMailWindow` is for the rule offered under
 * a first mail: a window open by then waits for the next one.
 */
export async function insertAllowRule(
  tx: Db,
  input: {
    aliasId: string;
    ownerId: bigint;
    rule: ParsedAllowValue;
    expected?: ExpectedAliasSnapshot;
    keepFirstMailWindow?: boolean;
  },
): Promise<AllowRuleInsertResult> {
  if (input.expected) {
    const [current] = await tx
      .select({
        status: emailAddresses.status,
        createdBy: emailAddresses.createdBy,
        chatId: emailAddresses.chatId,
        routingVersion: emailAddresses.routingVersion,
      })
      .from(emailAddresses)
      .where(eq(emailAddresses.id, input.aliasId))
      .for("update");
    if (
      !current ||
      current.status !== "active" ||
      current.createdBy !== input.ownerId ||
      current.chatId !== input.expected.chatId ||
      current.routingVersion !== input.expected.routingVersion
    ) {
      return { kind: "stale" };
    }
  }

  const match = {
    emailAddressId: input.aliasId,
    matchType: input.rule.matchType,
    matchValue: input.rule.normalized,
  };
  if (await findAllowRuleByMatch(tx, match)) {
    if (!input.keepFirstMailWindow) await closeFirstMailWindow(tx, input.aliasId);
    return { kind: "duplicate" };
  }

  const limit = await checkAllowRuleCreateLimit(tx, input.ownerId);
  if (!limit.ok) return { kind: "limit", limit };

  await addAllowRule(tx, match);
  if (!input.keepFirstMailWindow) await closeFirstMailWindow(tx, input.aliasId);
  return { kind: "added" };
}

/** Undoes the rules saved before the one the plan's limit refused. */
class AllowRulesRefused extends Error {
  constructor(readonly refusal: Exclude<AllowRuleInsertResult, { kind: "added" | "duplicate" }>) {
    super(refusal.kind);
  }
}

/**
 * Adds all of `rules` or none: `insertAllowRule` for each, in one transaction
 * under the owner's lock, which the inbound queue takes too, in every mode. So
 * no mail gets in between the new rule and the end of the wait for a first
 * mail, and a refusal leaves that wait as it was. `duplicate` when the alias
 * had them all; never `stale`, there is no snapshot check.
 */
export async function addAllowRulesForOwner(
  db: Db,
  alias: Pick<EmailAddress, "id" | "createdBy">,
  rules: ParsedAllowValue[],
): Promise<AllowRuleInsertResult> {
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(${alias.createdBy})`);
      let result: AllowRuleInsertResult = { kind: "duplicate" };
      for (const rule of rules) {
        const one = await insertAllowRule(tx, {
          aliasId: alias.id,
          ownerId: alias.createdBy,
          rule,
        });
        if (one.kind === "limit" || one.kind === "stale") throw new AllowRulesRefused(one);
        if (one.kind === "added") result = one;
      }
      return result;
    });
  } catch (err) {
    if (err instanceof AllowRulesRefused) return err.refusal;
    throw err;
  }
}

/** The ordinary add of one rule (`/allow add`, quick-add, text reply). */
export async function addAllowRuleForOwner(
  db: Db,
  alias: Pick<EmailAddress, "id" | "createdBy">,
  rule: ParsedAllowValue,
): Promise<AllowRuleInsertResult> {
  return addAllowRulesForOwner(db, alias, [rule]);
}

export type AllowRuleRemoveResult = { kind: "removed" } | { kind: "not_found" };

/**
 * Removes the alias's rule for `value`, matched as stored (trimmed and
 * lowercased, as every add stores it). `not_found` when no rule matched.
 */
export async function removeAllowRuleFromAlias(
  db: Db,
  aliasId: string,
  value: string,
): Promise<AllowRuleRemoveResult> {
  const removed = await removeAllowRule(db, {
    emailAddressId: aliasId,
    matchValue: value.trim().toLowerCase(),
  });
  return removed > 0 ? { kind: "removed" } : { kind: "not_found" };
}
