import { describe, it, expect, vi } from "vitest";
import {
  buildAliasSettingsKeyboard,
  settingsHandler,
} from "../../../../src/telegram/commands/settings.js";
import { createMockCtx } from "../../../helpers/mockContext.js";

vi.mock("../../../../src/db/client.js", () => ({ getDb: vi.fn(() => ({})) }));

const mockUpdateMode = vi.fn();
const mockUpdateBodyDedup = vi.fn();
const mockUpdatePrivacyMode = vi.fn();
vi.mock("../../../../src/db/repos/aliases.js", () => ({
  updateAliasRenderMode: (...args: unknown[]): unknown => mockUpdateMode(...args),
  updateAliasBodyDedup: (...args: unknown[]): unknown => mockUpdateBodyDedup(...args),
  updateAliasPrivacyMode: (...args: unknown[]): unknown => mockUpdatePrivacyMode(...args),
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

describe("/settings command", () => {
  it("shows usage when no argument", async () => {
    const ctx = createMockCtx({ commandMatch: "" });
    await settingsHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("body dedup on"),
      expect.objectContaining({ parse_mode: "HTML" }),
    );
  });

  it("sends usage that Telegram can parse as HTML", async () => {
    const ctx = createMockCtx({ commandMatch: "" });
    await settingsHandler(ctx);
    const [text] = ctx.reply.mock.calls[0] as [string];
    // Telegram rejects any tag it does not know; <alias-name> once made
    // bare /settings send nothing at all.
    const tags = text.match(/<\/?([a-z-]+)/g) ?? [];
    expect(tags.every((t) => /^<\/?(b|i|code|pre|a)$/.test(t))).toBe(true);
    expect(text).toContain("&lt;alias-name&gt;");
  });

  it("replies not found when alias missing", async () => {
    mockResolve.mockResolvedValue({ ok: false, reason: "not_found" });
    const ctx = createMockCtx({ commandMatch: "alerts" });
    await settingsHandler(ctx);
    expect(ctx.reply).toHaveBeenCalledWith(expect.stringContaining("not found"), expect.anything());
  });

  it("applies render mode directly when given as argument", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });
    mockUpdateMode.mockResolvedValue(undefined);
    const ctx = createMockCtx({ commandMatch: "alerts html" });
    await settingsHandler(ctx);
    expect(mockUpdateMode).toHaveBeenCalledWith(expect.anything(), "uuid-1", "html");
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("Do not type raw HTML tags"),
      expect.anything(),
    );
  });

  it("applies body dedup directly when given as argument", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });
    mockUpdateBodyDedup.mockResolvedValue(undefined);
    const ctx = createMockCtx({ commandMatch: "alerts dedup on" });
    await settingsHandler(ctx);
    expect(mockUpdateBodyDedup).toHaveBeenCalledWith(expect.anything(), "uuid-1", true);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("Message-ID duplicates are still blocked"),
      expect.anything(),
    );
  });

  it("applies privacy mode directly when given as argument", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });
    mockUpdatePrivacyMode.mockResolvedValue(undefined);
    const ctx = createMockCtx({ commandMatch: "alerts privacy on" });
    await settingsHandler(ctx);
    expect(mockUpdatePrivacyMode).toHaveBeenCalledWith(expect.anything(), "uuid-1", true);
    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("browser view link"),
      expect.anything(),
    );
  });

  it("shows inline keyboard when no mode argument", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-2",
        fullAddress: "news@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });
    const ctx = createMockCtx({ commandMatch: "news" });
    await settingsHandler(ctx);
    const call = ctx.reply.mock.calls[0] as [string, { reply_markup: unknown }];
    expect(call[0]).toContain(
      "A signature and the quoted message at the end of a reply are left out",
    );
    expect(call[0]).toContain("Privacy mode: <b>off</b>");
    expect(call[0]).toContain("Body dedup: <b>off</b>");
    expect(call[1]).toHaveProperty("reply_markup");
  });

  it("rejects access when resolver returns forbidden", async () => {
    mockResolve.mockResolvedValue({ ok: false, reason: "forbidden" });
    const ctx = createMockCtx({ commandMatch: "news" });

    await settingsHandler(ctx);

    expect(ctx.reply).toHaveBeenCalledWith("⛔ Access denied.", expect.anything());
  });

  it("does not reply when the update has no sender", async () => {
    const ctx = createMockCtx({ commandMatch: "news" });
    (ctx as { from?: unknown }).from = undefined;

    await settingsHandler(ctx);

    expect(ctx.reply).not.toHaveBeenCalled();
  });

  it("shows usage for invalid dedup values", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });

    const ctx = createMockCtx({ commandMatch: "alerts dedup maybe" });
    await settingsHandler(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("Usage: /settings &lt;alias-name&gt; dedup &lt;on|off&gt;"),
      expect.anything(),
    );
  });

  it("shows usage for invalid privacy values", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });

    const ctx = createMockCtx({ commandMatch: "alerts privacy maybe" });
    await settingsHandler(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("Usage: /settings &lt;alias-name&gt; privacy &lt;on|off&gt;"),
      expect.anything(),
    );
  });

  it("shows usage for unknown settings", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });

    const ctx = createMockCtx({ commandMatch: "alerts surprise on" });
    await settingsHandler(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("Usage: /settings &lt;alias-name&gt;"),
      expect.anything(),
    );
  });

  it("rejects the retired markdown mode with usage and writes nothing", async () => {
    mockResolve.mockResolvedValue({
      ok: true,
      alias: {
        id: "uuid-1",
        fullAddress: "alerts@example.com",
        renderMode: "plaintext",
        privacyModeEnabled: false,
        bodyDedupEnabled: false,
      },
    });

    mockUpdateMode.mockClear();
    const ctx = createMockCtx({ commandMatch: "alerts markdown" });
    await settingsHandler(ctx);

    expect(ctx.reply).toHaveBeenCalledWith(
      expect.stringContaining("[plaintext|html]"),
      expect.anything(),
    );
    expect(mockUpdateMode).not.toHaveBeenCalled();
  });

  it("adds a back button when requested in the settings keyboard", () => {
    const keyboard = buildAliasSettingsKeyboard(
      {
        id: "uuid-3",
        renderMode: "html",
        privacyModeEnabled: true,
        bodyDedupEnabled: true,
      },
      true,
    ) as unknown as { inline_keyboard: Array<Array<{ text: string }>> };

    expect(keyboard.inline_keyboard.flat().map((button) => button.text)).toContain("⬅️ Back");
  });
});
