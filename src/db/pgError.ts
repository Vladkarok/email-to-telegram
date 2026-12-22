/** Postgres SQLSTATE for a unique-constraint violation. */
export const PG_UNIQUE_VIOLATION = "23505";

/** Cap cause-chain traversal in case of cyclic `cause` references. */
const MAX_CAUSE_DEPTH = 5;

const SQLSTATE_RE = /^[0-9A-Z]{5}$/;

/**
 * The SQLSTATE of a failed query, or null when there is none. Walks the
 * `cause` chain: drizzle-orm >= 0.44 wraps driver errors in
 * DrizzleQueryError, and the original pg error, the one with `code`, sits on
 * `cause`.
 */
export function getPgErrorCode(err: unknown): string | null {
  let current: unknown = err;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth++) {
    if (current === null || typeof current !== "object") return null;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === "string" && SQLSTATE_RE.test(code)) return code;
    current = cause;
  }
  return null;
}

export function isPgErrorCode(err: unknown, code: string): boolean {
  return getPgErrorCode(err) === code;
}
