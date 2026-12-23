import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { parseEmail } from "../../../src/email/parser.js";
import {
  normalizeRenderMode,
  renderEmail,
  renderEmailForDelivery,
  renderPrivacyAlert,
  type RenderMode,
} from "../../../src/email/renderer.js";
import type { ParsedEmail } from "../../../src/email/types.js";

const BASE: ParsedEmail = {
  messageId: "<test@example.com>",
  subject: "Test Subject",
  envelopeFrom: "sender@example.com",
  headerFrom: '"Sender" <sender@example.com>',
  headerFromDisplay: "Sender <sender@example.com>",
  headerFromEmail: "sender@example.com",
  headerFromDomain: "example.com",
  textBody: "Hello, this is the email body.",
  htmlBody: null,
  bodySha256: "abc123",
  attachments: [],
  rawSizeBytes: 500,
};

const encodedWord = (text: string): string =>
  `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;

async function parseFrom(fromHeader: string): Promise<ParsedEmail> {
  const raw = Buffer.from(
    `From: ${fromHeader}\r\nTo: alerts@example.com\r\nSubject: Test Subject\r\n\r\nBody`,
  );
  return parseEmail(raw, raw.length);
}

describe("normalizeRenderMode", () => {
  it("maps stored values to the two supported modes", () => {
    expect(normalizeRenderMode("html")).toBe("html");
    expect(normalizeRenderMode("markdown")).toBe("html");
    expect(normalizeRenderMode("plaintext")).toBe("plaintext");
    expect(normalizeRenderMode(null)).toBe("plaintext");
    expect(normalizeRenderMode(undefined)).toBe("plaintext");
    expect(normalizeRenderMode("rich")).toBe("plaintext");
  });
});

describe("renderEmail", () => {
  describe("plaintext mode", () => {
    it("renders metadata header and text body", () => {
      const result = renderEmail(BASE, "plaintext", "alerts-abc@tgmail.example.com", []);
      expect(result.startsWith("From: ")).toBe(true);
      expect(result).not.toContain("<blockquote>");
      expect(result).not.toContain("<b>");
      expect(result).toContain("sender@example.com");
      expect(result).toContain("Test Subject");
      expect(result).toContain("Hello, this is the email body.");
    });

    it("strips HTML tags when only HTML body is available", () => {
      const email = { ...BASE, textBody: null, htmlBody: "<p>HTML content</p>" };
      const result = renderEmail(email, "plaintext", "alerts@example.com", []);
      expect(result).toContain("HTML content");
      expect(result).not.toContain("<p>");
    });

    it("truncates long body and appends truncation notice", () => {
      const longBody = "x".repeat(4100);
      const email = { ...BASE, textBody: longBody };
      const result = renderEmail(email, "plaintext", "alerts@example.com", []);
      expect(result.length).toBeLessThanOrEqual(4096);
      expect(result).toContain("truncated");
    });

    it("includes attachment download links when present", () => {
      const attachmentLinks = [
        { filename: "report.pdf", sizeBytes: 42000, url: "https://example.com/dl/token1" },
      ];
      const result = renderEmail(BASE, "plaintext", "alerts@example.com", attachmentLinks);
      expect(result).toContain("report.pdf");
      expect(result).toContain("https://example.com/dl/token1");
    });

    it("never truncates attachment links even with a long body", () => {
      const longBody = "x".repeat(4100);
      const email = { ...BASE, textBody: longBody };
      const url = "https://mail.example.com/dl/" + "a".repeat(96);
      const attachmentLinks = [{ filename: "file.pdf", sizeBytes: 100, url }];
      const result = renderEmail(email, "plaintext", "alerts@example.com", attachmentLinks);
      expect(result.length).toBeLessThanOrEqual(4096);
      expect(result).toContain(url); // full URL is always present
    });
  });

  describe("html mode attachments", () => {
    it("renders attachment as <a> link with HTML-escaped filename", () => {
      const attachmentLinks = [
        {
          filename: "report <Q&A>.pdf",
          sizeBytes: 1000,
          url: "https://example.com/dl/token1",
        },
      ];
      const result = renderEmail(BASE, "html", "alerts@example.com", attachmentLinks);
      expect(result).toContain('<a href="https://example.com/dl/token1">');
      expect(result).toContain("report &lt;Q&amp;A&gt;.pdf");
      expect(result).not.toContain("<Q&A>");
    });

    it("total length does not exceed 4096 even when many attachments are present", () => {
      const manyLinks = Array.from({ length: 40 }, (_, i) => ({
        filename: `attachment-with-long-name-${i}.pdf`,
        sizeBytes: 100,
        url: `https://example.com/dl/${"a".repeat(64)}${i}`,
      }));
      const result = renderEmail(BASE, "html", "alerts@example.com", manyLinks);
      expect(result.length).toBeLessThanOrEqual(4096);
      expect(result.match(/<a\b/g)?.length ?? 0).toBe(result.match(/<\/a>/g)?.length ?? 0);
    });
  });

  describe("html mode", () => {
    it("preserves safe HTML tags", () => {
      const email = { ...BASE, htmlBody: "<p>Hello <b>world</b></p>", textBody: null };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).toContain("<b>world</b>");
    });

    it("keeps readable line breaks for block HTML elements", () => {
      const email = {
        ...BASE,
        htmlBody: "<p>Hello</p><p>World</p><ul><li>First</li><li>Second</li></ul>",
        textBody: null,
      };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).toContain("Hello\n\nWorld");
      expect(result).toContain("• First");
      expect(result).toContain("• Second");
    });

    it("renders compact HTML tables as mobile-first records", () => {
      const email = {
        ...BASE,
        htmlBody: [
          "<table>",
          "<tr><th>Name</th><th>Status</th><th>Duration</th></tr>",
          "<tr><td>KM-1C</td><td>Warning</td><td>00:02:29</td></tr>",
          "</table>",
        ].join(""),
        textBody: null,
      };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).not.toContain("<pre>");
      expect(result).toContain("<b>KM-1C</b>");
      expect(result).toContain("Status");
      expect(result).toContain("KM-1C");
      expect(result).toContain("Warning");
      expect(result).toContain("Duration");
    });

    it("renders wide HTML tables as stacked records without truncation", () => {
      const email = {
        ...BASE,
        htmlBody: [
          "<table>",
          "<tr><th>Name</th><th>Status</th><th>Start</th><th>End</th><th>Size</th><th>Details</th></tr>",
          "<tr><td>KM-1C</td><td>Warning</td><td>23:30:01</td><td>23:32:30</td><td>251.7 GB</td><td>There is not enough space on the disk.</td></tr>",
          "</table>",
        ].join(""),
        textBody: null,
      };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).not.toContain("<pre>");
      expect(result).toContain("<b>KM-1C</b>");
      expect(result).toContain("Status: Warning");
      expect(result).toContain("Details: There is not enough space on the disk.");
      expect(result).not.toContain("Name    |");
    });

    it("strips dangerous tags (script)", () => {
      const email = {
        ...BASE,
        htmlBody: "<p>Safe</p><script>alert('xss')</script>",
        textBody: null,
      };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).not.toContain("<script>");
      expect(result).not.toContain("alert(");
    });

    it("falls back to HTML-escaped text body when htmlBody is null", () => {
      const result = renderEmail(BASE, "html", "alerts@example.com", []);
      // The plain-text body has no HTML special chars — should be present unchanged
      expect(result).toContain("Hello, this is the email body.");
    });

    it("HTML-escapes angle brackets in plain-text fallback body", () => {
      const email = { ...BASE, textBody: "Error: <nil> pointer at line 42", htmlBody: null };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).toContain("&lt;nil&gt;");
      expect(result).not.toContain("<nil>");
    });

    it("HTML-escapes angle brackets in From/Subject header", () => {
      const email = { ...BASE, headerFromDisplay: "Alice <alice@example.com>" };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result).toContain("Alice &lt;alice@example.com&gt;");
      expect(result).not.toContain("<alice@example.com>");
    });

    it("wraps the classic header in a quote block with bold labels", () => {
      const result = renderEmail(BASE, "html", "alerts@example.com", []);
      expect(result.startsWith("<blockquote><b>From:</b> ")).toBe(true);
      expect(result).toContain("\n<b>To:</b> alerts@example.com\n<b>Subject:</b> ");
      expect(result).toContain("</blockquote>\n\n");
      expect(result).not.toContain("<hr>");
    });

    it("caps an oversized subject so the header never forces the last-resort slice", () => {
      const email = { ...BASE, subject: "s".repeat(4200), htmlBody: "<p>Body</p>", textBody: null };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result.length).toBeLessThanOrEqual(4096);
      expect(result.startsWith("<blockquote><b>From:</b> ")).toBe(true);
      expect(result).toContain("</blockquote>\n\nBody");
      expect(result).toContain(`${"s".repeat(511)}…`);
      expect(result).not.toContain("s".repeat(512));
      expect(result).not.toContain("&gt; ");
    });

    it("rich header is a quote block followed by a divider", () => {
      const email = { ...BASE, htmlBody: "<p>Body</p>", textBody: null };
      const rendered = renderEmailForDelivery(email, "html", "alerts@example.com", []);
      expect(rendered.richHtml?.startsWith("<blockquote><b>From:</b> ")).toBe(true);
      expect(rendered.richHtml).toContain("<br><b>To:</b> alerts@example.com<br><b>Subject:</b> ");
      expect(rendered.richHtml).toContain("</blockquote><hr><p>Body</p>");
    });

    it("total length does not exceed 4096 chars", () => {
      const email = { ...BASE, htmlBody: "<p>" + "y".repeat(4000) + "</p>", textBody: null };
      const result = renderEmail(email, "html", "alerts@example.com", []);
      expect(result.length).toBeLessThanOrEqual(4096);
    });
  });

  describe("plaintext mode table fallback", () => {
    it("keeps table values readable when HTML is stripped to text", () => {
      const email = {
        ...BASE,
        textBody: null,
        htmlBody: [
          "<table>",
          "<tr><th>Name</th><th>Status</th></tr>",
          "<tr><td>KM-1C</td><td>Warning</td></tr>",
          "</table>",
        ].join(""),
      };
      const result = renderEmail(email, "plaintext", "alerts@example.com", []);
      expect(result).toContain("Status");
      expect(result).toContain("KM-1C");
      expect(result).toContain("Warning");
      expect(result).not.toContain("<table>");
    });
  });

  describe("plaintext mode for HTML-only mail", () => {
    const render = (htmlBody: string) =>
      renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody },
        "plaintext",
        "a@example.com",
        [],
      );
    const body = (htmlBody: string) => render(htmlBody).text.split("\n\n").slice(1).join("\n\n");

    it("removes trailing quoted replies while keeping inline quotes and bare dashes", () => {
      expect(body("<p>Yes</p><blockquote>Shall we?<br>Bob</blockquote><p>See you</p>")).toBe(
        "Yes\n\n> Shall we?\n> Bob\n\nSee you",
      );
      expect(
        body(
          '<div>Yes</div><div>On Monday Bob &lt;<a href="mailto:bob@example.com">bob@example.com</a>&gt; wrote:<br>' +
            "</div><blockquote>Shall we?</blockquote>",
        ),
      ).toBe("Yes\n\n[… 1 quoted line hidden]");
      expect(body("<div>Yes<br>-- <br>Alice</div>")).toBe("Yes\n--\nAlice");
    });

    it("keeps mail that is only a quote", () => {
      expect(body("<blockquote>Forwarded text</blockquote>")).toBe("> Forwarded text");
    });

    it("builds the links of the rich version from the known destinations", () => {
      const { text, richHtml } = render(
        '<p><a href="https://example.com/?t=1">https://example.com/?t=1</a>(valid for a day)</p>' +
          '<p><a href="https://real.example/">https://decoy.example</a></p>',
      );
      expect(text).toContain("https://example.com/?t=1(valid for a day)");
      expect(text).not.toMatch(/[\ufdd0\ufdd1]/);
      expect(richHtml).toContain(
        '<p><a href="https://example.com/?t=1">https://example.com/?t=1</a>(valid for a day)</p>' +
          '<p>https://decoy.example [<a href="https://real.example/">https://real.example/</a>]</p>',
      );
    });
  });

  it("keeps line breaks when a formatted message has to be cut", () => {
    const email = { ...BASE, htmlBody: "<p>line</p>".repeat(550), textBody: null };
    const long = { ...email, htmlBody: `<div>${"line<br>".repeat(2_000)}</div>` };
    for (const each of [email, long]) {
      const text = renderEmail(each, "html", "a@example.com", []);
      expect(text).toContain("line\n");
      expect(text).not.toContain("line line");
    }
  });

  describe("delivery rendering", () => {
    it("renders a Veeam-style report as native tables plus a mobile-first fallback", () => {
      const htmlBody = readFileSync(
        new URL("../../fixtures/veeam-report.html", import.meta.url),
        "utf8",
      );
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: "Backup report", htmlBody },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.text).not.toContain("<pre>");
      expect(rendered.text).not.toContain("<br>");
      expect(rendered.text).toContain("<b>Start time:</b> 10:00:18");
      expect(rendered.text).toContain(
        "Configuration catalog with a deliberately long untruncated name",
      );
      expect(rendered.richHtml).toContain("<h2>Configuration Backup for Admins</h2>");
      expect(rendered.richHtml?.match(/<table bordered compact>/g)).toHaveLength(2);
      expect(rendered.richHtml).toContain(
        "<footer>Veeam Backup &amp; Replication 13.1.0.411</footer>",
      );
    });

    it("gives a text-only email the rich frame with paragraphs and line breaks", () => {
      const rendered = renderEmailForDelivery(
        {
          ...BASE,
          htmlBody: null,
          textBody:
            "EVENT TYPE: Illegal Login\nNVR: 28 Che <b>4</b>\n\nSee https://example.com/nvr.",
        },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.text).toContain(
        "EVENT TYPE: Illegal Login\nNVR: 28 Che &lt;b&gt;4&lt;/b&gt;",
      );
      expect(rendered.richHtml).toContain(
        "</blockquote><hr><p>EVENT TYPE: Illegal Login<br>NVR: 28 Che &lt;b&gt;4&lt;/b&gt;</p>" +
          '<p>See <a href="https://example.com/nvr">https://example.com/nvr</a>.</p>',
      );
    });

    it("keeps plaintext mode literal on classic but still sends the rich frame", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, htmlBody: "<p>Hello <b>there</b></p>", textBody: null },
        "plaintext",
        "alerts@example.com",
        [],
      );

      expect(rendered.parseMode).toBeUndefined();
      expect(rendered.text.startsWith("From: ")).toBe(true);
      expect(rendered.text).toContain("Hello there");
      expect(rendered.richHtml?.startsWith("<blockquote><b>From:</b> ")).toBe(true);
      expect(rendered.richHtml).toContain("</blockquote><hr><p>Hello there</p>");
    });

    it("splits paragraphs on blank lines that carry spaces, tabs or NBSP, and keeps markup literal", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, htmlBody: null, textBody: "a\r\n \r\nb\n\t\nc\n\u00a0\n<p>&amp;</p>" },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.richHtml).toContain(
        "</blockquote><hr><p>a</p><p>b</p><p>c</p><p>&lt;p&gt;&amp;amp;&lt;/p&gt;</p>",
      );
      expect(rendered.text).toContain("a\r\n \r\nb\n\t\nc\n\u00a0\n&lt;p&gt;&amp;amp;&lt;/p&gt;");
    });

    it("falls back to classic when a text email has more paragraphs than the rich block budget", () => {
      const fits = renderEmailForDelivery(
        {
          ...BASE,
          htmlBody: null,
          textBody: Array.from({ length: 498 }, (_, i) => `p${i}`).join("\n\n"),
        },
        "html",
        "alerts@example.com",
        [],
      );
      const over = renderEmailForDelivery(
        {
          ...BASE,
          htmlBody: null,
          textBody: Array.from({ length: 499 }, (_, i) => `p${i}`).join("\n\n"),
        },
        "html",
        "alerts@example.com",
        [],
      );

      expect(fits.richHtml).toBeDefined();
      expect(over.richHtml).toBeUndefined();
    });

    describe("rich ineligibility reason", () => {
      const reasonFor = (
        overrides: Partial<ParsedEmail>,
        mode: RenderMode = "html",
        links: { filename: string; sizeBytes: number; url: string }[] = [],
      ): { richHtml?: string; richIneligibleReason?: string } =>
        renderEmailForDelivery(
          { ...BASE, textBody: null, htmlBody: null, ...overrides },
          mode,
          "alerts@example.com",
          links,
        );
      const wideTable = (columns: number): string => {
        const cells = (tag: string): string =>
          Array.from({ length: columns }, (_, i) => `<${tag}>C${i}</${tag}>`).join("");
        return `<table><tr>${cells("th")}</tr><tr>${cells("td")}</tr></table>`;
      };

      it.each([
        ["input_limit", `${"<i>x</i>".repeat(20_050)}`],
        ["text_limit", `<p>${"x".repeat(32_769)}</p>`],
        ["block_limit", "<p>x</p>".repeat(501)],
        ["column_limit", wideTable(21)],
        ["depth_limit", `<p>${"<b>".repeat(16)}deep${"</b>".repeat(16)}</p>`],
      ])("names %s for an HTML body that hit the limit", (reason, htmlBody) => {
        const rendered = reasonFor({ htmlBody });

        expect(rendered.richHtml).toBeUndefined();
        expect(rendered.richIneligibleReason).toBe(reason);
      });

      it.each(["html", "plaintext"] as const)(
        "handles a text body of ten million short lines in %s mode",
        (mode) => {
          const textBody = `first\r\n${"\r".repeat(10_000_000)}last`;
          const start = performance.now();
          const rendered = renderEmailForDelivery(
            { ...BASE, textBody },
            mode,
            "alerts@example.com",
            [],
          );

          expect(performance.now() - start).toBeLessThan(2_000);
          expect(rendered.text).toContain("first");
          expect(rendered.text).toContain("[... truncated]");
          // What is left would fit a rich message, but "last" was never read.
          expect(rendered.richHtml).toBeUndefined();
          expect(rendered.richIneligibleReason).toBe("input_limit");
        },
      );

      it("reports the first limit hit in check order", () => {
        const rendered = reasonFor({
          htmlBody: `<p>${"x".repeat(32_769)}</p>${wideTable(21)}`,
        });

        expect(rendered.richIneligibleReason).toBe("text_limit");
      });

      it.each([
        ["html", "text_limit", "x".repeat(32_769)],
        ["html", "block_limit", Array.from({ length: 501 }, (_, i) => `p${i}`).join("\n\n")],
        ["plaintext", "text_limit", "x".repeat(32_769)],
        ["plaintext", "block_limit", Array.from({ length: 501 }, (_, i) => `p${i}`).join("\n\n")],
      ] as const)("names the reason for a %s-mode text body over %s", (mode, reason, textBody) => {
        const rendered = reasonFor({ textBody }, mode);

        expect(rendered.richHtml).toBeUndefined();
        expect(rendered.richIneligibleReason).toBe(reason);
      });

      it("names delivery_budget when the header tips the text budget", () => {
        const headerText =
          "From: Sender <sender@example.com>\nTo: alerts@example.com\nSubject: Test Subject";
        const fits = reasonFor({ htmlBody: `<p>${"x".repeat(32_768 - headerText.length)}</p>` });
        const over = reasonFor({ htmlBody: `<p>${"x".repeat(32_769 - headerText.length)}</p>` });

        expect(fits.richHtml).toBeDefined();
        expect(fits.richIneligibleReason).toBeUndefined();
        expect(over.richHtml).toBeUndefined();
        expect(over.richIneligibleReason).toBe("delivery_budget");
      });

      it("names delivery_budget when the header tips the block budget", () => {
        const fits = reasonFor({ htmlBody: "<p>x</p>".repeat(498) });
        const over = reasonFor({ htmlBody: "<p>x</p>".repeat(499) });

        expect(fits.richIneligibleReason).toBeUndefined();
        expect(over.richIneligibleReason).toBe("delivery_budget");
      });

      it("names delivery_budget when the attachments section tips the block budget", () => {
        const link = [{ filename: "a.pdf", sizeBytes: 1, url: "https://example.net/dl/a" }];
        const without = reasonFor({ htmlBody: "<p>x</p>".repeat(498) });
        const withLink = reasonFor({ htmlBody: "<p>x</p>".repeat(498) }, "html", link);

        expect(without.richIneligibleReason).toBeUndefined();
        expect(withLink.richHtml).toBeUndefined();
        expect(withLink.richIneligibleReason).toBe("delivery_budget");
      });

      it("names delivery_budget when no attachment link fits the text budget", () => {
        const headerText =
          "From: Sender <sender@example.com>\nTo: alerts@example.com\nSubject: Test Subject";
        const rendered = reasonFor(
          { htmlBody: `<p>${"x".repeat(32_768 - 40 - headerText.length)}</p>` },
          "html",
          [{ filename: "a".repeat(40), sizeBytes: 1, url: "https://example.net/dl/a" }],
        );

        expect(rendered.richHtml).toBeUndefined();
        expect(rendered.richIneligibleReason).toBe("delivery_budget");
      });

      it.each([
        ["an HTML body", { htmlBody: "<p>Hello</p>" }, "html"],
        ["a text body", { textBody: "Hello" }, "html"],
        ["a plaintext-mode body", { textBody: "Hello" }, "plaintext"],
        ["an empty text body", { textBody: "   \n\n  " }, "html"],
        ["an empty HTML body", { htmlBody: "" }, "html"],
        ["no body", {}, "html"],
      ] as const)("gives no reason for %s that is rich or empty", (_name, overrides, mode) => {
        const rendered = reasonFor(overrides, mode);

        expect(rendered.richIneligibleReason).toBeUndefined();
      });
    });

    it("sends no rich frame for an empty body", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, htmlBody: null, textBody: "   \n\n  " },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.richHtml).toBeUndefined();
    });

    it("renders source links on the rich transport", () => {
      const rendered = renderEmailForDelivery(
        {
          ...BASE,
          textBody: null,
          htmlBody: '<p>Open <a href="https://example.com">report</a></p>',
        },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.text).toContain('<a href="https://example.com/">report</a>');
      expect(rendered.richHtml).toContain('<p>Open <a href="https://example.com/">report</a></p>');
    });

    it("linkifies bare URLs in rich output and leaves classic text to Telegram", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Open https://example.com/report.</p>" },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.text).toContain("Open https://example.com/report.");
      expect(rendered.text).not.toContain("<a href");
      expect(rendered.richHtml).toContain(
        '<p>Open <a href="https://example.com/report">https://example.com/report</a>.</p>',
      );
    });

    it("lists attachment links in a rich paragraph with the same URLs as classic", () => {
      const links = [
        { filename: "report.pdf", sizeBytes: 10, url: "https://example.net/dl/a" },
        { filename: "evil\nname\u0007.txt", sizeBytes: 10, url: "https://example.net/dl/b" },
      ];
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Body</p>" },
        "html",
        "alerts@example.com",
        links,
      );

      expect(rendered.text).toContain('<a href="https://example.net/dl/a">report.pdf</a>');
      expect(rendered.richHtml).toContain(
        '<p>Body</p><p><b>Attachments:</b><br><a href="https://example.net/dl/a">report.pdf</a>' +
          '<br><a href="https://example.net/dl/b">evil name .txt</a></p>',
      );
    });

    it("strips directional controls from attachment filenames", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Body</p>" },
        "html",
        "alerts@example.com",
        [{ filename: "invoice\u202efdp.exe", sizeBytes: 1, url: "https://example.net/dl/a" }],
      );

      expect(rendered.richHtml).toContain('<a href="https://example.net/dl/a">invoicefdp.exe</a>');
    });

    it("omits exactly the attachments that do not fit the remaining text budget", () => {
      // "Attachments:" is 12 characters and each entry costs 1 + name length, so
      // three 30-character names need 105 characters while two of them plus the
      // 20-character notice need 95. A budget of 100 keeps two and omits one.
      const headerText =
        "From: Sender <sender@example.com>\nTo: alerts@example.com\nSubject: Test Subject";
      const body = "x".repeat(32768 - 100 - headerText.length);
      const links = ["a", "b", "c"].map((letter) => ({
        filename: letter.repeat(30),
        sizeBytes: 1,
        url: `https://example.net/dl/${letter}`,
      }));
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: `<p>${body}</p>` },
        "html",
        "alerts@example.com",
        links,
      );

      expect(rendered.richHtml).toMatch(/dl\/a".*dl\/b".*<br>1 attachment omitted<\/p>$/);
      expect(rendered.richHtml).not.toContain("dl/c");
    });

    it("goes classic when not even one attachment link fits the rich text budget", () => {
      const headerText =
        "From: Sender <sender@example.com>\nTo: alerts@example.com\nSubject: Test Subject";
      const body = "x".repeat(32768 - 40 - headerText.length);
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: `<p>${body}</p>` },
        "html",
        "alerts@example.com",
        [{ filename: "a".repeat(40), sizeBytes: 1, url: "https://example.net/dl/a" }],
      );

      expect(rendered.richHtml).toBeUndefined();
      expect(rendered.text).toContain("/dl/a");
    });

    it("counts the attachments paragraph against the 500-block limit", () => {
      const htmlBody = "<p>x</p>".repeat(498);
      const link = [{ filename: "a.pdf", sizeBytes: 1, url: "https://example.net/dl/a" }];
      const without = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody },
        "html",
        "alerts@example.com",
        [],
      );
      const withLink = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody },
        "html",
        "alerts@example.com",
        link,
      );

      expect(without.richHtml).toBeDefined();
      expect(withLink.richHtml).toBeUndefined();
    });

    it("drops whole trailing attachments with a notice when the rich text budget is tight", () => {
      const links = Array.from({ length: 400 }, (_, i) => ({
        filename: `${"n".repeat(99)}${i}.bin`,
        sizeBytes: 10,
        url: `https://example.net/dl/${i}`,
      }));
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Body</p>" },
        "html",
        "alerts@example.com",
        links,
      );

      expect(rendered.richHtml).toBeDefined();
      expect(rendered.richHtml).toMatch(/<br>\d+ attachments omitted<\/p>$/);
      expect(rendered.richHtml).not.toContain("/dl/399");
      expect(rendered.richHtml).toContain('/dl/0"');
    });

    it("keeps an unbalanced closing bracket outside a linkified URL", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Open(https://example.com/report)</p>" },
        "html",
        "alerts@example.com",
        [],
      );

      expect(rendered.richHtml).toContain(
        '<p>Open(<a href="https://example.com/report">https://example.com/report</a>)</p>',
      );
    });

    it("renders attachment links on both transports", () => {
      const rendered = renderEmailForDelivery(
        { ...BASE, textBody: null, htmlBody: "<p>Report</p>" },
        "html",
        "alerts@example.com",
        [{ filename: "report.pdf", sizeBytes: 1, url: "https://example.com/dl/1" }],
      );

      expect(rendered.text).toContain("report.pdf");
      expect(rendered.richHtml).toContain(
        '<p>Report</p><p><b>Attachments:</b><br><a href="https://example.com/dl/1">report.pdf</a></p>',
      );
    });
  });

  describe("From header", () => {
    async function renderFrom(
      fromHeader: string,
      mode: RenderMode,
    ): Promise<ReturnType<typeof renderEmailForDelivery>> {
      return renderEmailForDelivery(await parseFrom(fromHeader), mode, "alerts@example.com", []);
    }

    it("shows a display name without mailparser's quotes on every transport", async () => {
      const html = await renderFrom('"GitHub" <noreply@github.com>', "html");
      const plain = await renderFrom('"GitHub" <noreply@github.com>', "plaintext");

      expect(html.text).toContain("<b>From:</b> GitHub &lt;noreply@github.com&gt;\n");
      expect(html.richHtml).toContain("<b>From:</b> GitHub &lt;noreply@github.com&gt;<br>");
      expect(plain.text.startsWith("From: GitHub <noreply@github.com>\n")).toBe(true);
      expect(plain.richHtml).toContain("<b>From:</b> GitHub &lt;noreply@github.com&gt;<br>");
      for (const output of [html.text, html.richHtml, plain.text, plain.richHtml]) {
        expect(output).not.toContain('"GitHub"');
      }
    });

    it("keeps the quotes on a name that could pass for an address", async () => {
      const plain = await renderFrom('"support@paypal.com" <attacker@evil.com>', "plaintext");

      expect(plain.text.startsWith('From: "support@paypal.com" <attacker@evil.com>\n')).toBe(true);
    });

    it("keeps the quotes on a name with a full-width at sign", async () => {
      const plain = await renderFrom(
        `${encodedWord("help\uff20bank.com")} <x@evil.com>`,
        "plaintext",
      );

      expect(plain.text.startsWith('From: "help\uff20bank.com" <x@evil.com>\n')).toBe(true);
    });

    it("keeps the quotes on a name-only From", async () => {
      const plain = await renderFrom("bank.com", "plaintext");

      expect(plain.text.startsWith('From: "bank.com"\n')).toBe(true);
    });

    it("shows unknown when the From header is empty", async () => {
      const plain = await renderFrom("", "plaintext");

      expect(plain.text.startsWith("From: unknown\n")).toBe(true);
    });

    it("shows unknown when there is no displayable sender", () => {
      const email = { ...BASE, headerFrom: null, headerFromDisplay: null, envelopeFrom: null };

      expect(renderEmail(email, "plaintext", "alerts@example.com", [])).toMatch(/^From: unknown\n/);
    });

    it("keeps an encoded line break in the name from forging a header line", async () => {
      const from = `${encodedWord("Alice\r\nSubject: forged")} <alice@example.com>`;
      const plain = await renderFrom(from, "plaintext");
      const html = await renderFrom(from, "html");

      const plainHeader = plain.text.split("\n\n")[0] ?? "";
      expect(plainHeader.split("\n")).toEqual([
        'From: "Alice Subject: forged" <alice@example.com>',
        "To: alerts@example.com",
        "Subject: Test Subject",
      ]);
      expect(html.text).toContain(
        '<blockquote><b>From:</b> "Alice Subject: forged" &lt;alice@example.com&gt;\n<b>To:</b>',
      );
      expect(html.richHtml).toContain(
        '<blockquote><b>From:</b> "Alice Subject: forged" &lt;alice@example.com&gt;<br><b>To:</b>',
      );
      for (const output of [plain.text, html.text, html.richHtml]) {
        expect(output).not.toContain("\nSubject: forged");
        expect(output).not.toContain("\r");
      }
    });

    it("strips directional overrides from the name", async () => {
      const from = `${encodedWord("Ali\u202eecilce")} <alice@example.com>`;
      const plain = await renderFrom(from, "plaintext");
      const html = await renderFrom(from, "html");

      expect(plain.text.startsWith("From: Aliecilce <alice@example.com>\n")).toBe(true);
      for (const output of [plain.text, plain.richHtml, html.text, html.richHtml]) {
        expect(output).not.toContain("\u202e");
      }
    });
  });
});

