import { DrizzleQueryError } from "drizzle-orm/errors";
import { describe, expect, it } from "vitest";
import { getPgErrorCode, isPgErrorCode, PG_UNIQUE_VIOLATION } from "../../../src/db/pgError.js";

function pgError(code: string): Error {
  return Object.assign(new Error("duplicate key value"), { code, severity: "ERROR" });
}

describe("getPgErrorCode", () => {
  it("reads the code of a bare pg error", () => {
    expect(getPgErrorCode(pgError("23505"))).toBe("23505");
  });

  it("reads the code through drizzle's wrapper", () => {
    expect(getPgErrorCode(new DrizzleQueryError("insert", [], pgError("23505")))).toBe("23505");
  });

  it("reads the code through several wrappers and past codes that are no SQLSTATE", () => {
    const wrapped = Object.assign(new Error("outer", { cause: pgError("42P01") }), {
      code: "ERR_WRAPPED",
    });
    expect(getPgErrorCode(new Error("outermost", { cause: wrapped }))).toBe("42P01");
  });

  it.each([null, undefined, "23505", 23505, new Error("plain"), { code: 23505 }])(
    "returns null for %s",
    (value) => {
      expect(getPgErrorCode(value)).toBeNull();
    },
  );

  it("ends on a cyclic cause chain", () => {
    const err = new Error("loop");
    err.cause = err;
    expect(getPgErrorCode(err)).toBeNull();
  });
});

describe("isPgErrorCode", () => {
  it("matches only the asked code", () => {
    const err = new Error("failed query", { cause: pgError("23505") });
    expect(isPgErrorCode(err, PG_UNIQUE_VIOLATION)).toBe(true);
    expect(isPgErrorCode(err, "23503")).toBe(false);
  });
});
