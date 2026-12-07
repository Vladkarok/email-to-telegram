import { describe, expect, it } from "vitest";
import { chatTitleForMenu } from "../../../src/telegram/chatTitle.js";

describe("chatTitleForMenu", () => {
  it("drops the house icon old DM rows were stored with, since the menu draws its own", () => {
    expect(chatTitleForMenu({ type: "private", title: "🏠 Arv (DM)" })).toBe("Arv (DM)");
  });

  it("keeps a group's own title, house included, and any other title as stored", () => {
    expect(chatTitleForMenu({ type: "supergroup", title: "🏠 Family" })).toBe("🏠 Family");
    expect(chatTitleForMenu({ type: "private", title: "Arv (DM)" })).toBe("Arv (DM)");
    expect(chatTitleForMenu({ type: "private", title: "🏠Home" })).toBe("🏠Home");
  });
});