describe("renderPrivacyAlert", () => {
  async function alertLines(fromHeader: string): Promise<string[]> {
    const alert = renderPrivacyAlert(
      await parseFrom(fromHeader),
      "alerts@example.com",
      "https://mail.example.com/view/token",
      false,
    );
    return alert.split("\n");
  }

  it("names the sender's domain", async () => {
    expect(await alertLines('"GitHub" <noreply@github.com>')).toEqual([
      "<b>Private email alert</b>",
      "Alias: <code>alerts@example.com</code>",
      "Sender: github.com",
      "Subject: hidden by privacy mode",
      'Open: <a href="https://mail.example.com/view/token">view email</a>',
    ]);
  });

  it("takes the domain from the parsed address, not from the display name", async () => {
    const lines = await alertLines(`${encodedWord("Support <help@bank.com>")} <real@evil.com>`);

    expect(lines).toContain("Sender: evil.com");
    expect(lines.join("\n")).not.toContain("bank.com");
  });

  it("names the first sender's domain when From lists several addresses", async () => {
    expect(await alertLines('a@first.example, "B" <b@second.example>')).toContain(
      "Sender: first.example",
    );
  });

  it("shows unknown sender for a group From, whose members carry no single address", async () => {
    expect(await alertLines("Team: a@example.com;")).toContain("Sender: unknown sender");
  });

  it("does not let an encoded line break in a name-only From add a line", async () => {
    const lines = await alertLines(encodedWord("Bank\r\nSubject: Your account is locked"));

    expect(lines).toContain("Sender: unknown sender");
    expect(lines.filter((line) => line.startsWith("Subject:"))).toEqual([
      "Subject: hidden by privacy mode",
    ]);
  });

  it.each([
    ["a second at sign", "attacker@evil.com@bank.com"],
    ["a bracketed second at sign", "<attacker@evil.com@bank.com>"],
    ["a semicolon in the bracketed domain", "<x@bank.com;evil.com>"],
    ["a comma in the domain", "<x@bank,com>"],
    ["a domain that is only U+202E", "<a@\u202e>"],
    ["an encoded domain that is only U+202E", `${encodedWord("x <a@\u202e>")}`],
    ["a directional override inside the domain", "<alice@ali\u202eecilce.example>"],
    ["a zero-width space in the domain", "<a@bank\u200b.com>"],
    ["an encoded zero-width space in the domain", `${encodedWord("x <a@bank\u200b.com>")}`],
    ["a zero-width joiner in the domain", "<a@ba\u200dnk.com>"],
    ["a byte-order mark in the domain", "<a@ba\ufeffnk.com>"],
    ["full-width letters in the domain", "<a@\uff42\uff41\uff4e\uff4b.com>"],
    ["an address literal", "<a@[192.0.2.1]>"],
    ["a single-label domain", "<a@bank>"],
    ["an unterminated quoted local part", '<"a@bank.com>'],
  ])("shows unknown sender for an address with %s", async (_label, fromHeader) => {
    const lines = await alertLines(fromHeader);

    expect(lines).toContain("Sender: unknown sender");
    expect(lines.join("\n")).not.toMatch(/bank|evil|ecilce|\u202e|\u200b|\u200d|\ufeff/);
  });

  it("names the first address's domain when a semicolon splits an unbracketed From", async () => {
    // mailparser reads `x@bank.com;evil.com` as the address x@bank.com and a
    // second, name-only entry "evil.com".
    const lines = await alertLines("x@bank.com;evil.com");

    expect(lines).toContain("Sender: bank.com");
    expect(lines.join("\n")).not.toContain("evil.com");
  });

  it.each([
    ["a quoted local part holding an at sign", '"a@b"@bank.com', "bank.com"],
    ["a named quoted local part holding an at sign", '"Bank" <"a@b"@bank.com>', "bank.com"],
    ["an escaped quote in the quoted local part", '<"a\\"@"@bank.com>', "bank.com"],
    ["an IDN domain", "<a@b\u00fccher.example>", "b\u00fccher.example"],
    ["an uppercase domain", "<A@BANK.COM>", "bank.com"],
  ])("names the domain of %s", async (_label, fromHeader, domain) => {
    expect(await alertLines(fromHeader)).toContain(`Sender: ${domain}`);
  });

  it.each([
    ["a name", '"Just A Name"'],
    ["a name shaped like a domain", "bank.com"],
    ["a bracketed domain with no at sign", "<security.bank.com>"],
    ["a name with an empty address", '"bank.com" <>'],
    ["an encoded name shaped like a domain", encodedWord("bank.com")],
    ["a name with a zero-width prefix", "\u200bbank.com"],
    ["an encoded name shaped like an address", encodedWord("support@bank.com")],
    ["a name with a full-width at sign", "security\uff20bank.com"],
  ])("shows unknown sender for a name-only From: %s", async (_label, fromHeader) => {
    expect(await alertLines(fromHeader)).toContain("Sender: unknown sender");
  });

  it.each([
    ["no at sign", "Support <bank.com>"],
    ["nothing before the at sign", "<@bank.com>"],
    ["nothing after the at sign", "help@"],
  ])("shows unknown sender for an address with %s", async (_label, fromHeader) => {
    expect(await alertLines(fromHeader)).toContain("Sender: unknown sender");
  });

  it("treats an encoded-word-only From as a name, not an address", async () => {
    // Up to mailparser 3.9 a From made only of B-encoded words became an
    // address when the decoded text held one. Since 3.12 the decoded text stays
    // a display name (RFC 2047: an encoded-word never forms an address), so the
    // Sender line says unknown sender and the From line quotes the name.
    const email = await parseFrom(encodedWord("Support <help@bank.com>"));
    const alert = renderPrivacyAlert(email, "alerts@example.com", "https://x.example/v", false);
    const delivery = renderEmailForDelivery(email, "plaintext", "alerts@example.com", []);

    expect(alert.split("\n")).toContain("Sender: unknown sender");
    expect(delivery.text.startsWith('From: "Support <help@bank.com>"\n')).toBe(true);
  });

  it("shows unknown sender for an empty From", async () => {
    expect(await alertLines("")).toContain("Sender: unknown sender");
  });
});

