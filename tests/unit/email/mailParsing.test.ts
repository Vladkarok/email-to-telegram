import { afterEach, describe, expect, it, vi } from "vitest";
import type { ParsedMail } from "mailparser";

const mockSimpleParser = vi.hoisted(() => vi.fn());
vi.mock("mailparser", async (importOriginal) => {
  const original = await importOriginal<typeof import("mailparser")>();
  mockSimpleParser.mockImplementation(original.simpleParser as (...args: unknown[]) => unknown);
  return { ...original, simpleParser: mockSimpleParser };
});

const {
  MAIL_PARSE_TIMEOUT_MS,
  MAX_HEADER_BLOCK_BYTES,
  MAX_PART_DEPTH,
  MAX_TEXT_BYTES,
  MAX_TEXT_LENGTH_TO_CONVERT,
  MAX_TEXT_LINES,
  MAX_TOTAL_HEADER_BYTES,
  MAX_UNSTREAMED_TEXT_BYTES,
  MailParseTimeoutError,
  UnparseableEmailError,
  comparableDomain,
  fromMailboxes,
  isSameMailbox,
  mailboxDomain,
  parseMail,
} = await import("../../../src/email/mailParsing.js");

const RAW = Buffer.from("From: a@example.com\r\nSubject: hi\r\n\r\nbody");

