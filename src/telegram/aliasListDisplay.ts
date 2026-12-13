/**
 * How an alias shows in a list: the alias menu's list and /listemail share
 * these, so the two lists never disagree on an icon, a button or who sees
 * which alias.
 */
import type { Api } from "grammy";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import type { EmailAddress } from "../db/schema.js";
import { canManageAlias } from "./authorization.js";

type Db = NodePgDatabase<typeof schema>;

/** ✅ delivering, ⚠️ active with no allow rule (rejects all mail), ⏸ paused, 🗑 deleted. */
export function aliasStatusIcon(status: string, ruleCount: number): string {
  if (status === "active") return ruleCount === 0 ? "⚠️" : "✅";
  if (status === "paused") return "⏸";
  return "🗑";
}

/** A list button: the status icon, then the label if set, otherwise the local part. */
export function aliasButtonLabel(
  alias: Pick<EmailAddress, "status" | "label" | "localPart">,
  ruleCount: number,
): string {
  return `${aliasStatusIcon(alias.status, ruleCount)} ${alias.label || alias.localPart}`;
}

/** The aliases `userId` may manage, in their order. */
export async function filterVisibleAliases(
  db: Db,
  api: Api,
  userId: number,
  aliases: EmailAddress[],
): Promise<EmailAddress[]> {
  const allowed = await Promise.all(
    aliases.map((alias) => canManageAlias(db, api, userId, alias.id)),
  );
  return aliases.filter((_, i) => allowed[i]);
}