describe("HTML bodies in plaintext mode", () => {
  const render = (htmlBody: string) =>
    renderEmail({ ...BASE, textBody: null, htmlBody }, "plaintext", "alerts@example.com", []);

  it("shows where links lead", () => {
    const text = render(
      '<p>Please <b><a href="https://example.com/confirm?a=1&amp;b=2">confirm</a> it</b> today.</p>' +
        '<ul><li><a href="https://example.com/help">Help</a></li></ul>' +
        '<table><tr><td>Order</td><td><a href="https://example.com/o/1">1</a></td></tr></table>',
    );
    expect(text).toContain("Please confirm [https://example.com/confirm?a=1&b=2] it today.");
    expect(text).toContain("• Help [https://example.com/help]");
    expect(text).toContain("Order: 1 [https://example.com/o/1]");
  });

  it("does not repeat a destination that the label already shows", () => {
    expect(
      render(
        '<p><a href="https://example.com/">https://example.com</a> ' +
          '<a href="mailto:a@example.com">a@example.com</a> <a href="javascript:x">plain</a></p>',
      ),
    ).toMatch(/\n\nhttps:\/\/example\.com a@example\.com plain$/);
  });
});

describe("choosing between the HTML and the text part", () => {
  const render = (parts: Partial<ParsedEmail>, mode: RenderMode) =>
    renderEmailForDelivery({ ...BASE, ...parts }, mode, "alerts@example.com", []);

  it.each([
    "<p><br></p>",
    "<div>&nbsp;</div>",
    "<div>&nbsp;&zwnj;&nbsp;&zwnj;&shy;</div>",
    "<hr>",
    '<img src="https://example.com/a.png">',
  ])("sends the text part on both transports when the HTML part shows nothing: %s", (htmlBody) => {
    const rendered = render({ htmlBody, textBody: "Code <482913>" }, "html");
    expect(rendered.text).toContain("Code &lt;482913&gt;");
    expect(rendered.richHtml).toContain("<p>Code &lt;482913&gt;</p>");
  });

  it("prefers an HTML part with content", () => {
    const rendered = render({ htmlBody: "<p>Code <b>482913</b></p>", textBody: "Text" }, "html");
    expect(rendered.text).toContain("Code <b>482913</b>");
    expect(rendered.text).not.toContain("Text");
    expect(rendered.richHtml).toContain("<p>Code <b>482913</b></p>");
  });

  it("sends the HTML part in plaintext mode when the text part shows nothing", () => {
    const rendered = render(
      { htmlBody: "<p>Code 482913</p>", textBody: " \n\u00a0\u200c\n" },
      "plaintext",
    );
    expect(rendered.text).toMatch(/\n\nCode 482913$/);
    expect(rendered.richHtml).toContain("<p>Code 482913</p>");
  });

  it("keeps the omission notice of cut HTML that shows nothing else", () => {
    const htmlBody = `${"<p></p>".repeat(150_000)}hello`;
    for (const mode of ["html", "plaintext"] as const) {
      const { text } = render({ htmlBody, textBody: " " }, mode);
      expect(text).toContain("[... content omitted]");
    }
    expect(render({ htmlBody, textBody: "Code 482913" }, "html").text).toContain("Code 482913");
  });
});

