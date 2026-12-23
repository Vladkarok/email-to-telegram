import { beforeEach, describe, expect, it, vi } from "vitest";
import { createMockCtx } from "../../../helpers/mockContext.js";

const mockGetConfig = vi.fn(() => ({ appMode: "hosted", billingProvider: "none" }));
vi.mock("../../../../src/config.js", () => ({
  getConfig: (): unknown => mockGetConfig(),
}));

const { helpHandler } = await import("../../../../src/telegram/commands/help.js");

describe("/help command", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetConfig.mockReturnValue({ appMode: "hosted", billingProvider: "none" });
  });

  it("shows the language command and support line", async () => {
    const ctx = createMockCtx({ chatType: "private" });

    await helpHandler(ctx);

    const [text] = ctx.reply.mock.calls[0] as [string];
    expect(text).toContain("/language");
    expect(text).toContain("https://github.com/Vladkarok/email-to-telegram/issues");
    expect(text).toMatch(/Message .* or open an issue/);
    expect(text).toContain("/hosted/acceptable-use/");
  });

  it("hides all billing commands in hosted mode without a billing provider", async () => {
    mockGetConfig.mockReturnValue({ appMode: "hosted", billingProvider: "none" });
    const ctx = createMockCtx({ chatType: "private" });

    await helpHandler(ctx);

    const [text] = ctx.reply.mock.calls[0] as [string];
    expect(text).not.toContain("/billing");
    expect(text).not.toContain("/plan");
    expect(text).not.toContain("/upgrade");
    expect(text).not.toContain("/portal");
  });

  it("lists plan commands and the operator contact in hosted donation mode", async () => {
    mockGetConfig.mockReturnValue({
      appMode: "hosted",
      billingProvider: "donation",
      supportContact: "@op",
    });
    const ctx = createMockCtx({ chatType: "private" });

    await helpHandler(ctx);

    const [text] = ctx.reply.mock.calls[0] as [string];
    expect(text).toContain("/usage");
    expect(text).toContain("Need higher limits? Message @op.");
    expect(text).not.toContain("/upgrade");
    expect(text).not.toContain("/portal");
  });

  it("omits hosted plan and billing commands in self-hosted mode", async () => {
    mockGetConfig.mockReturnValue({ appMode: "self-hosted", billingProvider: "none" });
    const ctx = createMockCtx({ chatType: "private" });

    await helpHandler(ctx);

    const [text] = ctx.reply.mock.calls[0] as [string];
    expect(text).not.toContain("/billing");
    expect(text).not.toContain("/plan");
    expect(text).not.toContain("/usage");
    expect(text).not.toContain("acceptable-use");
    expect(text).not.toContain("/upgrade");
    expect(text).not.toContain("/portal");
  });
});
