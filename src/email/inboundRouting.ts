import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isHostedMode } from "../hostedMode.js";
import { findAliasByLocalPart, findAliasByLocalPartAndDomainId } from "../db/repos/aliases.js";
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
