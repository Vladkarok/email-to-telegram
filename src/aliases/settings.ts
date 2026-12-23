/**
 * Alias mutations that hold a rule of their own: a check before the write, a
 * read-modify-write, or a branch on the outcome. The slash commands and the
 * alias menu's buttons both call these, so the two never drift apart; each
 * caller keeps only its own reply. Routing changes go through
 * `aliasRouting.ts` and its version CAS.
 */
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema.js";
import type { EmailAddress } from "../db/schema.js";
import { closeFirstMailWindow } from "../db/repos/aliasActivation.js";
import {
  findAliasById,
  updateAliasBodyDedup,
  updateAliasLabel,
  updateAliasPrivacyMode,
  updateAliasRenderMode,
  updateAliasStatus,
} from "../db/repos/aliases.js";
import { countAllowRulesByAliasIds } from "../db/repos/allowRules.js";
import { softDeleteAliasWithCas } from "../db/repos/aliasRouting.js";
import { isRenderMode, type RenderMode } from "../email/renderer.js";

type Db = NodePgDatabase<typeof schema>;

export type AliasDeleteResult =
  | { kind: "deleted"; alias: EmailAddress }
  | { kind: "not_found" }
  | { kind: "routing_changed" };

/**
 * Deletes an alias against the routing version its confirmation screen was
 * built from. `alias` in the result is the row read before the delete.
 */
export async function deleteAliasAtVersion(
  db: Db,
  input: { aliasId: string; expectedVersion: number },
): Promise<AliasDeleteResult> {
  const alias = await findAliasById(db, input.aliasId);
  if (!alias) return { kind: "not_found" };
  // Version-guarded against the state the CONFIRMATION SCREEN was built
  // from (carried in the callback data), not the current row — otherwise
  // the CAS could never fail and a stale delete would win a move race.
  const deletion = await softDeleteAliasWithCas(db, {
    aliasId: alias.id,
    expectedVersion: input.expectedVersion,
  });
  if (!deletion.ok) return { kind: "routing_changed" };
  return { kind: "deleted", alias };
}

export type AliasPauseResult = { kind: "paused" | "already_paused" | "not_found" };

/** Stops delivery to an alias. */
export async function pauseAlias(db: Db, aliasId: string): Promise<AliasPauseResult> {
  const alias = await findAliasById(db, aliasId);
  if (!alias || alias.status === "deleted") return { kind: "not_found" };
  if (alias.status === "paused") return { kind: "already_paused" };
  if (!(await updateAliasStatus(db, aliasId, "paused"))) return { kind: "not_found" };
  return { kind: "paused" };
}

export type AliasResumeResult =
  | { kind: "resumed"; hasAllowRules: boolean }
  | { kind: "already_active" }
  | { kind: "not_found" };

/**
 * Delivers to a paused alias again. `hasAllowRules` is false when the alias
 * still rejects every mail, so the caller can ask who will send instead of
 * saying mail arrives again.
 */
export async function resumeAlias(db: Db, aliasId: string): Promise<AliasResumeResult> {
  const alias = await findAliasById(db, aliasId);
  if (!alias || alias.status === "deleted") return { kind: "not_found" };
  if (alias.status === "active") return { kind: "already_active" };
  const ruleCount = (await countAllowRulesByAliasIds(db, [aliasId])).get(aliasId) ?? 0;
  // A wait for a first mail from before the pause must not go on unseen.
  await closeFirstMailWindow(db, aliasId);
  if (!(await updateAliasStatus(db, aliasId, "active"))) return { kind: "not_found" };
  return { kind: "resumed", hasAllowRules: ruleCount > 0 };
}

export const MAX_ALIAS_LABEL_LENGTH = 64;
/** Flag accepted by `/label <alias> --clear` to remove the label. */
export const CLEAR_LABEL_INPUT = "--clear";

export type AliasLabelInput =
  | { kind: "set"; label: string }
  | { kind: "cleared" }
  | { kind: "empty" }
  | { kind: "too_long"; max: number };

export type AliasLabelResult = AliasLabelInput | { kind: "not_found" };

export interface AliasLabelParseOptions {
  /** Treat `--clear` as a clear request (used by `/label`; prompts keep it literal). */
  allowClearFlag?: boolean;
}

/**
 * What a typed label asks for: trimmed, at most `MAX_ALIAS_LABEL_LENGTH`
 * characters. `null` (and `--clear` when `allowClearFlag` is set) removes
 * the label. No database access, so a caller can turn a bad label down
 * before it touches anything.
 */
export function parseAliasLabelInput(
  rawInput: string | null,
  options?: AliasLabelParseOptions,
): AliasLabelInput {
  if (rawInput === null) return { kind: "cleared" };
  const input = rawInput.trim();
  if (options?.allowClearFlag && input === CLEAR_LABEL_INPUT) return { kind: "cleared" };
  if (!input) return { kind: "empty" };
  if (input.length > MAX_ALIAS_LABEL_LENGTH) {
    return { kind: "too_long", max: MAX_ALIAS_LABEL_LENGTH };
  }
  return { kind: "set", label: input };
}

/**
 * Sets or clears an alias label from what the user typed (see
 * `parseAliasLabelInput`). A bad label is turned down before any database
 * write, and the UPDATE itself guards `status <> 'deleted'`.
 */
export async function setAliasLabel(
  db: Db,
  aliasId: string,
  rawInput: string | null,
  options?: AliasLabelParseOptions,
): Promise<AliasLabelResult> {
  const parsed = parseAliasLabelInput(rawInput, options);
  if (parsed.kind === "empty" || parsed.kind === "too_long") return parsed;
  const updated = await updateAliasLabel(db, aliasId, parsed.kind === "set" ? parsed.label : null);
  if (!updated) return { kind: "not_found" };
  return parsed;
}

/** Sets the render mode, refusing anything but `RENDER_MODES`. */
export async function setAliasRenderMode(
  db: Db,
  aliasId: string,
  mode: string,
): Promise<{ kind: "updated"; mode: RenderMode } | { kind: "invalid_mode" }> {
  if (!isRenderMode(mode)) return { kind: "invalid_mode" };
  await updateAliasRenderMode(db, aliasId, mode);
  return { kind: "updated", mode };
}

export type AliasToggleResult = { kind: "toggled"; enabled: boolean } | { kind: "not_found" };

/** Flips body-hash dedup; `enabled` is the value written. */
export async function toggleAliasBodyDedup(db: Db, aliasId: string): Promise<AliasToggleResult> {
  const alias = await findAliasById(db, aliasId);
  if (!alias) return { kind: "not_found" };
  const enabled = !alias.bodyDedupEnabled;
  await updateAliasBodyDedup(db, aliasId, enabled);
  return { kind: "toggled", enabled };
}

/** Flips privacy mode; `enabled` is the value written. */
export async function toggleAliasPrivacyMode(db: Db, aliasId: string): Promise<AliasToggleResult> {
  const alias = await findAliasById(db, aliasId);
  if (!alias) return { kind: "not_found" };
  const enabled = !alias.privacyModeEnabled;
  await updateAliasPrivacyMode(db, aliasId, enabled);
  return { kind: "toggled", enabled };
}