function deferred() {
  let resolve!: (mail: ParsedMail) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<ParsedMail>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("parseMail", () => {
  afterEach(() => {
    vi.useRealTimers();
    mockSimpleParser.mockClear();
  });

  const part = (headers: string, body: string | Buffer) =>
    Buffer.concat([
      Buffer.from(`--b\r\n${headers}\r\n\r\n`),
      Buffer.from(body),
      Buffer.from("\r\n"),
    ]);
  const multipart = (subtype: string, ...parts: Buffer[]) =>
    Buffer.concat([
      Buffer.from(`Content-Type: multipart/${subtype}; boundary=b\r\n\r\n`),
      ...parts,
      Buffer.from("--b--\r\n"),
    ]);
  const TEXT = "Content-Type: text/plain";
  const HTML = "Content-Type: text/html";
  const CSV = "Content-Type: text/csv\r\nContent-Disposition: attachment; filename=a.csv";
  const BASE64 = "Content-Transfer-Encoding: base64";

  describe("size of text and HTML parts", () => {
    const lines = (count: number) => "\n".repeat(count);

    it("bounds mail parsing work by the number of lines", async () => {
      await expect(
        parseMail(Buffer.from(`${TEXT}\r\n\r\n${lines(MAX_TEXT_LINES)}`)),
      ).resolves.toBeDefined();
      await expect(
        parseMail(Buffer.from(`${TEXT}\r\n\r\n${lines(MAX_TEXT_LINES + 1)}`)),
      ).rejects.toMatchObject({ name: "UnparseableEmailError", cause: { code: "EMAXLEN" } });
    });

    it("counts the lines of all parts after decoding", async () => {
      const half = lines(MAX_TEXT_LINES / 2 + 1);
      const encoded = Buffer.from(half).toString("base64");
      const mail = (...parts: Buffer[]) => parseMail(multipart("mixed", ...parts));
      await expect(mail(part(`${TEXT}\r\n${BASE64}`, encoded))).resolves.toBeDefined();
      await expect(
        mail(part(`${TEXT}\r\n${BASE64}`, encoded), part(HTML, half)),
      ).rejects.toBeInstanceOf(UnparseableEmailError);
    });

    it("counts the lines of encoded text", async () => {
      const mail = (count: number) =>
        parseMail(Buffer.from(`${TEXT}\r\n${BASE64}\r\n\r\n${"YWJj\r\n".repeat(count)}`));
      const accepted = await mail(1000);
      expect(accepted.text).toBe("abc".repeat(1000));
      await expect(mail(MAX_TEXT_LINES + 1)).rejects.toBeInstanceOf(UnparseableEmailError);
    });

    const text = (bytes: number, unit = "x".repeat(99) + "\n") =>
      unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);

    it("bounds the bytes of all text and HTML parts together", async () => {
      const mail = (...sizes: number[]) =>
        parseMail(
          multipart("mixed", ...sizes.map((size, i) => part(i % 2 ? HTML : TEXT, text(size)))),
        );
      const half = MAX_TEXT_BYTES / 2;
      await expect(mail(half, half - 10)).resolves.toBeDefined();
      await expect(mail(half, half + 10)).rejects.toBeInstanceOf(UnparseableEmailError);
    });

    it("counts text in another charset as UTF-8", async () => {
      // One byte each in windows-1251, two in UTF-8.
      const letters = (bytes: number) => Buffer.alloc(bytes, 0xe0);
      const mail = (bytes: number) =>
        parseMail(
          multipart(
            "mixed",
            ...Array.from({ length: 4 }, () =>
              part(`${TEXT}; charset=windows-1251`, letters(bytes / 4)),
            ),
          ),
        );
      const accepted = await mail(MAX_TEXT_BYTES / 2 - 100);
      expect(accepted.text?.startsWith("ааа")).toBe(true);
      await expect(mail(MAX_TEXT_BYTES / 2 + 100)).rejects.toBeInstanceOf(UnparseableEmailError);
    });

    it("counts the text of all parts as it is after replacing invalid bytes", async () => {
      // One byte each as sent, three as U+FFFD.
      const invalid = (bytes: number) => part(TEXT, Buffer.alloc(bytes, 0x80));
      const third = MAX_TEXT_BYTES / 3;
      const mail = (extra: number) =>
        parseMail(
          multipart("alternative", invalid(third / 2), invalid(third / 2 + extra), part(HTML, "x")),
        );
      await expect(mail(-10)).resolves.toBeDefined();
      await expect(mail(10)).rejects.toMatchObject({
        name: "UnparseableEmailError",
        cause: { code: "EMAXLEN" },
      });
    });

    it("counts encoded bytes that give no text", async () => {
      const mail = (encoding: string, junk: string) =>
        parseMail(Buffer.from(`${TEXT}\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${junk}`));
      const spaces = (count: number) => " ".repeat(count);
      await expect(mail("base64", spaces(MAX_TEXT_BYTES))).resolves.toBeDefined();
      await expect(mail("base64", spaces(MAX_TEXT_BYTES * 1.4))).rejects.toBeInstanceOf(
        UnparseableEmailError,
      );
      await expect(mail("quoted-printable", spaces(MAX_TEXT_BYTES * 3.1))).rejects.toBeInstanceOf(
        UnparseableEmailError,
      );
    });

    it.each([
      ["quoted-printable", `${"=D1=97".repeat(12)}=\r\n`, 24],
      ["base64", `${Buffer.from("ї".repeat(27)).toString("base64")}\r\n`, 54],
    ])("accepts a text within the limit in %s", async (encoding, line, bytesPerLine) => {
      const count = Math.floor(MAX_TEXT_BYTES / bytesPerLine);
      const mail = await parseMail(
        Buffer.from(
          `${TEXT}; charset=utf-8\r\nContent-Transfer-Encoding: ${encoding}\r\n\r\n${line.repeat(count)}`,
        ),
      );
      expect(mail.text).toBe("ї".repeat((count * bytesPerLine) / 2));
    });

    it.each(["iso-2022-jp", "ISO-2022-JP", "jis"])(
      "bounds text in %s, which is converted in one piece",
      async (charset) => {
        const mail = (bytes: number) =>
          parseMail(
            Buffer.from(
              `${TEXT}; charset=${charset}\r\n\r\n\x1b$B$"\x1b(B ${text(bytes - 9)}`,
              "latin1",
            ),
          );
        const accepted = await mail(MAX_UNSTREAMED_TEXT_BYTES / 4);
        expect(accepted.text?.startsWith("あ x")).toBe(true);
        await expect(mail(MAX_UNSTREAMED_TEXT_BYTES + 1)).rejects.toBeInstanceOf(
          UnparseableEmailError,
        );
      },
    );

    it("keeps an attachment with many short lines", async () => {
      const csv = "1,2\r\n".repeat(MAX_TEXT_LINES + 1);
      const mail = await parseMail(multipart("mixed", part(TEXT, "hi"), part(CSV, csv)));
      expect(mail.text).toBe("hi");
      expect(mail.attachments[0]?.size).toBe(csv.length);
    });
  });

  describe("size of header blocks", () => {
    const field = (bytes: number) => `X-Long: ${"x".repeat(bytes - "X-Long: \r\n".length)}\r\n`;

    it("accepts a long header block and refuses a longer one", async () => {
      const mail = (bytes: number) => parseMail(Buffer.from(`${field(bytes)}\r\nbody`));
      await expect(mail(MAX_HEADER_BLOCK_BYTES - 100)).resolves.toMatchObject({ text: "body" });
      await expect(mail(MAX_HEADER_BLOCK_BYTES + 1)).rejects.toBeInstanceOf(UnparseableEmailError);
    });

    it("bounds the header blocks of all parts together", async () => {
      const count = 4;
      const mail = (bytes: number) =>
        parseMail(
          multipart(
            "mixed",
            ...Array.from({ length: count }, () => part(`${field(bytes)}${TEXT}`, "x")),
          ),
        );
      await expect(mail(MAX_TOTAL_HEADER_BYTES / count - 100)).resolves.toBeDefined();
      await expect(mail(MAX_TOTAL_HEADER_BYTES / count)).rejects.toMatchObject({
        name: "UnparseableEmailError",
        cause: { message: expect.stringContaining("bytes of headers") as string },
      });
    });
  });

  describe("depth of nested parts", () => {
    const nested = (levels: number) => {
      const open = Array.from(
        { length: levels },
        (_, i) => `Content-Type: multipart/mixed; boundary=b${i}\r\n\r\n--b${i}\r\n`,
      );
      const close = Array.from({ length: levels }, (_, i) => `\r\n--b${levels - 1 - i}--`);
      return Buffer.from(`${open.join("")}${TEXT}\r\n\r\nhello${close.join("")}\r\n`);
    };

    it("accepts nested parts up to a limit", async () => {
      await expect(parseMail(nested(MAX_PART_DEPTH))).resolves.toMatchObject({ text: "hello" });
      await expect(parseMail(nested(MAX_PART_DEPTH + 1))).rejects.toMatchObject({
        name: "UnparseableEmailError",
        cause: { message: expect.stringContaining("levels deep") as string },
      });
    });

    it("refuses very deep nesting early", async () => {
      const start = performance.now();
      await expect(parseMail(nested(995))).rejects.toBeInstanceOf(UnparseableEmailError);
      expect(performance.now() - start).toBeLessThan(1_000);
    });
  });

  it("leaves links to inline images as they are", async () => {
    const html = '<img src="cid:logo">';
    const image = `Content-Type: image/png\r\nContent-ID: <logo>\r\n${BASE64}`;
    const mail = await parseMail(multipart("related", part(HTML, html), part(image, "AAAA")));
    expect(mail.html).toBe(html);
    expect(mail.attachments).toHaveLength(1);
  });

  describe("text and HTML versions of the body", () => {
    const nested = (boundary: string, subtype: string, ...parts: Buffer[]) =>
      part(
        `Content-Type: multipart/${subtype}; boundary=${boundary}`,
        Buffer.concat([
          ...parts.map((each) =>
            Buffer.from(each.toString().replace("--b\r\n", `--${boundary}\r\n`)),
          ),
          Buffer.from(`--${boundary}--`),
        ]),
      );
    const alternative = (...parts: Buffer[]) => nested("c", "alternative", ...parts);
    const mixed = (...parts: Buffer[]) => nested("d", "mixed", ...parts);
    const text = (value: string) => part(TEXT, value);
    const html = (value: string) => part(HTML, value);
    const embedded = (value: string) =>
      part(
        "Content-Type: message/rfc822\r\nContent-Disposition: inline",
        `Subject: Inner\r\n${value}`,
      );
    const br = "<br/>\n";

    it.each<[string, Buffer, { text?: string; html?: string; fromText: boolean }]>([
      [
        "a text part",
        Buffer.from(`${TEXT}\r\n\r\nText`),
        { text: "Text", html: undefined, fromText: true },
      ],
      [
        "an HTML part",
        Buffer.from(`${HTML}\r\n\r\n<p>Html</p>`),
        { text: "", html: "<p>Html</p>", fromText: false },
      ],
      [
        "alternatives",
        multipart("alternative", text("Text"), html("<p>Html</p>")),
        { text: "Text", html: "<p>Html</p>", fromText: true },
      ],
      [
        "alternatives with a blank text",
        multipart("alternative", text(" \r\n"), html("<p>Html</p>")),
        { text: "", html: "<p>Html</p>", fromText: false },
      ],
      [
        "a text after HTML",
        multipart("mixed", html("<p>Html</p>"), text("Footer")),
        { text: "Html\nFooter", html: `<p>Html</p>${br}<p>Footer</p>`, fromText: false },
      ],
      [
        "an HTML part after a text alternative",
        multipart("mixed", alternative(text("Text")), html("<p>Html</p>")),
        { text: "Text\nHtml", html: `<p>Text</p>${br}<p>Html</p>`, fromText: false },
      ],
      [
        "a text after an HTML alternative",
        multipart("mixed", alternative(html("<p>Html</p>")), text("Footer")),
        { text: "Html\nFooter", html: `<p>Html</p>${br}<p>Footer</p>`, fromText: false },
      ],
      [
        "a text after both alternatives",
        multipart("mixed", alternative(text("Text"), html("<p>Html</p>")), text("Footer")),
        { text: "Text\nFooter", html: `<p>Html</p>${br}<p>Footer</p>`, fromText: true },
      ],
      [
        "a footer inside the HTML alternative",
        multipart("alternative", text("Text"), mixed(html("<p>Html</p>"), text("Footer"))),
        { text: "Text\nFooter", html: `<p>Html</p>${br}<p>Footer</p>`, fromText: true },
      ],
      [
        "a footer inside the only alternative",
        multipart("alternative", mixed(html("<p>Html</p>"), text("Footer"))),
        { text: "Html\nFooter", html: `<p>Html</p>${br}<p>Footer</p>`, fromText: false },
      ],
      [
        "an embedded message",
        multipart("mixed", text("Text"), embedded(`${TEXT}\r\n\r\nInner text`)),
        { text: "Text\n\nSubject: Inner\n\nInner text", html: undefined, fromText: true },
      ],
    ])("has every part in both: %s", async (_, raw, expected) => {
      const mail = await parseMail(raw);
      expect(mail.text).toBe(expected.text);
      expect(mail.html || undefined).toBe(expected.html);
      expect(mail.textConversionError === undefined).toBe(expected.fromText);
    });

    it("shows the headers of an embedded message in the HTML body", async () => {
      const mail = await parseMail(
        multipart("mixed", html("<p>Html</p>"), embedded(`${TEXT}\r\n\r\nInner text`)),
      );
      expect(mail.html).toMatch(/^<p>Html<\/p>[^]*Inner[^]*<p>Inner text<\/p>$/);
      expect(mail.text).toMatch(/^Html\n[^]*Subject: Inner\n\nInner text$/);
    });
  });

  it("keeps a plain text part next to an HTML part in the HTML body", async () => {
    const mail = await parseMail(
      multipart(
        "mixed",
        part(HTML, "<p>Hello</p>"),
        part(TEXT, "List footer <a&b> https://example.com"),
      ),
    );
    expect(mail.html).toBe(
      "<p>Hello</p><br/>\n<p>List footer &lt;a&amp;b&gt; https://example.com</p>",
    );
  });

  describe("text part conversion", () => {
    const withHtmlPart = (text: string) =>
      parseMail(
        Buffer.from(
          "Content-Type: multipart/mixed; boundary=b\r\n\r\n" +
            "--b\r\nContent-Type: text/html\r\n\r\n<i>html</i>\r\n" +
            `--b\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n--b--\r\n`,
        ),
      );

    it("escapes only markup and leaves quotes and non-ASCII text alone", async () => {
      expect((await withHtmlPart(`Привіт, "d'Or" <b>&amp;`)).html).toBe(
        `<i>html</i><br/>\n<p>Привіт, "d'Or" &lt;b&gt;&amp;amp;</p>`,
      );
    });

    it("keeps paragraphs and line breaks", async () => {
      expect((await withHtmlPart("one  \r\ntwo\r\n \t\r\n\r\nthree")).html).toBe(
        "<i>html</i><br/>\n<p>one<br/>two</p><p>three</p>",
      );
    });

    it("converts a bounded part of a large text and says so", async () => {
      const text = "ї".repeat(MAX_TEXT_LENGTH_TO_CONVERT);
      expect((await withHtmlPart(text)).html).toBe(`<i>html</i><br/>\n<p>${text}</p>`);
      const mail = await withHtmlPart(`${text}more`);
      expect(mail.html).toBe(`<i>html</i><br/>\n<p>${text}</p><p>[... truncated]</p>`);
      expect(mail.text).toContain(`${text}more`);
    });

    it("shares the limit between all text parts", async () => {
      const long = "ї".repeat(MAX_TEXT_LENGTH_TO_CONVERT - 2);
      const parts = [part(HTML, "<i>html</i>"), ...[long, "one", "two"].map((t) => part(TEXT, t))];
      const mail = await parseMail(
        multipart("mixed", ...parts.map((raw) => Buffer.from(raw)), part(HTML, "<i>end</i>")),
      );
      expect(mail.html).toBe(
        ["<i>html</i>", `<p>${long}</p>`, "<p>on</p><p>[... truncated]</p>", "<i>end</i>"].join(
          "<br/>\n",
        ),
      );
      expect(mail.text).toBe(["html", long, "one", "two", "end"].join("\n"));
    });

    it("converts as much HTML to text as one HTML body may have", async () => {
      const html = `<p>first</p>${" ".repeat(MAX_TEXT_LENGTH_TO_CONVERT)}`;
      const parts = [part(HTML, html), part(HTML, "<p>second</p>"), part(TEXT, "end")];
      const mail = await parseMail(multipart("mixed", ...parts));
      expect(mail.text).toBe("first\n\n[... content omitted]\nend");
    });

    it("handles long whitespace runs", async () => {
      const start = performance.now();
      const mail = await withHtmlPart(`a${" ".repeat(500_000)}b`);
      expect(performance.now() - start).toBeLessThan(1_000);
      expect(mail.html).toContain("b</p>");
    });
  });

  it("runs one parse at a time, in order, and goes on after a failure", async () => {
    const parses = [deferred(), deferred(), deferred()];
    for (const parse of parses) mockSimpleParser.mockReturnValueOnce(parse.promise);
    const results = parses.map(() => parseMail(RAW));
    const outcomes = Promise.allSettled(results);

    await settle();
    expect(mockSimpleParser).toHaveBeenCalledTimes(1);
    const cause = new Error("unexpected");
    parses[0]?.reject(cause);
    // Nothing says that the message is at fault, so the error stays as it is.
    await expect(results[0]).rejects.toBe(cause);

    await settle();
    expect(mockSimpleParser).toHaveBeenCalledTimes(2);
    parses[1]?.resolve({ subject: "second" } as ParsedMail);
    await results[1];

    await settle();
    expect(mockSimpleParser).toHaveBeenCalledTimes(3);
    parses[2]?.resolve({ subject: "third" } as ParsedMail);
    expect((await outcomes).map((outcome) => outcome.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
  });

  it("goes on after a parser that throws synchronously", async () => {
    mockSimpleParser.mockImplementationOnce(() => {
      throw new TypeError("bad input");
    });
    await expect(parseMail(RAW)).rejects.toBeInstanceOf(TypeError);
    await expect(parseMail(RAW)).resolves.toMatchObject({ subject: "hi" });
  });

  it("gives up on a parse that never settles", async () => {
    vi.useFakeTimers();
    mockSimpleParser.mockReturnValueOnce(new Promise(() => {}));
    const stuck = parseMail(RAW);
    const outcome = expect(stuck).rejects.toBeInstanceOf(MailParseTimeoutError);
    await vi.advanceTimersByTimeAsync(MAIL_PARSE_TIMEOUT_MS);
    await outcome;
    vi.useRealTimers();
    await expect(parseMail(RAW)).resolves.toMatchObject({ subject: "hi" });
  });
});

describe("mailboxDomain", () => {
  it.each([
    ["a@example.com", "example.com"],
    ['"a@b.example"@example.com', "example.com"],
    ['"a\\"@b.example"@example.com', "example.com"],
    ['"a"@b.example"@example.com', null],
    ["a@b.example@example.com", null],
    ["@example.com", null],
    ["a@", null],
    ["example.com", null],
    ["", null],
    [null, null],
    [undefined, null],
  ])("of %j is %j", (address, domain) => {
    expect(mailboxDomain(address)).toBe(domain);
  });
});

describe("fromMailboxes", () => {
  const authors = async (...headers: string[]) => {
    // "From " on the very first line is an mbox separator, not a field.
    const raw = Buffer.from(["Subject: hi", ...headers, "", "body"].join("\r\n"), "latin1");
    return fromMailboxes(await parseMail(raw))?.map(({ address }) => address);
  };

  it("gives the addresses of the one From field", async () => {
    expect(await authors("From: A <a@example.com>")).toEqual(["a@example.com"]);
    expect(await authors("FROM : a@example.com, b@example.com")).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
    expect(await authors("To: a@example.com", "X-From: a@example.com")).toEqual([]);
    expect(fromMailboxes(await parseMail(Buffer.alloc(0)))).toEqual([]);
  });

  it("gives none when there is a second From field", async () => {
    for (const name of ["From", "from", "From "]) {
      expect(await authors(`${name}: a@example.com`, "From: b@example.com")).toBeUndefined();
      expect(await authors("From: b@example.com", `${name}: a@example.com`)).toBeUndefined();
    }
  });
});

describe("isSameMailbox", () => {
  it.each([
    ["a@example.com", "A@Example.COM.", true],
    ["a@b\u00fccher.example", "a@xn--bcher-kva.example", true],
    ["john@example.com", '"john"@example.com', true],
    ['"a\\"b"@example.com', '"a\\"b"@example.com', true],
    ["a@example.com", "b@example.com", false],
    ["a@example.com", "a@mail.example.com", false],
    ["a@example.com", "example.com", false],
    ["a@example.com/x", "a@example.com", false],
  ])("of %j and %j is %j", (a, b, expected) => {
    expect(isSameMailbox(a, b)).toBe(expected);
    expect(isSameMailbox(b, a)).toBe(expected);
  });
});

describe("comparableDomain", () => {
  it.each([
    ["Example.COM.", "example.com"],
    ["b\u00fccher.example", "xn--bcher-kva.example"],
    ["Bu\u0308cher.example", "xn--bcher-kva.example"],
    ["XN--BCHER-KVA.example", "xn--bcher-kva.example"],
    ["stra\u00dfe.example", "xn--strae-oqa.example"],
    ["\uff45xample.com", null],
    ["1.2.3", null],
    ["example.com/path", null],
    ["", null],
    [null, null],
  ])("of %j is %j", (domain, expected) => {
    expect(comparableDomain(domain)).toBe(expected);
  });
});
