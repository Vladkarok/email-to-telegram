import { describe, expect, it } from "vitest";
import { chatTitleForMenu } from "../../../src/telegram/chatTitle.js";

describe("chatTitleForMenu", () => {
  it("drops the house icon old DM rows were stored with, since the menu draws its own", () => {
    expect(chatTitleForMenu("🏠 Arv (DM)")).toBe("Arv (DM)");
  });

  it("keeps every other title as stored", () => {
    expect(chatTitleForMenu("Arv (DM)")).toBe("Arv (DM)");
    expect(chatTitleForMenu("🏠Home group")).toBe("🏠Home group");
    expect(chatTitleForMenu("Ops 🏠 ")).toBe("Ops 🏠 ");
  });
});
