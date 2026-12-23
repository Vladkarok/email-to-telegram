import { describe, it, expect, vi } from "vitest";
import { pauseemailHandler } from "../../../../src/telegram/commands/pauseemail.js";
import { resumeemailHandler } from "../../../../src/telegram/commands/resumeemail.js";
import { createMockCtx } from "../../../helpers/mockContext.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

// The status rules run in tests/unit/aliases/settings.test.ts; here only the
// reply for each outcome is pinned.
const mockPauseAlias = vi.fn();
const mockResumeAlias = vi.fn();
vi.mock("../../../../src/aliases/settings.js", () => ({
  pauseAlias: (...args: unknown[]): unknown => mockPauseAlias(...args),
  resumeAlias: (...args: unknown[]): unknown => mockResumeAlias(...args),
}));

const mockResolve = vi.fn();
vi.mock("../../../../src/telegram/aliasResolver.js", () => ({
  resolveManageableAlias: (...args: unknown[]): unknown => mockResolve(...args),
  aliasResolutionError: (
    result: { reason: "not_found" | "ambiguous" | "forbidden" },
    raw: string,
  ): string => {
    if (result.reason === "forbidden") return "⛔ Access denied.";
    if (result.reason === "ambiguous")
      return `❌ Alias <code>${raw}</code> matches more than one inbox.`;
    return `❌ Alias <code>${raw}</code> not found.`;
  },
}));

describe("/pauseemail command", () => {
  it("shows usage when no argument", async () => {
    const ctx = createMockCtx({ commandMatch: "" });
    await pauseemailHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("Usage"));
  });

  it("replies not found when alias missing", async () => {
    mockResolve.mockResolvedValue({ ok: false, reason: "not_found" });
    const ctx = createMockCtx({ commandMatch: "alerts" });
    await pauseemailHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("not found"), expect.anything());
  });

  it("notifies when alias is already paused", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-1", fullAddress: "alerts@example.com", status: "paused" },
    });
    mockPauseAlias.mockResolvedValue({ kind: "already_paused" });
    const ctx = createMockCtx({ commandMatch: "alerts" });
    await pauseemailHandler(ctx);
    expect(mockPauseAlias).toHaveBeenCalledWith(expect.anything(), "uuid-1");
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("already paused"),
      expect.anything(),
    );
  });

  it("pauses an active alias and confirms", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-2", fullAddress: "news@example.com", status: "active" },
    });
    mockPauseAlias.mockResolvedValue({ kind: "paused" });
    const ctx = createMockCtx({ commandMatch: "news" });
    await pauseemailHandler(ctx);
    expect(mockPauseAlias).toHaveBeenCalledWith(expect.anything(), "uuid-2");
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("paused"), expect.anything());
    expect(ctx.reply).not.toHaveBeenCalledWith(
      expect.stringContaining("already"),
      expect.anything(),
    );
  });

  it("says not found when the alias went before the write", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-6", fullAddress: "gone@example.com", status: "active" },
    });
    mockPauseAlias.mockResolvedValue({ kind: "not_found" });
    const ctx = createMockCtx({ commandMatch: "gone" });
    await pauseemailHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith("❌ Alias not found.");
  });
});

describe("/resumeemail command", () => {
  it("shows usage when no argument", async () => {
    const ctx = createMockCtx({ commandMatch: "" });
    await resumeemailHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("Usage"));
  });

  it("notifies when alias is already active", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-3", fullAddress: "alerts@example.com", status: "active" },
    });
    mockResumeAlias.mockResolvedValue({ kind: "already_active" });
    const ctx = createMockCtx({ commandMatch: "alerts" });
    await resumeemailHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("already active"),
      expect.anything(),
    );
  });

  it("resumes a paused alias and confirms", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-4", fullAddress: "news@example.com", status: "paused" },
    });
    mockResumeAlias.mockResolvedValue({ kind: "resumed", alias: {}, hasAllowRules: true });
    const ctx = createMockCtx({ commandMatch: "news" });
    await resumeemailHandler(ctx);
    expect(mockResumeAlias).toHaveBeenCalledWith(expect.anything(), "uuid-4");
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("delivered again"),
      expect.anything(),
    );
  });

  it("asks who will send when the resumed alias allows no sender", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: { id: "uuid-5", fullAddress: "bare@example.com", status: "paused" },
    });
    mockResumeAlias.mockResolvedValue({ kind: "resumed", alias: {}, hasAllowRules: false });
    const ctx = createMockCtx({ commandMatch: "bare" });
    await resumeemailHandler(ctx);
    expect(mockResumeAlias).toHaveBeenCalledWith(expect.anything(), "uuid-5");
    const [text, opts] = vi.mocked(ctx.reply).mock.calls[0] as [
      string,
      { reply_markup?: { inline_keyboard?: Array<Array<{ callback_data: string }>> } },
    ];
    expect(text).not.toContain("delivered again");
    expect(text).toContain("rejects all mail");
    const data = opts.reply_markup?.inline_keyboard?.flat().map((b) => b.callback_data) ?? [];
    expect(data).toEqual(["sf:uuid-5", "sb:uuid-5", "am:uuid-5"]);
  });
});
