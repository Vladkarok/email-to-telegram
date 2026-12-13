import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { eq } from "drizzle-orm";
import { inboundDomains, type InboundDomain, type NewInboundDomain } from "../schema.js";
import type * as schema from "../schema.js";

type Db = NodePgDatabase<typeof schema>;

export async function createInboundDomain(
  db: Db,
  data: Pick<NewInboundDomain, "domain" | "kind"> &
    Partial<Pick<NewInboundDomain, "userId" | "status" | "verificationToken" | "verifiedAt">>,
): Promise<InboundDomain> {
  const [domain] = await db
    .insert(inboundDomains)
    .values({ ...data, domain: data.domain.toLowerCase() })
    .returning();
  if (!domain) throw new Error("createInboundDomain: no row returned");
  return domain;
}

/**
 * The hosted shared domain cannot be used: it exists with another kind or
 * status, or no row came back. Alias creation answers this with its own reply.
 */
export class SharedInboundDomainUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SharedInboundDomainUnavailableError";
  }
}

export async function ensureSharedInboundDomain(db: Db, domain: string): Promise<InboundDomain> {
  const normalizedDomain = domain.toLowerCase();
  const existing = await findInboundDomainByDomain(db, normalizedDomain);
  if (existing) {
    if (existing.kind !== "shared" || existing.status !== "active") {
      throw new SharedInboundDomainUnavailableError(
        "ensureSharedInboundDomain: hosted shared domain is not active",
      );
    }
    return existing;
  }

  const [created] = await db
    .insert(inboundDomains)
    .values({ domain: normalizedDomain, kind: "shared", status: "active" })
    .onConflictDoNothing({ target: inboundDomains.domain })
    .returning();
  if (created) return created;

  const raced = await findInboundDomainByDomain(db, normalizedDomain);
  if (!raced)
    throw new SharedInboundDomainUnavailableError("ensureSharedInboundDomain: no row returned");
  if (raced.kind !== "shared" || raced.status !== "active") {
    throw new SharedInboundDomainUnavailableError(
      "ensureSharedInboundDomain: hosted shared domain is not active",
    );
  }
  return raced;
}

export async function findInboundDomainByDomain(
  db: Db,
  domain: string,
): Promise<InboundDomain | null> {
  const [row] = await db
    .select()
    .from(inboundDomains)
    .where(eq(inboundDomains.domain, domain.toLowerCase()));
  return row ?? null;
}
