import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isHostedMode } from "../hostedMode.js";
import {
  findAliasByLocalPart,
  findAliasByLocalPartAndDomainId,
  listAliasesByOriginalAddress,
} from "../db/repos/aliases.js";
import { findInboundDomainByDomain } from "../db/repos/inboundDomains.js";
import type { EmailAddress } from "../db/schema.js";
import type * as schema from "../db/schema.js";

type Db = NodePgDatabase<typeof schema>;

export interface InboundAliasLookup {
  localPart: string;
  recipientDomain?: string | null;
}

/**
 * The alias an inbound address routes to, matched case-insensitively: alias
 * names and domains are stored lowercase, while the Worker passes on the
 * local part as the sender typed it.
 */
export async function findAliasForInbound(
  db: Db,
  input: InboundAliasLookup,
): Promise<EmailAddress | null> {
  const localPart = input.localPart.trim().toLowerCase();
  if (!isHostedMode()) {
    return findAliasByLocalPart(db, localPart);
  }

  const recipientDomain = input.recipientDomain?.trim().toLowerCase();
  if (!recipientDomain) return null;

  const domain = await findInboundDomainByDomain(db, recipientDomain);
  if (!domain || domain.status !== "active") return null;

  return findAliasByLocalPartAndDomainId(db, localPart, domain.id);
}

/**
 * The alias that had an inbound address at `at`, matched as above but whatever
 * became of the alias or its domain since. Null when no alias is known to have
 * had it then.
 */
export async function findAliasForInboundAt(
  db: Db,
  input: InboundAliasLookup,
  at: Date,
): Promise<EmailAddress | null> {
  const localPart = input.localPart.trim().toLowerCase();
  const domain = isHostedMode() ? (input.recipientDomain?.trim().toLowerCase() ?? "") : null;
  const aliases = await listAliasesByOriginalAddress(db, localPart, domain);

  // One alias has an address at a time, so the newest one from before `at` had
  // it, unless it was deleted by then. A deleted alias's last update is no
  // earlier than its deletion.
  const holder = aliases.find((alias) => alias.createdAt < at);
  if (!holder || (holder.status === "deleted" && holder.updatedAt < at)) return null;
  return holder;
}
