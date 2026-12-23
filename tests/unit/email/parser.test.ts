import { createHash } from "crypto";
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "fs";
import { join } from "path";
import { escapeHtml, escapeHtmlAttribute } from "../../../src/utils/html.js";
import {
  parseEmail,
  sanitizeAttachmentContentType,
  sanitizeAttachmentFilename,
} from "../../../src/email/parser.js";
import { renderEmail } from "../../../src/email/renderer.js";

vi.mock("../../../src/utils/html.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../src/utils/html.js")>();
  return {
    ...original,
    escapeHtml: vi.fn(original.escapeHtml),
    escapeHtmlAttribute: vi.fn(original.escapeHtmlAttribute),
  };
});

function fixture(name: string) {
  return readFileSync(join(import.meta.dirname, "../../fixtures", name));
}

describe("parseEmail", () => {
  it("parses a simple plain-text email", async () => {
    const result = await parseEmail(fixture("simple.eml"), 500);
    expect(result.messageId).toBe("<unique-id-001@example.com>");
    expect(result.subject).toBe("Server alert - CPU high");
    expect(result.envelopeFrom).toBe("sender@example.com");
    expect(result.textBody).toContain("CPU usage has exceeded 90%");
    expect(result.htmlBody).toBeNull();
    expect(result.attachments).toHaveLength(0);
    expect(result.rawSizeBytes).toBe(500);
  });

  it("parses a multipart/alternative email", async () => {
    const buf = fixture("html-rich.eml");
    const result = await parseEmail(buf, buf.length);
    expect(result.subject).toBe("Weekly Digest");
    expect(result.textBody).toContain("plain text version");
    expect(result.htmlBody).toContain("<b>HTML</b>");
  });

  it("computes body sha256 deterministically", async () => {
    const buf = fixture("simple.eml");
    const r1 = await parseEmail(buf, buf.length);
    const r2 = await parseEmail(buf, buf.length);
    expect(r1.bodySha256).toBe(r2.bodySha256);
    expect(r1.bodySha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("handles emails without Content-Type header", async () => {
    const result = await parseEmail(fixture("no-content-type.eml"), 100);
    expect(result.subject).toBe("Legacy alert");
    expect(result.textBody).toContain("Plain text without MIME headers");
  });

  it("decodes UTF-8 encoded subject", async () => {
    const buf = fixture("unicode.eml");
    const result = await parseEmail(buf, buf.length);
    expect(result.subject).toContain("Сервер");
  });

  it.each(["Content-Type:", "Content-Type: ;", "Content-Type: ; name=x"])(
    "parses an attachment whose header is %j",
    async (header) => {
      const raw = Buffer.from(
        [
          "From: sender@example.com",
          "Subject: odd attachment",
          'Content-Type: multipart/mixed; boundary="b"',
          "",
          "--b",
          "Content-Type: text/plain",
          "",
          "body",
          "--b",
          header,
          'Content-Disposition: attachment; filename="z.pdf"',
          "",
          "data",
          "--b--",
          "",
        ].join("\r\n"),
      );
      const result = await parseEmail(raw, raw.length);
      expect(result.textBody).toContain("body");
      expect(result.attachments).toHaveLength(1);
      expect(result.attachments[0]?.filename).toBe("z.pdf");
      expect(result.attachments[0]?.contentType).toBe("application/octet-stream");
    },
  );

  it("extracts envelope from from the From header", async () => {
    const result = await parseEmail(fixture("simple.eml"), 100);
    expect(result.envelopeFrom).toBe("sender@example.com");
  });

  it("keeps mailparser's From text for storage and adds an unquoted display form", async () => {
    const raw = Buffer.from(
      'From: "GitHub" <noreply@github.com>\r\nTo: alerts@example.com\r\nSubject: s\r\n\r\nBody',
    );
    const result = await parseEmail(raw, raw.length);
    expect(result.headerFrom).toBe('"GitHub" <noreply@github.com>');
    expect(result.headerFromDisplay).toBe("GitHub <noreply@github.com>");
    expect(result.headerFromEmail).toBe("noreply@github.com");
    expect(result.headerFromDomain).toBe("github.com");
  });

  it("leaves bodySha256 null for empty-body emails with missing headers", async () => {
    const raw = Buffer.from("Subject:\r\n\r\n");
    const result = await parseEmail(raw, raw.length);

    expect(result.envelopeFrom).toBeNull();
    expect(result.headerFrom).toBeNull();
    expect(result.headerFromDisplay).toBeNull();
    expect(result.textBody).toBeNull();
    expect(result.htmlBody).toBeNull();
    expect(result.attachments).toEqual([]);
    // Empty body short-circuits dedup to avoid collapsing unrelated attachment-only emails.
    expect(result.bodySha256).toBeNull();
  });

  it("hashes HTML-only bodies and defaults unnamed attachments", async () => {
    const html = "<p>Hello</p>";
    const attachment = Buffer.from("abc");
    const raw = Buffer.from(
      [
        'From: "Sender" <sender@example.com>',
        "Message-ID: <msg-1@example.com>",
        "Subject: HTML only",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: text/html; charset=utf-8",
        "",
        html,
        "--b",
        "Content-Type: application/octet-stream",
        "Content-Disposition: attachment",
        "Content-Transfer-Encoding: base64",
        "",
        attachment.toString("base64"),
        "--b--",
        "",
      ].join("\r\n"),
    );

    const result = await parseEmail(raw, raw.length);

    expect(result.envelopeFrom).toBe("sender@example.com");
    expect(result.headerFrom).toBe('"Sender" <sender@example.com>');
    expect(result.headerFromDisplay).toBe("Sender <sender@example.com>");
    expect(result.textBody).toBeNull();
    expect(result.htmlBody?.trim()).toBe(html);
    expect(result.bodySha256).toBe(
      createHash("sha256")
        .update(result.htmlBody ?? "")
        .digest("hex"),
    );
    expect(result.attachments).toEqual([
      {
        filename: "attachment",
        contentType: "application/octet-stream",
        sizeBytes: 3,
        content: attachment,
        sha256: createHash("sha256").update(attachment).digest("hex"),
      },
    ]);
  });
});

// attachments.original_filename is varchar(255), content_type varchar(127);
// Postgres counts code points and rejects NUL bytes in text.
describe("attachment metadata limits", () => {
  const codePoints = (value: string) => Array.from(value).length;
  const NUL = String.fromCharCode(0);
  const EMOJI = String.fromCodePoint(0x1f600);

  it("leaves names and types within the column limits untouched", () => {
    expect(sanitizeAttachmentFilename("report.pdf")).toBe("report.pdf");
    expect(sanitizeAttachmentFilename("")).toBe("");
    expect(sanitizeAttachmentFilename("a".repeat(251) + ".pdf")).toBe("a".repeat(251) + ".pdf");
    // 255 code points, 510 UTF-16 units: still fits the column.
    expect(sanitizeAttachmentFilename(EMOJI.repeat(255))).toBe(EMOJI.repeat(255));
    expect(sanitizeAttachmentContentType("application/pdf")).toBe("application/pdf");
    expect(sanitizeAttachmentContentType("a".repeat(127))).toBe("a".repeat(127));
  });

  it("strips NUL bytes", () => {
    expect(sanitizeAttachmentFilename(`re${NUL}port.pdf${NUL}`)).toBe("report.pdf");
    expect(sanitizeAttachmentFilename(NUL + NUL)).toBe("attachment");
    expect(sanitizeAttachmentContentType(`application/${NUL}pdf`)).toBe("application/pdf");
  });

  it("truncates a long filename to 255 characters and keeps the extension", () => {
    expect(sanitizeAttachmentFilename("a".repeat(300) + ".pdf")).toBe("a".repeat(251) + ".pdf");
    expect(sanitizeAttachmentFilename("a".repeat(300))).toBe("a".repeat(255));
  });

  it("does not keep an extension that is not one", () => {
    // Leading dot, trailing dot, or a tail too long to be an extension.
    expect(sanitizeAttachmentFilename("." + "a".repeat(300))).toBe("." + "a".repeat(254));
    expect(sanitizeAttachmentFilename("a".repeat(300) + ".")).toBe("a".repeat(255));
    expect(sanitizeAttachmentFilename("a." + "b".repeat(300))).toBe("a." + "b".repeat(253));
  });

  it("never splits a surrogate pair", () => {
    const name = sanitizeAttachmentFilename(EMOJI.repeat(300) + ".png");
    expect(name).toBe(EMOJI.repeat(251) + ".png");
    expect(codePoints(name)).toBe(255);

    const type = sanitizeAttachmentContentType("x/" + EMOJI.repeat(200));
    expect(type).toBe("x/" + EMOJI.repeat(125));
    expect(codePoints(type)).toBe(127);
  });

  it("caps a long content type at 127 characters", () => {
    expect(sanitizeAttachmentContentType("application/" + "x".repeat(200))).toBe(
      "application/" + "x".repeat(115),
    );
  });

  it("applies the limits to parsed attachments", async () => {
    const longName = "n".repeat(300) + ".txt";
    const raw = Buffer.from(
      [
        "From: sender@example.com",
        "To: alerts@example.com",
        "Subject: Long name",
        "MIME-Version: 1.0",
        'Content-Type: multipart/mixed; boundary="b1"',
        "",
        "--b1",
        "Content-Type: text/plain",
        "",
        "body",
        "--b1",
        `Content-Type: application/${"x".repeat(200)}; name="${longName}"`,
        `Content-Disposition: attachment; filename="${longName}"`,
        "Content-Transfer-Encoding: base64",
        "",
        Buffer.from("hello").toString("base64"),
        "--b1--",
        "",
      ].join("\r\n"),
    );

    const result = await parseEmail(raw, raw.length);

    expect(result.attachments).toHaveLength(1);
    const [att] = result.attachments;
    expect(att?.filename).toBe("n".repeat(251) + ".txt");
    expect(att?.contentType).toBe("application/" + "x".repeat(115));
    expect(att?.content.toString()).toBe("hello");
  });
});

describe("parseEmail field bounds", () => {
  function mail(headers: string[], body = "body"): Buffer {
    return Buffer.from([...headers, "", body].join("\r\n"));
  }

  it.each([
    ["a@example.com", "example.com"],
    ['"x@other.example"@example.com', "example.com"],
    ['"x\\"@other.example"@example.com', "example.com"],
    ["a@other.example@example.com", null],
  ])("takes the From domain of %s as %s", async (from, domain) => {
    const raw = mail([`From: ${from}`]);
    expect((await parseEmail(raw, raw.length)).headerFromDomain).toBe(domain);
  });

  it("keeps a Message-ID of 998 bytes and hashes a longer one", async () => {
    const parse = async (length: number) => {
      const id = `<${"m".repeat(length - 2)}>`;
      const raw = mail(["From: a@example.com", `Message-ID: ${id}`]);
      return { id, messageId: (await parseEmail(raw, raw.length)).messageId };
    };
    const kept = await parse(998);
    expect(kept.messageId).toBe(kept.id);

    const hashed = await parse(999);
    const digest = createHash("sha256").update(hashed.id).digest("hex");
    expect(hashed.messageId).toBe(`<sha256:${digest}>`);
    expect((await parse(999)).messageId).toBe(hashed.messageId);
    expect((await parse(1000)).messageId).not.toBe(hashed.messageId);
  });

  it("removes NUL characters from the stored fields", async () => {
    const raw = mail([
      "From: =?utf-8?q?Na=00me?= <a@example.com>",
      "Subject: =?utf-8?q?Hel=00lo?=",
      "Message-ID: =?utf-8?q?<i=00d@example.com>?=",
    ]);
    const result = await parseEmail(raw, raw.length);
    expect(result.subject).toBe("Hello");
    expect(result.headerFrom).toBe('"Name" <a@example.com>');
    expect(result.headerFromDisplay).toBe("Name <a@example.com>");
    expect(result.messageId).toBe("<id@example.com>");
    expect(JSON.stringify(result)).not.toContain("\\u0000");
  });

  it("caps an oversized From at 320 whole characters", async () => {
    const name = Buffer.from("\u{1F600}".repeat(400)).toString("base64");
    const raw = mail([`From: =?utf-8?b?${name}?= <${"a".repeat(400)}@example.com>`]);
    const result = await parseEmail(raw, raw.length);
    expect(Array.from(result.headerFrom ?? "")).toHaveLength(320);
    expect(result.headerFrom).not.toMatch(/\p{Cs}/u);
    expect(result.envelopeFrom).toBe("a".repeat(320));
    // The identity allow rules match is not cut.
    expect(result.headerFromEmail).toBe(`${"a".repeat(400)}@example.com`);
  });

  it("hashes a large HTML-only body as it is", async () => {
    const html = `<p>${"x".repeat(1_000_000)}</p>`;
    const raw = mail(["From: a@example.com", "Content-Type: text/html"], html);
    const result = await parseEmail(raw, raw.length);
    expect(result.textBody).toBeNull();
    expect(result.htmlBody).toBe(html);
    expect(result.bodySha256).toBe(createHash("sha256").update(html).digest("hex"));
  });

  it("has no author when there is more than one From field", async () => {
    const raw = mail(["From: a@example.com", "From: b@example.com"]);
    const result = await parseEmail(raw, raw.length);
    expect(result.headerFromEmail).toBeNull();
    expect(result.headerFromDomain).toBeNull();
  });
});

describe("mail with both HTML and text parts", () => {
  const FOOTER = "You get this mail because you subscribed.";

  function multipart(subtype: string, ...parts: [type: string, body: string][]) {
    const raw = Buffer.from(
      [
        "From: a@example.com",
        `Content-Type: multipart/${subtype}; boundary=b`,
        "",
        ...parts.flatMap(([type, body]) => ["--b", `Content-Type: ${type}`, "", body]),
        "--b--",
        "",
      ].join("\r\n"),
    );
    return parseEmail(raw, raw.length);
  }

  const news = (text: string) => `<h1>News</h1>${`<p>${text}</p>`.repeat(50_000)}`;

  it("keeps a large HTML body above a short text footer in both render modes", async () => {
    const email = await multipart(
      "mixed",
      ["text/html", news("first story")],
      ["text/plain", FOOTER],
    );
    expect(email.htmlBody).toContain("first story");
    expect(email.htmlBody).toContain(FOOTER);
    for (const mode of ["plaintext", "html"] as const) {
      expect(renderEmail(email, mode, "alerts@example.com", [])).toContain("first story");
    }
  });

  it("shows a short HTML part and the text footer in both render modes", async () => {
    const email = await multipart("mixed", ["text/html", "<p>Hello</p>"], ["text/plain", FOOTER]);
    for (const mode of ["plaintext", "html"] as const) {
      const text = renderEmail(email, mode, "alerts@example.com", []);
      expect(text).toMatch(new RegExp(`Hello\\s+${FOOTER}$`));
    }
  });

  it("uses the text alternative in plaintext mode", async () => {
    const email = await multipart(
      "alternative",
      ["text/plain", "Plain hello"],
      ["text/html", "<p>HTML hello</p>"],
    );
    expect(renderEmail(email, "plaintext", "alerts@example.com", [])).toContain("Plain hello");
  });

  it("shows an HTML part after a text part in both render modes", async () => {
    const email = await multipart("mixed", ["text/plain", "Intro"], ["text/html", "<p>Hello</p>"]);
    for (const mode of ["plaintext", "html"] as const) {
      const text = renderEmail(email, mode, "alerts@example.com", []);
      expect(text).toMatch(/Intro\s+Hello$/);
    }
  });

  it("builds no message markup while it parses", async () => {
    const html =
      "<h1>News</h1><p>See https://example.com <code>a</code></p><ul><li>One</ul>" +
      '<a href="https://example.com/a"><p>One</p><p>Two</p></a><img alt="Chart">' +
      "<table><tr><th>A<th>B<tr><td>1<td>2</table><blockquote><table><tr><td>x</table></blockquote>";
    const blank = '<a href="https://example.com/a"><p> </p></a>';
    for (const mock of [escapeHtml, escapeHtmlAttribute]) vi.mocked(mock).mockClear();
    const mixed = await multipart("mixed", ["text/html", html], ["text/plain", FOOTER]);
    await multipart("mixed", ["text/html", html.replace("<img", "<b")]);
    const empty = await multipart("mixed", ["text/html", blank]);
    expect(escapeHtml).not.toHaveBeenCalled();
    expect(escapeHtmlAttribute).not.toHaveBeenCalled();
    expect(mixed.textBody).toContain("Two [https://example.com/a]");
    expect(empty.bodySha256).toBeNull();
  });

  describe("body hash", () => {
    const hash = async (subtype: string, html: string, text = FOOTER) =>
      (await multipart(subtype, ["text/plain", text], ["text/html", html])).bodySha256;

    it("is that of the text when the text is a full version of the mail", async () => {
      const expected = createHash("sha256").update(FOOTER).digest("hex");
      expect(await hash("alternative", '<img src="https://example.com/1">')).toBe(expected);
      expect(await hash("alternative", '<img src="https://example.com/2">')).toBe(expected);
    });

    it("covers HTML that has no text version", async () => {
      expect(await hash("mixed", news("one"))).toBe(await hash("mixed", news("one")));
      expect(await hash("mixed", news("one"))).not.toBe(await hash("mixed", news("two")));
      expect(await hash("mixed", news("one"))).not.toBe(await hash("mixed", news("one"), "Other"));
    });

    it("is missing for HTML that shows nothing", async () => {
      const htmlOnly = async (html: string) => {
        const raw = Buffer.from(`Content-Type: text/html\r\n\r\n${html}`);
        return (await parseEmail(raw, raw.length)).bodySha256;
      };
      expect(await htmlOnly("<html><body> </body></html>")).toBeNull();
      expect(await htmlOnly('<img src="https://example.com/1">')).not.toBeNull();
      expect(await htmlOnly("<p>Hi</p>")).not.toBeNull();
    });
  });
});
