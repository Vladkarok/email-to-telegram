import { describe, it, expect } from "vitest";
import {
  formatBytes,
  buildPrivacyAttachmentExpiry,
  renderEmailBodyHtml,
} from "../../../src/http/routes/view/templates.js";

describe("formatBytes", () => {
  it("formats bytes below 1 KB", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
  });

  it("formats values in KB range", () => {
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(2048)).toBe("2 KB");
  });

  it("formats values in MB range", () => {
    expect(formatBytes(1024 * 1024)).toBe("1.0 MB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});

describe("buildPrivacyAttachmentExpiry", () => {
  const base = new Date("2026-01-01T00:00:00Z");

  it("returns attachment expiry when it is earlier", () => {
    // attachment TTL 24h, raw email TTL 48h → attachment expires first
    const result = buildPrivacyAttachmentExpiry(base, 24, 48);
    const expected = new Date(base.getTime() + 24 * 60 * 60 * 1000);
    expect(result).toEqual(expected);
  });

  it("returns raw email expiry when it is earlier", () => {
    // attachment TTL 48h, raw email TTL 24h → raw email expires first
    const result = buildPrivacyAttachmentExpiry(base, 48, 24);
    const expected = new Date(base.getTime() + 24 * 60 * 60 * 1000);
    expect(result).toEqual(expected);
  });
});

describe("renderEmailBodyHtml", () => {
  it("returns sanitized HTML when htmlBody is present", () => {
    const result = renderEmailBodyHtml({
      htmlBody: "<b>Hello</b><script>alert(1)</script>",
      textBody: null,
      attachments: [],
    } as never);
    expect(result).toContain("<b>Hello</b>");
    expect(result).not.toContain("<script>");
  });

  it("falls back to pre-escaped text when htmlBody is absent", () => {
    const result = renderEmailBodyHtml({
      htmlBody: null,
      textBody: "plain text",
      attachments: [],
    } as never);
    expect(result).toBe("<pre>plain text</pre>");
  });

  it("returns empty-body placeholder when both are absent", () => {
    const result = renderEmailBodyHtml({
      htmlBody: null,
      textBody: null,
      attachments: [],
    } as never);
    expect(result).toContain("empty body");
  });

  it("falls back to text when sanitised HTML is empty", () => {
    // A body with only script tags sanitises to an empty string
    const result = renderEmailBodyHtml({
      htmlBody: "<script>alert(1)</script>",
      textBody: "fallback text",
      attachments: [],
    } as never);
    expect(result).toBe("<pre>fallback text</pre>");
  });

  it.each([
    ["allowed tags", "<b>".repeat(320_000)],
    ["other tags", "<x>".repeat(320_000)],
    ["closed tags", `${"<b>".repeat(130_000)}x${"</b>".repeat(130_000)}`],
    ["tags inside an iframe", `<iframe>${"<b>".repeat(320_000)}`],
  ])("falls back to text quickly for very deep nesting: %s", (_name, htmlBody) => {
    const started = performance.now();
    const result = renderEmailBodyHtml({ htmlBody, textBody: "text", attachments: [] } as never);
    // Takes a few ms; without the depth cap these inputs take seconds.
    expect(performance.now() - started).toBeLessThan(500);
    expect(result).toBe("<pre>text</pre>");
  });

  it("shows a note instead of an empty body when deep nesting has no text version", () => {
    const result = renderEmailBodyHtml({
      htmlBody: `${"<div>".repeat(600)}hello`,
      textBody: null,
      attachments: [],
    } as never);
    expect(result).toBe('<p class="muted">(formatting too complex to display)</p>');
  });

  it("keeps the text and drops only the deepest tags for moderate nesting", () => {
    const result = renderEmailBodyHtml({
      htmlBody: `${"<div>".repeat(300)}hello${"</div>".repeat(300)}`,
      textBody: null,
      attachments: [],
    } as never);
    expect(result).toBe(`${"<div>".repeat(256)}hello${"</div>".repeat(256)}`);
  });

  it("does not count closed or void elements as nesting", () => {
    const htmlBody = "<p>line<br />next</p>".repeat(2_000);
    const result = renderEmailBodyHtml({ htmlBody, textBody: null, attachments: [] } as never);
    expect(result).toBe(htmlBody);
  });

  it("renders a body of exactly 1,000,000 characters without a note", () => {
    const htmlBody = "a".repeat(1_000_000);
    const result = renderEmailBodyHtml({ htmlBody, textBody: null, attachments: [] } as never);
    expect(result).toBe(htmlBody);
  });

  it("cuts a longer body between characters and adds a note", () => {
    // The emoji takes two UTF-16 units and sits across the limit.
    const kept = "a".repeat(999_996);
    const result = renderEmailBodyHtml({
      htmlBody: `<b>${kept}\u{1F600}tail</b>`,
      textBody: null,
      attachments: [],
    } as never);
    expect(result).toBe(`<b>${kept}</b>\n<p class="muted">(message truncated)</p>`);
  });

  it.each([
    "<p><br></p>",
    "<div>&nbsp;</div><table><tr><td> </td></tr></table>",
    "<div>&nbsp;&zwnj;&nbsp;&zwnj;&shy;</div><hr>",
  ])("shows the text part when the HTML part has no visible content: %s", (htmlBody) => {
    const render = (textBody: string | null) =>
      renderEmailBodyHtml({ htmlBody, textBody, attachments: [] } as never);
    expect(render("Code 482913")).toBe("<pre>Code 482913</pre>");
    expect(render(null)).toBe('<p class="muted">(empty body)</p>');
    expect(render(" \n")).toBe('<p class="muted">(empty body)</p>');
  });

  it("prefers an HTML part with content", () => {
    const result = renderEmailBodyHtml({
      htmlBody: '<p>Code 482913</p><img src="https://example.com/a.png" alt="Logo">',
      textBody: "text",
      attachments: [],
    } as never);
    expect(result).toBe("<p>Code 482913</p>");
  });

  it("shows the escaped descriptions of images when there is nothing else", () => {
    const htmlBody =
      '<a href="https://example.com/"><img src="https://example.com/a.png" alt="50% <b>off</b> & more"></a>' +
      '<img src="https://example.com/b.png" alt=" "><img src="cid:c" alt="Ends\n today">';
    const render = (textBody: string | null) =>
      renderEmailBodyHtml({ htmlBody, textBody, attachments: [] } as never);
    expect(render(null)).toBe("<p>50% &lt;b&gt;off&lt;/b&gt; &amp; more<br>Ends today</p>");
    expect(render("text")).toBe("<pre>text</pre>");
  });

  it("keeps the note on a cut body without visible content", () => {
    const render = (htmlBody: string) =>
      renderEmailBodyHtml({ htmlBody, textBody: null, attachments: [] } as never);
    const blank = `<p></p><!--${"-".repeat(1_000_000)}-->`;
    expect(render(`${blank}hello`)).toBe('<p class="muted">(message truncated)</p>');
    expect(render(`<img alt="Sale">${blank}hello`)).toBe(
      '<p>Sale</p>\n<p class="muted">(message truncated)</p>',
    );
  });
});
