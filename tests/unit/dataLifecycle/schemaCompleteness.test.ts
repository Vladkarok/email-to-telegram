import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { is } from "drizzle-orm";
import { PgTable, getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "../../../src/db/schema.js";

/**
 * GDPR guard: every table in the schema is classified here, and the
 * classification is checked against what `deleteUser.ts` and `exportUser.ts`
 * actually do. A new table fails this test until it is classified, and a new
 * user-linked table cannot be waved through as exempt.
 *
 * Erasure is either an explicit `tx.delete(<table>)` in deleteUser.ts or an
 * `ON DELETE CASCADE` foreign key to a table that is itself erased.
 */

type Erasure = { via: "explicit" } | { via: "cascade"; parent: string };

type Classification =
  | {
      kind: "user_data_deleted_and_exported";
      erasure: Erasure;
      /** Set when the export reads the table through a repo helper. */
      exportedVia?: { fn: string; repo: string };
    }
  | { kind: "user_data_deleted_only"; erasure: Erasure; rationale: string }
  | { kind: "exempt_non_user_or_global"; rationale: string };

const MANIFEST: Record<string, Classification> = {
  users: { kind: "user_data_deleted_and_exported", erasure: { via: "explicit" } },
  chats: {
    kind: "user_data_deleted_and_exported",
    // Only the user's private DM chat is deleted; group chats are shared.
    erasure: { via: "explicit" },
  },
  email_addresses: { kind: "user_data_deleted_and_exported", erasure: { via: "explicit" } },
  delivery_logs: { kind: "user_data_deleted_and_exported", erasure: { via: "explicit" } },
  alias_move_events: { kind: "user_data_deleted_and_exported", erasure: { via: "explicit" } },
  inbound_domains: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "users" },
  },
  allow_rules: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "email_addresses" },
  },
  delivery_attempts: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "delivery_logs" },
  },
  attachments: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "delivery_logs" },
  },
  user_storage_usage: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "users" },
  },
  user_usage_months: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "users" },
  },
  manual_billing_events: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "users" },
  },
  alias_activation: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "email_addresses" },
    exportedVia: { fn: "listAliasActivationForOwner", repo: "aliasActivation" },
  },
  sender_rejection_notices: {
    kind: "user_data_deleted_and_exported",
    erasure: { via: "cascade", parent: "users" },
    exportedVia: { fn: "listSenderRejectionNoticesForUser", repo: "aliasActivation" },
  },
  delivery_view_links: {
    kind: "user_data_deleted_only",
    erasure: { via: "cascade", parent: "delivery_logs" },
    rationale: "Short-lived view tokens; the delivery log they open is exported.",
  },
  attachment_links: {
    kind: "user_data_deleted_only",
    erasure: { via: "cascade", parent: "attachments" },
    rationale: "Short-lived download tokens; the attachment they open is exported.",
  },
  user_quota_notifications: {
    kind: "user_data_deleted_only",
    erasure: { via: "cascade", parent: "users" },
    rationale: "Dedupe markers for quota warnings, derived from the exported usage months.",
  },
  billing_webhook_events: {
    kind: "exempt_non_user_or_global",
    rationale: "Legacy provider event-id dedupe ledger: event id and type only, no user key.",
  },
  hosted_inbound_blocks: {
    kind: "exempt_non_user_or_global",
    rationale: "Operator-maintained global inbound blocklist, not keyed to any user.",
  },
  hosted_onboarding_attempts: {
    kind: "exempt_non_user_or_global",
    rationale:
      "Abuse-prevention rate-limit counters (bucket key may be a Telegram id, no content); " +
      "kept so erasure cannot reset the onboarding throttle.",
  },
  worker_request_nonces: {
    kind: "exempt_non_user_or_global",
    rationale: "Replay-protection nonces for Worker requests: signature hashes only.",
  },
};

const USER_ROOTS = new Set(["users"]);

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function readSource(relativePath: string): string {
  return stripComments(
    readFileSync(new URL(`../../../src/${relativePath}`, import.meta.url), "utf-8"),
  );
}

const deleteUserSource = readSource("dataLifecycle/deleteUser.ts");
const exportUserSource = readSource("dataLifecycle/exportUser.ts");

interface TableInfo {
  exportName: string;
  sqlName: string;
  cascadeParents: Set<string>;
  fkParents: Set<string>;
}

