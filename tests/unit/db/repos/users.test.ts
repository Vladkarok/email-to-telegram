import { describe, expect, it, vi } from "vitest";
import { findOrCreateUserById, upsertUser } from "../../../../src/db/repos/users.js";

describe("findOrCreateUserById", () => {
  it("re-reads after insert race when on-conflict returns no row", async () => {
    const raced = {
      id: 555n,
      username: "bob",
      isAllowed: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    };
    // First select: empty (decides to insert). Insert returning: empty (race). Second select: raced row.
    const where = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([raced]);
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const insertReturning = vi.fn().mockResolvedValue([]);
    const onConflictDoNothing = vi.fn(() => ({ returning: insertReturning }));
    const insertValues = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values: insertValues }));
    const db = { select, insert } as unknown as Parameters<typeof findOrCreateUserById>[0];

    const result = await findOrCreateUserById(db, 555n);

    expect(result).toBe(raced);
    expect(insert).toHaveBeenCalled();
    expect(select).toHaveBeenCalledTimes(2);
  });

  it("throws when both insert and re-read return nothing", async () => {
    const where = vi.fn().mockResolvedValue([]);
    const from = vi.fn(() => ({ where }));
    const select = vi.fn(() => ({ from }));
    const insertReturning = vi.fn().mockResolvedValue([]);
    const onConflictDoNothing = vi.fn(() => ({ returning: insertReturning }));
    const insertValues = vi.fn(() => ({ onConflictDoNothing }));
    const insert = vi.fn(() => ({ values: insertValues }));
    const db = { select, insert } as unknown as Parameters<typeof findOrCreateUserById>[0];

    await expect(findOrCreateUserById(db, 7n)).rejects.toThrow(/no row returned/i);
  });
});

describe("upsertUser", () => {
  it("propagates a query error without a second insert", async () => {
    const failure = new Error("Failed query", {
      cause: Object.assign(new Error('column "locale" does not exist'), { code: "42703" }),
    });
    const returning = vi.fn().mockRejectedValue(failure);
    const onConflictDoUpdate = vi.fn(() => ({ returning }));
    const insert = vi.fn(() => ({ values: vi.fn(() => ({ onConflictDoUpdate })) }));
    const db = { insert } as unknown as Parameters<typeof upsertUser>[0];

    await expect(upsertUser(db, { id: 123n, username: "alice", locale: "uk" })).rejects.toBe(
      failure,
    );
    expect(insert).toHaveBeenCalledOnce();
  });
});
