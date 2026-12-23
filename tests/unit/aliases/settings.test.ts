/**
 * The shared alias operations behind both the slash commands and the menu
 * buttons, over a mocked repo, so they stay pinned in a plain `npm test`.
 * The same operations run on Postgres in tests/db/aliasOperations.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindAliasById = vi.fn();
const mockUpdateAliasStatus = vi.fn();
const mockUpdateAliasLabel = vi.fn();
const mockUpdateAliasRenderMode = vi.fn();
vi.mock("../../../src/db/repos/aliasActivation.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/db/repos/aliasActivation.js")>()),
  closeFirstMailWindow: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../../src/db/repos/aliases.js", () => ({
  findAliasById: (...args: unknown[]): unknown => mockFindAliasById(...args),
  updateAliasStatus: (...args: unknown[]): unknown => mockUpdateAliasStatus(...args),
  updateAliasLabel: (...args: unknown[]): unknown => mockUpdateAliasLabel(...args),
  updateAliasRenderMode: (...args: unknown[]): unknown => mockUpdateAliasRenderMode(...args),
  updateAliasBodyDedup: vi.fn(),
  updateAliasPrivacyMode: vi.fn(),
}));

const mockCountAllowRules = vi.fn();
const mockRemoveAllowRule = vi.fn();
vi.mock("../../../src/db/repos/allowRules.js", () => ({
  countAllowRulesByAliasIds: (...args: unknown[]): unknown => mockCountAllowRules(...args),
  removeAllowRule: (...args: unknown[]): unknown => mockRemoveAllowRule(...args),
  addAllowRule: vi.fn(),
  findAllowRuleByMatch: vi.fn(),
}));

const {
  MAX_ALIAS_LABEL_LENGTH,
  parseAliasLabelInput,
  pauseAlias,
  resumeAlias,
  setAliasLabel,
  setAliasRenderMode,
} = await import("../../../src/aliases/settings.js");
const { removeAllowRuleFromAlias } = await import("../../../src/aliases/allowRules.js");
const { RENDER_MODES } = await import("../../../src/email/renderer.js");

const db = {} as Parameters<typeof pauseAlias>[0];
const ID = "alias-1";

function aliasWith(status: string): Record<string, unknown> {
  return { id: ID, status, fullAddress: "alerts@mail.example", label: null };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdateAliasStatus.mockResolvedValue(true);
  mockUpdateAliasLabel.mockResolvedValue(true);
});

describe("pauseAlias", () => {
  it("pauses an active alias", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("active"));
    expect(await pauseAlias(db, ID)).toEqual({ kind: "paused" });
    expect(mockUpdateAliasStatus).toHaveBeenCalledWith(db, ID, "paused");
  });

  it("writes nothing for an alias already paused", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("paused"));
    expect(await pauseAlias(db, ID)).toEqual({ kind: "already_paused" });
    expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
  });

  it("returns not_found if the alias was deleted before the update landed", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("active"));
    mockUpdateAliasStatus.mockResolvedValue(false);
    expect(await pauseAlias(db, ID)).toEqual({ kind: "not_found" });
  });

  it.each([[null], [aliasWith("deleted")]])("answers not_found for %o", async (row) => {
    mockFindAliasById.mockResolvedValue(row);
    expect(await pauseAlias(db, ID)).toEqual({ kind: "not_found" });
    expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
  });
});

describe("resumeAlias", () => {
  it("resumes a paused alias", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("paused"));
    mockCountAllowRules.mockResolvedValue(new Map([[ID, 2]]));
    expect(await resumeAlias(db, ID)).toEqual({
      kind: "resumed",
      hasAllowRules: true,
    });
    expect(mockUpdateAliasStatus).toHaveBeenCalledWith(db, ID, "active");
  });

  it("says when the resumed alias still lets no sender through", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("paused"));
    mockCountAllowRules.mockResolvedValue(new Map());
    expect(await resumeAlias(db, ID)).toEqual({ kind: "resumed", hasAllowRules: false });
  });

  it("writes nothing for an alias already active", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("active"));
    expect(await resumeAlias(db, ID)).toEqual({ kind: "already_active" });
    expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
  });

  it("returns not_found if the alias was deleted before the update landed", async () => {
    mockFindAliasById.mockResolvedValue(aliasWith("paused"));
    mockCountAllowRules.mockResolvedValue(new Map());
    mockUpdateAliasStatus.mockResolvedValue(false);
    expect(await resumeAlias(db, ID)).toEqual({ kind: "not_found" });
  });

  it.each([[null], [aliasWith("deleted")]])("answers not_found for %o", async (row) => {
    mockFindAliasById.mockResolvedValue(row);
    expect(await resumeAlias(db, ID)).toEqual({ kind: "not_found" });
    expect(mockUpdateAliasStatus).not.toHaveBeenCalled();
  });
});

describe("setAliasLabel", () => {
  it("stores the trimmed label", async () => {
    expect(await setAliasLabel(db, ID, "  Billing  ")).toEqual({ kind: "set", label: "Billing" });
    expect(mockUpdateAliasLabel).toHaveBeenCalledWith(db, ID, "Billing");
  });

  it("takes a label of exactly the maximum length", async () => {
    const label = "x".repeat(MAX_ALIAS_LABEL_LENGTH);
    expect(await setAliasLabel(db, ID, label)).toEqual({ kind: "set", label });
  });

  it("clears the label for null, and for --clear only when allowClearFlag is set", async () => {
    expect(await setAliasLabel(db, ID, null)).toEqual({ kind: "cleared" });
    expect(mockUpdateAliasLabel).toHaveBeenCalledWith(db, ID, null);

    expect(await setAliasLabel(db, ID, "  --clear  ", { allowClearFlag: true })).toEqual({
      kind: "cleared",
    });
    expect(mockUpdateAliasLabel).toHaveBeenLastCalledWith(db, ID, null);

    expect(await setAliasLabel(db, ID, "--clear")).toEqual({ kind: "set", label: "--clear" });
    expect(mockUpdateAliasLabel).toHaveBeenLastCalledWith(db, ID, "--clear");
  });

  it.each([
    ["", { kind: "empty" }],
    ["   ", { kind: "empty" }],
    ["x".repeat(65), { kind: "too_long", max: 64 }],
  ])("turns %o down before any database access", async (input, result) => {
    expect(await setAliasLabel(db, ID, input)).toEqual(result);
    expect(mockFindAliasById).not.toHaveBeenCalled();
    expect(mockUpdateAliasLabel).not.toHaveBeenCalled();
  });

  it("answers not_found when the guarded UPDATE matches no live alias", async () => {
    mockUpdateAliasLabel.mockResolvedValue(false);
    expect(await setAliasLabel(db, ID, "Billing")).toEqual({ kind: "not_found" });
    expect(await setAliasLabel(db, ID, null)).toEqual({ kind: "not_found" });
  });

  it("parses input the same way without a database", () => {
    expect(parseAliasLabelInput(" Ops ")).toEqual({ kind: "set", label: "Ops" });
    expect(parseAliasLabelInput("--clear")).toEqual({ kind: "set", label: "--clear" });
    expect(parseAliasLabelInput("--clear", { allowClearFlag: true })).toEqual({ kind: "cleared" });
    expect(parseAliasLabelInput("")).toEqual({ kind: "empty" });
  });
});

describe("setAliasRenderMode", () => {
  it.each(RENDER_MODES.map((mode) => [mode]))("stores %s", async (mode) => {
    expect(await setAliasRenderMode(db, ID, mode)).toEqual({ kind: "updated", mode });
    expect(mockUpdateAliasRenderMode).toHaveBeenCalledWith(db, ID, mode);
  });

  it.each([["markdown"], ["HTML"], [""]])("refuses %o without a write", async (mode) => {
    expect(await setAliasRenderMode(db, ID, mode)).toEqual({ kind: "invalid_mode" });
    expect(mockUpdateAliasRenderMode).not.toHaveBeenCalled();
  });
});

describe("removeAllowRuleFromAlias", () => {
  it("removes the rule by its stored (trimmed, lowercased) value", async () => {
    mockRemoveAllowRule.mockResolvedValue(1);
    expect(await removeAllowRuleFromAlias(db, ID, " GitHub.com ")).toEqual({ kind: "removed" });
    expect(mockRemoveAllowRule).toHaveBeenCalledWith(db, {
      emailAddressId: ID,
      matchValue: "github.com",
    });
  });

  it("answers not_found when no rule matched", async () => {
    mockRemoveAllowRule.mockResolvedValue(0);
    expect(await removeAllowRuleFromAlias(db, ID, "gitlab.com")).toEqual({ kind: "not_found" });
  });
});
