import { describe, it, expect } from "vitest";
import { getTableConfig } from "drizzle-orm/pg-core";
import { aliasMoveEvents, emailAddresses } from "../../../../src/db/schema.js";

describe("alias_move_events schema invariants", () => {
  const table = getTableConfig(aliasMoveEvents);
  const columns = new Map(table.columns.map((c) => [c.name, c]));

  it("has NO foreign keys — the audit must outlive alias and user rows", () => {
    // Contract (cycle-3 finding): a hard delete via tombstone purge must not
    // cascade away the audit, and ownership must stay traceable afterwards.
    expect(table.foreignKeys).toHaveLength(0);
  });

  it("allows a null actor (migration events and GDPR anonymisation)", () => {
    expect(columns.get("actor_id")?.notNull).toBe(false);
  });
});

describe("email_addresses.routing_version", () => {
  const columns = new Map(getTableConfig(emailAddresses).columns.map((c) => [c.name, c]));

  it("is NOT NULL with default 0 so CAS mutations never silently no-op", () => {
    expect(columns.get("routing_version")?.notNull).toBe(true);
    expect(columns.get("routing_version")?.default).toBe(0);
  });
});