describe("messages cut at the length limit", () => {
  it.each(["plaintext", "html"] as const)("keeps characters whole in %s mode", (mode) => {
    // Two lengths, so that a cut falls inside a pair in one of them.
    for (const prefix of ["", "x"]) {
      const textBody = prefix + "\u{1F600}".repeat(4_000);
      const text = renderEmail({ ...BASE, textBody }, mode, "alerts@example.com", []);
      expect(text.length).toBeLessThanOrEqual(4096);
      expect(text).toContain("[... truncated]");
      expect(text).not.toMatch(/\p{Cs}/u);
    }
  });

  it("keeps the header, the notice and all attachment links around cut markup", () => {
    const links = ["a", "b"].map((name) => ({
      filename: `${name}.pdf`,
      sizeBytes: 1,
      url: `https://relay.example/d/${name}`,
    }));
    const item = (i: number) =>
      `<p><b>Heading ${i}</b> text <a href="https://example.com/${"q".repeat(60)}/${i}">More</a></p>`;
    const items = Array.from({ length: 60 }, (_, i) => item(i)).join("");
    for (const body of [items, `<p><b>${"word &amp; ".repeat(1_000)}</b></p>`]) {
      for (let padding = 0; padding < 150; padding++) {
        const htmlBody = `<p>${"x".repeat(padding)}</p>${body}`;
        const email = { ...BASE, textBody: null, htmlBody };
        for (const attachments of [[], links]) {
          const text = renderEmail(email, "html", "alerts@example.com", attachments);
          expect(text.length).toBeLessThanOrEqual(4096);
          expect(text.startsWith("<blockquote><b>From:</b>")).toBe(true);
          expect(text).toContain("[... truncated]");
          for (const { url } of attachments) expect(text).toContain(`<a href="${url}">`);
          expect(text.split("</blockquote>")[1]).not.toMatch(/&lt;|&amp;a/);
        }
      }
    }
  });
});
