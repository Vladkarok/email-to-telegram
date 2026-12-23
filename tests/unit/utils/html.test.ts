import { describe, expect, it } from "vitest";
import {
  escapeHtml,
  escapeHtmlAttribute,
  hasVisibleText,
  sliceWholeCharacters,
} from "../../../src/utils/html.js";

describe("escapeHtml", () => {
  it("escapes ampersands", () => {
    expect(escapeHtml("a & b")).toBe("a &amp; b");
  });

  it("escapes less-than and greater-than", () => {
    expect(escapeHtml("<script>")).toBe("&lt;script&gt;");
  });

  it("leaves safe text unchanged", () => {
    expect(escapeHtml("hello world")).toBe("hello world");
  });

  it("escapes multiple special chars", () => {
    expect(escapeHtml("<a & b>")).toBe("&lt;a &amp; b&gt;");
  });

  it("escapes single quotes", () => {
    expect(escapeHtml("it's")).toBe("it&#39;s");
  });

  it("escapes long text completely", () => {
    const text = "\u{1F600}a<&".repeat(40_000);
    expect(escapeHtml(text)).toBe("\u{1F600}a&lt;&amp;".repeat(40_000));
  });
});

describe("escapeHtmlAttribute", () => {
  it("escapes double quotes", () => {
    expect(escapeHtmlAttribute('say "hi"')).toBe("say &quot;hi&quot;");
  });

  it("also escapes html chars", () => {
    expect(escapeHtmlAttribute('<a href="x&y">')).toBe("&lt;a href=&quot;x&amp;y&quot;&gt;");
  });

  it("leaves safe text unchanged", () => {
    expect(escapeHtmlAttribute("safe")).toBe("safe");
  });
});

describe("hasVisibleText", () => {
  it.each(["", " \n\t\u00a0", "\u00ad\u00ad", "\u034f \u200c\u00a0\u200b", "\ufeff\u2060"])(
    "is false for text that shows nothing: %j",
    (text) => expect(hasVisibleText(text)).toBe(false),
  );

  it.each(["a", "\u200c1\u200c", "\u{1F600}", "\u0645\u06cc\u200c\u062e\u0648\u0627\u0647\u0645"])(
    "is true for %j",
    (text) => expect(hasVisibleText(text)).toBe(true),
  );
});

describe("sliceWholeCharacters", () => {
  it.each([
    ["abc", 3, "abc"],
    ["abcd", 3, "abc"],
    ["ab\u{1F600}", 3, "ab"],
    ["ab\u{1F600}c", 4, "ab\u{1F600}"],
  ])("cuts %j at %i to %j", (text, max, expected) => {
    expect(sliceWholeCharacters(text, max)).toBe(expected);
  });
});