const tables: TableInfo[] = Object.entries(schema).flatMap(([exportName, value]) => {
  if (!is(value, PgTable)) return [];
  const config = getTableConfig(value);
  const cascadeParents = new Set<string>();
  const fkParents = new Set<string>();
  for (const fk of config.foreignKeys) {
    const parent = getTableConfig(fk.reference().foreignTable).name;
    fkParents.add(parent);
    if (fk.onDelete === "cascade") cascadeParents.add(parent);
  }
  return [{ exportName, sqlName: config.name, cascadeParents, fkParents }];
});
const tableBySqlName = new Map(tables.map((t) => [t.sqlName, t]));

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function isExplicitlyDeleted(exportName: string): boolean {
  return new RegExp(`\\.delete\\(\\s*${escapeRegExp(exportName)}\\s*\\)`).test(deleteUserSource);
}

/** Whether the table is erased, following cascade chains back to an explicit delete. */
function isErased(sqlName: string, seen = new Set<string>()): boolean {
  if (seen.has(sqlName)) return false;
  seen.add(sqlName);
  const entry = MANIFEST[sqlName];
  const table = tableBySqlName.get(sqlName);
  if (!entry || !table || entry.kind === "exempt_non_user_or_global") return false;
  if (entry.erasure.via === "explicit") return isExplicitlyDeleted(table.exportName);
  return table.cascadeParents.has(entry.erasure.parent) && isErased(entry.erasure.parent, seen);
}

/** Whether a table reaches users through any chain of foreign keys. */
function isUserLinked(sqlName: string, seen = new Set<string>()): boolean {
  if (USER_ROOTS.has(sqlName)) return true;
  if (seen.has(sqlName)) return false;
  seen.add(sqlName);
  const table = tableBySqlName.get(sqlName);
  return [...(table?.fkParents ?? [])].some((parent) => isUserLinked(parent, seen));
}

describe("GDPR schema completeness", () => {
  it("reflects the schema's tables", () => {
    expect(tables.length).toBeGreaterThan(0);
  });

  it("classifies every schema table, and only schema tables", () => {
    const schemaTables = tables.map((t) => t.sqlName).sort();
    expect(Object.keys(MANIFEST).sort()).toEqual(schemaTables);
  });

  it.each(tables.map((t) => [t.sqlName, t] as const))(
    "%s: user data is erased by deleteUser.ts or a cascade from an erased table",
    (sqlName) => {
      const entry = MANIFEST[sqlName];
      if (!entry || entry.kind === "exempt_non_user_or_global") return;
      expect(isErased(sqlName)).toBe(true);
    },
  );

  it.each(tables.map((t) => [t.sqlName, t] as const))(
    "%s: exported tables are read by exportUser.ts",
    (sqlName, table) => {
      const entry = MANIFEST[sqlName];
      if (entry?.kind !== "user_data_deleted_and_exported") return;
      if (entry.exportedVia) {
        expect(exportUserSource).toContain(`${entry.exportedVia.fn}(`);
        expect(readSource(`db/repos/${entry.exportedVia.repo}.ts`)).toMatch(
          new RegExp(`\\.from\\(\\s*${escapeRegExp(table.exportName)}\\s*\\)`),
        );
        return;
      }
      expect(exportUserSource).toMatch(
        new RegExp(`\\.from\\(\\s*${escapeRegExp(table.exportName)}\\s*\\)`),
      );
    },
  );

  it.each(tables.map((t) => [t.sqlName, t] as const))(
    "%s: a table linked to users by foreign key is never exempt",
    (sqlName) => {
      if (MANIFEST[sqlName]?.kind !== "exempt_non_user_or_global") return;
      expect(isUserLinked(sqlName)).toBe(false);
    },
  );

  it("every table deleteUser.ts deletes is classified as user data", () => {
    const deleted = tables.filter((t) => isExplicitlyDeleted(t.exportName));
    expect(deleted.length).toBeGreaterThan(0);
    for (const table of deleted) {
      expect(MANIFEST[table.sqlName]?.kind, table.sqlName).not.toBe("exempt_non_user_or_global");
    }
  });

  it("every exempt table carries a rationale", () => {
    for (const [sqlName, entry] of Object.entries(MANIFEST)) {
      if (entry.kind === "user_data_deleted_and_exported") continue;
      expect(entry.rationale.trim(), sqlName).not.toBe("");
    }
  });
});
