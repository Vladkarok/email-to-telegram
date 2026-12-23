import { describe, expect, it, vi } from "vitest";
import {
  createRenderAllowance,
  markedLinksToHtml,
  renderMarkedPlainText,
  renderStructuredEmailHtml,
  withoutLinkMarks,
} from "../../../src/utils/structuredEmailHtml.js";

describe("renderStructuredEmailHtml", () => {
  it("flattens layout tables but preserves nested semantic tables", () => {
    const result = renderStructuredEmailHtml(`
      <table role="presentation"><tr><td>
        <h2>Backup status</h2>
        <table>
          <tr><th>Name</th><th>Status</th></tr>
          <tr><td>Primary catalog</td><td>Success</td></tr>
        </table>
      </td></tr></table>
    `);

    expect(result.classicHtml).toContain("<b>Backup status</b>");
    expect(result.classicHtml).not.toContain("<pre>");
    expect(result.richHtml?.match(/<table bordered compact>/g)).toHaveLength(1);
    expect(result.richHtml).toContain("<th>Name</th>");
  });

  it("emits bordered compact tables and keeps the caption first", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <caption>Job summary</caption>
        <tr><th>Name</th><th>Status</th></tr>
        <tr><td>Primary catalog</td><td>Success</td></tr>
      </table>
    `);

    expect(result.richHtml).toContain("<table bordered compact><caption>Job summary</caption>");
    expect(result.richHtml).toContain("<th>Name</th>");
  });

  it("linkifies bare http and mailto text in rich output only", () => {
    const result = renderStructuredEmailHtml(
      "<p>See https://example.com/a/b?x=1 (docs: https://example.com/d). Write mailto:ops@example.com!</p>",
    );

    expect(result.classicHtml).toBe(
      "See https://example.com/a/b?x=1 (docs: https://example.com/d). Write mailto:ops@example.com!",
    );
    expect(result.richHtml).toBe(
      '<p>See <a href="https://example.com/a/b?x=1">https://example.com/a/b?x=1</a> (docs: ' +
        '<a href="https://example.com/d">https://example.com/d</a>). Write ' +
        '<a href="mailto:ops@example.com">mailto:ops@example.com</a>!</p>',
    );
    expect(result.hasLinks).toBe(true);
  });

  it("does not linkify inside source anchors or inline code, and skips unsafe candidates", () => {
    const result = renderStructuredEmailHtml(
      '<p><a href="https://real.example">https://decoy.example</a> <code>https://code.example</code> ' +
        "https://user:pw@example.com/x mailto:not-an-address</p>",
    );

    expect(result.richHtml).toBe(
      '<p><a href="https://real.example/">https://decoy.example</a> <code>https://code.example</code> ' +
        "https://user:pw@example.com/x mailto:not-an-address</p>",
    );
  });

  it("ends a bare URL at typographic quotes and trims unbalanced closers in linear time", () => {
    const quoted = renderStructuredEmailHtml(
      "<p>\u201chttps://example.com/report\u201d and \u00abhttps://example.com/x\u00bb</p>",
    );
    expect(quoted.richHtml).toBe(
      '<p>\u201c<a href="https://example.com/report">https://example.com/report</a>\u201d and ' +
        '\u00ab<a href="https://example.com/x">https://example.com/x</a>\u00bb</p>',
    );

    const started = performance.now();
    const flood = renderStructuredEmailHtml(`<p>https://example.com/${")".repeat(30000)}</p>`);
    expect(performance.now() - started).toBeLessThan(500);
    expect(flood.richHtml).not.toContain("<a ");

    const trailing = renderStructuredEmailHtml(`<p>https://example.com/a${")".repeat(1000)}</p>`);
    expect(trailing.richHtml).toContain(
      '<a href="https://example.com/a">https://example.com/a</a>)',
    );
  });

  it("never linkifies flattened inline tables or preformatted text", () => {
    const result = renderStructuredEmailHtml(
      '<blockquote><table><tr><td><a href="https://real.example">https://decoy.example</a></td></tr></table>' +
        "<pre>https://code.example/x</pre></blockquote>",
    );

    expect(result.richHtml).not.toContain('decoy.example"');
    expect(result.richHtml).not.toContain('href="https://decoy.example');
    expect(result.richHtml).not.toContain('href="https://code.example');
  });

  it("skips a rejected candidate and still links the next valid one", () => {
    const result = renderStructuredEmailHtml(
      "<p>https://user:pw@example.com/x then https://example.com/ok and https://a.example/\u202e</p>",
    );

    expect(result.richHtml).toBe(
      '<p>https://user:pw@example.com/x then <a href="https://example.com/ok">https://example.com/ok</a> and https://a.example/\u202e</p>',
    );
  });

  it("links a URL split across text nodes as one link", () => {
    const result = renderStructuredEmailHtml(
      "<p>https://example.com/very/<wbr>long/path and <span>https://exam</span>ple.com/x <!-- c -->" +
        "and https://example.com/<!-- split -->tail</p>",
    );

    expect(result.richHtml).toBe(
      '<p><a href="https://example.com/very/long/path">https://example.com/very/long/path</a> and ' +
        '<a href="https://example.com/x">https://example.com/x</a> and ' +
        '<a href="https://example.com/tail">https://example.com/tail</a></p>',
    );
  });

  it("stops a plain run at formatting boundaries", () => {
    const result = renderStructuredEmailHtml(
      "<p><b>https://example.com/b</b>old and <i>x</i>https://example.com/i</p>",
    );

    expect(result.richHtml).toBe(
      '<p><b><a href="https://example.com/b">https://example.com/b</a></b>old and <i>x</i>' +
        '<a href="https://example.com/i">https://example.com/i</a></p>',
    );
  });

  it("linkifies formatted text inside transparent wrappers", () => {
    const result = renderStructuredEmailHtml(
      '<p><span><b>https://example.com/path</b></span> <span>https://example.com/a<br>next</span> <font color="red">see https://exam</font>ple.com/f</p>',
    );

    expect(result.richHtml).toBe(
      '<p><b><a href="https://example.com/path">https://example.com/path</a></b> ' +
        '<a href="https://example.com/a">https://example.com/a</a><br>next ' +
        'see <a href="https://example.com/f">https://example.com/f</a></p>',
    );
  });

  it("handles a flood of closing brackets in linear time", () => {
    const started = performance.now();
    const result = renderStructuredEmailHtml(`<p>https://example.com/${")".repeat(200000)}</p>`);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(result.richHtml ?? result.classicHtml).not.toContain("<a ");
  });

  it("normalizes the scheme, keeps query ampersands escaped once, and strips mailto queries", () => {
    const result = renderStructuredEmailHtml(
      "<p>HTTPS://EXAMPLE.COM/a?x=1&y=2 mailto:ops@example.com?subject=hi&cc=x@evil.example</p>",
    );

    expect(result.richHtml).toBe(
      '<p><a href="https://example.com/a?x=1&amp;y=2">HTTPS://EXAMPLE.COM/a?x=1&amp;y=2</a> ' +
        '<a href="mailto:ops@example.com">mailto:ops@example.com?subject=hi&amp;cc=x@evil.example</a></p>',
    );
  });

  it("linkifies inside table cells, list items and headings but leaves a dropped anchor label plain", () => {
    const result = renderStructuredEmailHtml(
      "<h2>See https://example.com/h</h2><ul><li>https://example.com/li</li></ul>" +
        "<table><tr><th>https://example.com/th</th><td>v</td></tr><tr><td>a</td><td>b</td></tr></table>" +
        '<p><a href="javascript:alert(1)">https://example.com/label</a> https://example.com/x\u3002</p>',
    );

    expect(result.richHtml).toContain(
      '<h2>See <a href="https://example.com/h">https://example.com/h</a></h2>',
    );
    expect(result.richHtml).toContain(
      '<li><a href="https://example.com/li">https://example.com/li</a></li>',
    );
    expect(result.richHtml).toContain(
      '<th><a href="https://example.com/th">https://example.com/th</a></th>',
    );
    expect(result.richHtml).toContain(
      '<p>https://example.com/label <a href="https://example.com/x">https://example.com/x</a>\u3002</p>',
    );
  });

  it("keeps balanced parentheses inside a bare URL", () => {
    const result = renderStructuredEmailHtml(
      "<p>https://en.wikipedia.org/wiki/Telegram_(software)</p>",
    );

    expect(result.richHtml).toBe(
      '<p><a href="https://en.wikipedia.org/wiki/Telegram_(software)">https://en.wikipedia.org/wiki/Telegram_(software)</a></p>',
    );
  });

  it("turns alternating label/value cells into labeled classic lines", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><td><b>Start time</b></td><td>10:00:18</td><td>Size</td><td>5,2 MB</td></tr>
        <tr><td><b>End time</b></td><td>10:01:12</td><td>Ratio</td><td>14,66x</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("<b>Start time:</b> 10:00:18");
    expect(result.classicHtml).toContain("<b>Size:</b> 5,2 MB");
    expect(result.classicHtml).not.toContain("<pre>");
    expect(result.richHtml).toContain("<th><b>Start time</b></th>");
  });

  it("preserves validated table spans and alignment", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><th colspan="2" align="center">Summary</th></tr>
        <tr><td rowspan="2" valign="top">Catalog</td><td>One</td></tr>
        <tr><td>Two</td></tr>
      </table>
    `);

    expect(result.richHtml).toContain('colspan="2"');
    expect(result.richHtml).toContain('align="center"');
    expect(result.richHtml).toContain('rowspan="2"');
    expect(result.richHtml).toContain('valign="top"');
  });

  it("drops rich-table alignment values outside Telegram's enums", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><td align="justify" valign="baseline">A</td><td align="center">B</td></tr>
        <tr><td valign="middle">C</td><td>D</td></tr>
      </table>
    `);

    expect(result.richHtml).not.toContain("justify");
    expect(result.richHtml).not.toContain("baseline");
    expect(result.richHtml).toContain('align="center"');
    expect(result.richHtml).toContain('valign="middle"');
  });

  it("keeps one-row multi-column tables semantic", () => {
    const result = renderStructuredEmailHtml(
      "<table><tr><td>Environment</td><td>Production</td></tr></table>",
    );

    expect(result.richHtml).toContain("<table bordered compact>");
    expect(result.richHtml).toContain("<th>Environment</th>");
  });

  it("uses logical columns for classic record labels across spans", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><th colspan="2">Identity</th><th>Status</th></tr>
        <tr><td colspan="2">Alice</td><td>Success</td></tr>
      </table>
      <table>
        <tr><th>Name</th><th>Status</th><th>Note</th></tr>
        <tr><td rowspan="2">Alice</td><td>Success</td><td>First</td></tr>
        <tr><td>Failed</td><td>Second</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("Status: Success");
    expect(result.classicHtml).toContain("Status: Failed");
    expect(result.classicHtml).toContain("Note: Second");
  });

  it("does not infer an ordinary first data row as a header", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><td>Alice</td><td>Success</td></tr>
        <tr><td>Bob</td><td>Failed</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("Alice");
    expect(result.classicHtml).toContain("Success");
    expect(result.classicHtml).toContain("Bob");
    expect(result.classicHtml).toContain("Failed");
  });

  it("does not infer partially bold data cells as a header", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><td><b>Alice</b> Smith</td><td><b>Success</b></td></tr>
        <tr><td>Bob Jones</td><td>Failed</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("Alice");
    expect(result.classicHtml).toContain("Success");
    expect(result.classicHtml).toContain("Bob");
    expect(result.classicHtml).toContain("Failed");
  });

  it("honors explicit normal font-weight overrides during header inference", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr>
          <td><b>Alice <span style="font-weight: normal">Smith</span></b></td>
          <td style="font-weight: bold; font-weight: 400">Success</td>
        </tr>
        <tr><td>Bob Jones</td><td>Failed</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("Alice Smith");
    expect(result.classicHtml).toContain("Success");
    expect(result.classicHtml).toContain("Bob Jones");
    expect(result.classicHtml).toContain("Failed");
  });

  it("renders multi-row table headers as a safe grid", () => {
    const result = renderStructuredEmailHtml(`
      <table>
        <tr><th rowspan="2">Name</th><th colspan="2">Stats</th></tr>
        <tr><th>Size</th><th>Count</th></tr>
        <tr><td>Job</td><td>5 MB</td><td>2</td></tr>
      </table>
    `);

    expect(result.classicHtml).toContain("Name · Stats");
    expect(result.classicHtml).toContain("Size · Count");
    expect(result.classicHtml).toContain("Job · 5 MB · 2");
    expect(result.classicHtml).not.toContain("Stats: Size");
    expect(result.richHtml).toContain('rowspan="2"');
  });

  it("drops active content, remote media, and unsafe links", () => {
    const result = renderStructuredEmailHtml(`
      <script>PAYLOAD_SENTINEL</script><style>.secret { color: red }</style>
      <form><input value="secret">hidden form text</form>
      <p>Safe <img src="https://tracker.example/pixel.png">
      <a href="jav&#x61;script:alert(1)">bad link</a></p>
    `);

    expect(result.classicHtml).toContain("Safe");
    expect(result.classicHtml).toContain("bad link");
    expect(result.classicHtml).not.toMatch(/script|style|form|img|javascript|PAYLOAD_SENTINEL/);
    expect(result.richHtml).not.toContain("<a");
    expect(result.hasLinks).toBe(false);
  });

  it("decodes named entities and preserves non-ASCII and astral text", () => {
    const result = renderStructuredEmailHtml("<p>© &copy; — &mdash; Україна 🚀</p>");

    expect(result.plainText).toBe("© © — — Україна 🚀");
    expect(result.richHtml).toContain("© © — — Україна 🚀");
  });

  it("keeps only validated safe link schemes and reports links", () => {
    const result = renderStructuredEmailHtml(`
      <p><a href="HTTPS://example.com/report?q=1&amp;x=2">report</a>
      <a href="mailto:ops@example.com">mail</a>
      <a href="data:text/plain,secret">data</a></p>
    `);

    expect(result.classicHtml).toContain('href="https://example.com/report?q=1&amp;x=2"');
    expect(result.classicHtml).toContain('href="mailto:ops@example.com"');
    expect(result.classicHtml).not.toContain("data:text");
    expect(result.hasLinks).toBe(true);
  });

  it("uses newlines rather than unsupported br tags in classic output", () => {
    const result = renderStructuredEmailHtml("<p><b>Success</b><br>4 catalogs processed</p>");

    expect(result.classicHtml).toBe("<b>Success</b>\n4 catalogs processed");
    expect(result.classicHtml).not.toContain("<br>");
    expect(result.richHtml).toContain("<b>Success</b><br>4 catalogs processed");
  });

  it("preserves inline whitespace across nested formatting", () => {
    const result = renderStructuredEmailHtml("<p>Hello<b> world</b> again</p>");

    expect(result.classicHtml).toBe("Hello<b> world</b> again");
    expect(result.plainText).toBe("Hello world again");
  });

  it("retains safe anchors inside classic quotes", () => {
    const result = renderStructuredEmailHtml(
      '<blockquote>Open <a href="https://example.com/report">report</a></blockquote>',
    );

    expect(result.classicHtml).toContain(
      '&gt; Open <a href="https://example.com/report">report</a>',
    );
  });

  it("preserves safe link destinations when code and anchors overlap", () => {
    const result = renderStructuredEmailHtml(`
      <p><a href="https://example.com/one"><code>one</code></a></p>
      <p><code><a href="https://example.com/two">two</a></code></p>
    `);

    expect(result.classicHtml).toContain('<a href="https://example.com/one">one</a>');
    expect(result.classicHtml).toContain('<a href="https://example.com/two">two</a>');
    expect(result.classicHtml).not.toContain("<code>");
    expect(result.hasLinks).toBe(true);
  });

  it("never emits nested anchors from malformed source HTML", () => {
    const result = renderStructuredEmailHtml(
      '<p><a href="https://one.example"><b><a href="https://two.example">x</a></b></a></p>',
    );

    expect(result.classicHtml.match(/<a\b/g)).toHaveLength(1);
    expect(result.classicHtml.match(/<\/a>/g)).toHaveLength(1);
    expect(result.classicHtml).toContain('href="https://two.example/"');
  });

  it("keeps nested inline list items separated", () => {
    const result = renderStructuredEmailHtml(`
      <blockquote><ul><li>alpha</li><li>beta</li></ul></blockquote>
      <table><tr><td>Items</td><td><ul><li>one</li><li>two</li></ul></td></tr></table>
    `);

    expect(result.classicHtml).toContain("• alpha");
    expect(result.classicHtml).toContain("• beta");
    expect(result.classicHtml).toContain("• one");
    expect(result.classicHtml).toContain("• two");
    expect(result.classicHtml).not.toMatch(/alphabeta|onetwo/);
  });

  it("detects source URLs next to punctuation", () => {
    const result = renderStructuredEmailHtml("<p>Open(https://example.com/report)</p>");

    expect(result.hasLinks).toBe(true);
  });

  it("reserves preformatted blocks for actual source pre elements", () => {
    const result = renderStructuredEmailHtml(`
      <pre>line 1\nline 2</pre>
      <table><tr><td>A</td><td>B</td></tr><tr><td>C</td><td>D</td></tr></table>
    `);

    expect(result.classicHtml.match(/<pre>/g)).toHaveLength(1);
    expect(result.classicHtml).toContain("<pre>line 1\nline 2</pre>");
  });

  it("keeps preformatted source URLs on classic transport", () => {
    const result = renderStructuredEmailHtml("<pre>https://example.com/report</pre>");

    expect(result.hasLinks).toBe(true);
  });

  it("drops document metadata such as head and title", () => {
    const result = renderStructuredEmailHtml(
      "<head><title>Secret title</title></head><body><p>Body</p></body>",
    );

    expect(result.classicHtml).toBe("Body");
    expect(result.classicHtml).not.toContain("Secret title");
  });

  it("retains sparse and long cell values without width truncation", () => {
    const longValue = "A complete value that is much longer than twenty-four characters";
    const result = renderStructuredEmailHtml(`
      <table><tr><th>Name</th><th>Empty</th><th>Details</th></tr>
      <tr><td>Job</td><td></td><td>${longValue}</td></tr></table>
    `);

    expect(result.classicHtml).toContain(longValue);
    expect(result.classicHtml).not.toContain("…");
    expect(result.richHtml).toContain(longValue);
  });

  it("rejects rich output above the decoded text limit", () => {
    const result = renderStructuredEmailHtml(`<p>${"🚀".repeat(32_769)}</p>`);
    expect(result.richHtml).toBeNull();
    expect(result.richIneligibleReason).toBe("text_limit");
  });

  it("rejects rich output above the block limit", () => {
    const result = renderStructuredEmailHtml(
      Array.from({ length: 501 }, (_, index) => `<p>row ${index}</p>`).join(""),
    );
    expect(result.richHtml).toBeNull();
    expect(result.richIneligibleReason).toBe("block_limit");
  });

  it("always reserves an omission notice when the model block cap is exceeded", () => {
    const result = renderStructuredEmailHtml(
      Array.from({ length: 601 }, (_, index) => `<p>row ${index}</p>`).join(""),
    );

    expect(result.classicHtml).toContain("content omitted");
    expect(result.classicHtml).not.toContain("row 600");
  });

  it("measures actual rich nesting and rejects output deeper than sixteen", () => {
    const atLimit = renderStructuredEmailHtml(`<p>${"<b>".repeat(15)}ok${"</b>".repeat(15)}</p>`);
    const tooDeep = renderStructuredEmailHtml(`<p>${"<b>".repeat(16)}deep${"</b>".repeat(16)}</p>`);

    expect(atLimit.stats.outputDepth).toBe(16);
    expect(atLimit.richHtml).not.toBeNull();
    expect(tooDeep.stats.outputDepth).toBe(17);
    expect(tooDeep.richHtml).toBeNull();
    expect(tooDeep.richIneligibleReason).toBe("depth_limit");
  });

  it("rejects rich tables above twenty logical columns after spans", () => {
    const headers = Array.from({ length: 21 }, (_, index) => `<th>H${index}</th>`).join("");
    const values = Array.from({ length: 21 }, (_, index) => `<td>V${index}</td>`).join("");
    const result = renderStructuredEmailHtml(
      `<table><tr>${headers}</tr><tr>${values}</tr></table>`,
    );

    expect(result.richHtml).toBeNull();
    expect(result.richIneligibleReason).toBe("column_limit");
    expect(result.classicHtml).toContain("V20");
  });

  it.each([
    ["divs", "<div>".repeat(60), "</div>".repeat(60)],
    ["tables", "<table><tr><td>".repeat(20), "</td></tr></table>".repeat(20)],
  ])("keeps the content of deeply nested %s", (_, open, close) => {
    const result = renderStructuredEmailHtml(`${open}<p>deep</p>${close}<p>after</p>`);

    expect(result.plainText).toBe("deep\n\nafter");
    expect(result.richHtml).toBe("<p>deep</p><p>after</p>");
  });

  it("bounds excessive depth and malformed input without throwing", () => {
    const deep = `<p>before</p>${"<div>".repeat(600)}deep${"</div>".repeat(600)}<table><tr><td>broken`;
    const result = renderStructuredEmailHtml(deep);

    expect(result.richHtml).toBeNull();
    expect(result.plainText).toContain("before");
    expect(result.richIneligibleReason).toBe("input_limit");
    expect(result.classicHtml).toContain("content omitted");
  });

  it("bounds deep inline trees inside table cells without overflowing the stack", () => {
    const nested = `${"<span>".repeat(5_000)}deep${"</span>".repeat(5_000)}`;
    const source = `<table><tr><td>${nested}</td><td>tail</td></tr><tr><td>A</td><td>B</td></tr></table>`;

    expect(() => renderStructuredEmailHtml(source)).not.toThrow();
    expect(renderStructuredEmailHtml(source).classicHtml).toContain("content omitted");
  });

  it("bounds DOM construction for very large node counts", () => {
    const result = renderStructuredEmailHtml("<i>x</i>".repeat(20_050));

    expect(result.classicHtml).toContain("content omitted");
    expect(result.richIneligibleReason).toBe("input_limit");
  });

  it("distinguishes visible source content from a synthetic omission notice", () => {
    const result = renderStructuredEmailHtml("<img>".repeat(20_001));

    expect(result.classicHtml).toContain("content omitted");
    expect(result.hasVisibleContent).toBe(false);
  });

  it("avoids invalid formatting entities nested around code", () => {
    const result = renderStructuredEmailHtml("<p><b>before <code><i>x</i></code></b></p>");

    expect(result.classicHtml).toContain("before <code>x</code>");
    expect(result.classicHtml).not.toMatch(/<b>[^]*<code>|<code>[^]*<b>/);
  });

  const RUN = 100_000;
  it.each([
    ["spaces", `a${" ".repeat(RUN)}b`, "a b"],
    ["tabs and NBSP", `a${"\t\u00a0".repeat(RUN / 2)}b`, "a b"],
    ["line feeds", `a${"\n".repeat(RUN)}b`, "a b"],
    ["alternating spaces and line feeds", `a${" \n".repeat(RUN / 2)}b`, "a b"],
    ["spaces between breaks", `a<br>${" ".repeat(RUN)}<br>b`, "a\n\nb"],
    ["spaces around three breaks", `a${`<br>${" ".repeat(RUN / 4)}`.repeat(3)}b`, "a\n\nb"],
    ["line feeds between breaks", `a${`<br>${"\n".repeat(RUN / 4)}`.repeat(2)}b`, "a\n\nb"],
  ])("handles long whitespace runs: %s", (_, body, plainText) => {
    const start = performance.now();
    const result = renderStructuredEmailHtml(`<p>${body}</p>`);
    expect(performance.now() - start).toBeLessThan(500);
    expect(result.plainText).toBe(plainText);
  });

  it("reduces three or more rich breaks to two and leaves shorter runs alone", () => {
    const rich = (body: string) => renderStructuredEmailHtml(`<p>${body}</p>`).richHtml;
    expect(rich("a<br>b<br> <br>c")).toBe("<p>a<br>b<br> <br>c</p>");
    expect(rich("a <br> <br>\u2003<br> b")).toBe("<p>a<br><br>b</p>");
    expect(rich("a<br><br><br><br>b <br> c<br><br><br>d")).toBe(
      "<p>a<br><br>b <br> c<br><br>d</p>",
    );
  });

  it("never cuts an oversized source inside a surrogate pair", () => {
    const { plainText } = renderStructuredEmailHtml(`${"x".repeat(999_999)}\u{1F600}tail`);
    expect(plainText).not.toMatch(/\p{Cs}/u);
    expect(plainText).toContain("content omitted");
  });

  describe("bounded table work", () => {
    function render(source: string) {
      const start = performance.now();
      const result = renderStructuredEmailHtml(source);
      expect(performance.now() - start).toBeLessThan(500);
      return result;
    }
    const table = (...rows: string[][]) =>
      `<table>${rows.map((cells) => `<tr>${cells.join("")}</tr>`).join("")}</table>`;
    const repeat = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);

    it.each([
      ["spaces", `${" ".repeat(4_000)}x!`],
      ["words", `${"a ".repeat(2_000)}!`],
    ])("reads a long font-weight value: %s", (_, value) => {
      const source = `<td style="font-weight:${value}">a</td>`;
      expect(render(table([source, "<td>b</td>"])).classicHtml).toBe("<b>a:</b> b");
    });

    it.each([
      ["font-weight:bold", true],
      ["color:red; FONT-WEIGHT : 700 !important ;", true],
      ["font-weight:bold;font-weight:normal", false],
      ["font-weight:!important", false],
      ["xfont-weight:bold", false],
    ])("takes %j as a header style: %j", (style, isHeader) => {
      const head = `<td style="${style}">H</td>`;
      const { classicHtml } = render(table([head, head], ["<td>1</td>", "<td>2</td>"]));
      expect(classicHtml).toBe(isHeader ? "H: <b>1</b>\nH: 2" : "H · H\n1 · 2");
    });

    it("shows long column headers in full once and shortens them where they repeat", () => {
      const header = "h".repeat(1_000);
      const source = table(repeat(60, `<th>${header}</th>`), ...repeat(80, repeat(60, "<td>1")));
      const { classicHtml, plainText } = render(source);
      for (const output of [classicHtml, plainText]) {
        expect(output.startsWith(`${header} · ${header}`)).toBe(true);
        expect(output.split(header)).toHaveLength(61);
        expect(output).toContain(`${"h".repeat(127)}…: 1`);
        expect(output.length).toBeLessThan(1_000_000);
      }
    });

    it("keeps the first rows of a very large table and says that the rest is missing", () => {
      const row = (index: number) => repeat(8, `<td>r${index}</td>\n`);
      const rows = Array.from({ length: 1_300 }, (_, index) => row(index));
      const { classicHtml, plainText } = render(table(repeat(8, "<th>Head</th>"), ...rows));
      for (const output of [classicHtml, plainText]) {
        expect(output).toContain("Head: r0");
        expect(output).toContain("Head: r700");
        expect(output.endsWith("[... content omitted]")).toBe(true);
      }
    });

    it("reads a table of 1150 rows and 8 columns whole", () => {
      const rows = Array.from({ length: 1_150 }, (_, index) => repeat(8, `<td>r${index}`));
      const { plainText } = render(table(...rows));
      expect(plainText).toContain("r1149");
      expect(plainText).not.toContain("content omitted");
    });

    it("keeps the text of a table that is too wide for its column structure", () => {
      const wide = '<td colspan="500" rowspan="500">a</td>';
      const { classicHtml, richHtml, richIneligibleReason } = render(
        table(...repeat(400, [wide, '<td colspan="499">b</td>'])),
      );
      expect(classicHtml.split("\n")).toEqual(repeat(400, "a · b"));
      expect(richHtml).toBeNull();
      expect(richIneligibleReason).toBe("column_limit");
    });

    it.each([700, 1_200])("renders rows of very different length: %i", (size) => {
      const { classicHtml } = render(table(repeat(size, "<td>a"), ...repeat(size, ["<td>b"])));
      expect(classicHtml.startsWith("a · a · a")).toBe(true);
      expect(classicHtml).toContain("\nb\nb\n");
    });

    it("numbers the items of a long list", () => {
      const { plainText } = render(`<blockquote><ol>${"<li>x".repeat(9_000)}</ol></blockquote>`);
      expect(plainText).toContain("9000. x");
    });
  });

  describe("bounded markup work", () => {
    const text = "word and ".repeat(100_000);
    it.each([
      [
        "a long style on a cell with many children",
        `<table><tr><td style="${"a:b;".repeat(200_000)}">${"<i>x</i>".repeat(9_000)}</td><td>b</td></tr></table>`,
      ],
      [
        "unclosed elements before stray closing tags",
        "<div>".repeat(19_000) + "</a>".repeat(150_000),
      ],
      ["many stray closing tags", "<div>".repeat(500) + "</a>".repeat(240_000)],
      ["long text in nested formatting", "<b>".repeat(500) + text],
      ["long text in nested code", "<code>a".repeat(500) + text],
      ["long text in nested links", '<a href="https://example.com/"><div>'.repeat(250) + text],
      ["long text in nested lists", "<ul><li>".repeat(250) + text],
      ["many lines in nested quotes", "<blockquote>".repeat(500) + "a<br>".repeat(15_000)],
      ["many lines in nested tables", "<table><tr><td>".repeat(160) + "a<br>".repeat(15_000)],
    ])("handles %s", (_, source) => {
      const start = performance.now();
      renderStructuredEmailHtml(source);
      expect(performance.now() - start).toBeLessThan(1_000);
    });
  });

  describe("bounded growth", () => {
    const repeat = (count: number, value: (index: number) => string) =>
      Array.from({ length: count }, (_, index) => value(index)).join("");
    const hrefBytes = (html: string) =>
      [...html.matchAll(/href="([^"]*)"/g)].reduce((sum, [, href]) => sum + (href ?? "").length, 0);
    const bothFormats = (source: string) => {
      const { classicHtml, richHtml } = renderStructuredEmailHtml(source);
      return [classicHtml, richHtml ?? ""];
    };
    const url = (length: number) => `https://example.com/${"a".repeat(length)}`;
    const labels = (count: number, name = "Label") =>
      repeat(count, (index) => `<p>${name} ${index}.</p>`);

    it("links only the last block when a repeated destination takes too much room", () => {
      const href = url(1_000);
      for (const html of bothFormats(`<a href="${href}">${labels(100)}</a>`)) {
        for (let index = 0; index < 100; index++) expect(html).toContain(`Label ${index}.`);
        expect(html.split(href)).toHaveLength(2);
        expect(html).toContain(`<a href="${href}">Label 99.</a>`);
      }
    });

    it("shares the room for repeated destinations between nested and separate links", () => {
      const link = (index: number, content: string) =>
        `<a href="${url(5_000)}${index}">${content}</a>`;
      const separate = repeat(20, (index) => link(index, labels(6, `Item ${index}`)));
      const nested = link(98, `<div>${link(99, labels(40, "Inner"))}${labels(2, "Outer")}</div>`);
      for (const html of bothFormats(separate + nested)) {
        const firstCopies = 22 * 5_030;
        expect(hrefBytes(html)).toBeLessThanOrEqual(firstCopies + 64 * 1024);
        // A label of the inner link must not lead to the outer destination.
        expect(html).toMatch(/(?<!">)Inner 0\./);
        expect(html).toContain(`<a href="${url(5_000)}99">Inner 39.</a>`);
        expect(html).toContain(`<a href="${url(5_000)}98">Outer 1.</a>`);
      }
    });

    it("keeps every one of many long links", () => {
      const source = repeat(200, (index) => `<a href="${url(1_500)}${index}"><p>x</p></a>`);
      for (const html of bothFormats(source)) {
        for (let index = 0; index < 200; index++) expect(html).toContain(`a${index}">x</a>`);
      }
    });

    it("fills up uneven tables only as far as one document may", () => {
      const row = (cells: number, name: string) =>
        `<tr>${repeat(cells, (index) => `<td>${name}${index}</td>`)}</tr>`;
      const table = (name: string) =>
        `<table>${row(120, name)}${repeat(119, (index) => row(1, `${name}row${index}-`))}</table>`;
      const allowance = createRenderAllowance();
      const { paddedCells } = allowance;
      const plainText = renderMarkedPlainText(table("a") + table("b"), allowance);
      expect(paddedCells - allowance.paddedCells).toBe(119 * 119);
      for (const name of ["a", "b"]) {
        expect(plainText).toContain(`${name}118 · ${name}119\n`);
        expect(plainText).toContain(`${name}row118-0`);
      }
    });

    it("repeats column headers only as far as the documents of one mail may", () => {
      const header = "h".repeat(128);
      const source = `<table><tr>${`<th>${header}</th>`.repeat(4)}</tr>${"<tr><td>1<td>2<td>3<td>4".repeat(3)}</table>`;
      const allowance = { ...createRenderAllowance(), repeatedLabelCharacters: 12 * 128 };
      const [first, second] = [source, source].map((html) =>
        renderMarkedPlainText(html, allowance),
      );
      expect(first).toContain(`${header}: 4`);
      expect(second).toBe(
        `${Array(4).fill(header).join(" · ")}\n${"1 · 2 · 3 · 4\n".repeat(3)}`.trim(),
      );
    });

    it.each([
      ["quotes", "<blockquote>"],
      ["tables", "<table><tr><td>"],
      ["lists", "<ul><li>"],
    ])("reads a long text in nested %s as often as in a few of them", (name, tag) => {
      const text = "word ".repeat(20_000);
      const readings = (depth: number) => {
        let count = 0;
        const methods = ["trim", "includes", "replace"] as const;
        const spies = methods.map((method) => {
          // eslint-disable-next-line @typescript-eslint/unbound-method
          const original = String.prototype[method] as (...args: unknown[]) => unknown;
          return vi.spyOn(String.prototype, method).mockImplementation(function (
            this: string,
            ...args: unknown[]
          ) {
            if (this.length >= text.length - 1) count++;
            return original.apply(this, args) as never;
          });
        });
        try {
          const source = `<blockquote>${tag.repeat(depth)}one<br>${text}`;
          const { plainText } = renderStructuredEmailHtml(source);
          if (name === "quotes") expect(plainText).toMatch(/^> one\n> word [^>]*$/);
          return count;
        } finally {
          for (const spy of spies) spy.mockRestore();
        }
      };
      expect(readings(150)).toBe(readings(3));
    });

    it.each([
      ["in a quote", "<blockquote>", "</blockquote>"],
      ["at the top level", "", ""],
    ])("reads the text after nested empty tables %s", (_, before, after) => {
      const depth = 100;
      const tables = "<table><tr><td>".repeat(depth) + "</td></tr></table>".repeat(depth);
      const result = renderStructuredEmailHtml(`${before}${tables}${after}<p>After</p>`);
      expect(result.plainText).toBe("After");
      expect(result.richIneligibleReason).toBeNull();
    });

    it("keeps text outside the cells of nested tables without cell text", () => {
      const inner = "<table><tr><td><br></td></tr></table>";
      const source = `<blockquote><table>a<tr>b<td>${inner}</td>c</tr></table></blockquote>`;
      expect(renderStructuredEmailHtml(source).plainText).toBe("> a\n> b\n>\n> c");
    });

    it("reads the first number of a list once", () => {
      const start = `${"0".repeat(500)}7`;
      const trim = vi.spyOn(String.prototype, "trim");
      try {
        const { plainText } = renderStructuredEmailHtml(
          `<blockquote><ol start="${start}">${"<li>x</li>".repeat(2_000)}</ol></blockquote>`,
        );
        expect(trim.mock.contexts.filter((value) => String(value) === start)).toHaveLength(1);
        expect(plainText.startsWith("> 7. x\n> 8. x\n")).toBe(true);
        expect(plainText.endsWith("\n> 2006. x")).toBe(true);
      } finally {
        trim.mockRestore();
      }
    });
  });

  describe("plain text", () => {
    const plain = (source: string) =>
      renderStructuredEmailHtml(source, { forPlainText: true }).plainText;
    const url = "https://example.com/reset?token=1";

    it.each([
      ["a table", `<table><tr><td><b>Reset</b></td></tr></table>`, `Reset [${url}]`],
      ["a paragraph", `<p>Reset</p>`, `Reset [${url}]`],
      ["several blocks", `<h2>Title</h2><p>Text</p>`, `Title\n\nText [${url}]`],
      ["a described image", `<img src="x" alt="Reset&#10;now">`, `Reset now [${url}]`],
      ["an image in a block", `<div><img src="x"></div>`, url],
      ["an image without a description", `<img src="x">`, url],
      ["a button", `<button>Reset <b>now</b></button>`, `Reset now [${url}]`],
      ["the address itself", url, url],
    ])("names the destination of a link around %s", (_, content, expected) => {
      const link = `<a href="${url}">${content}</a>`;
      expect(plain(link)).toBe(expected);
      expect(plain(`<table><tr><td>${link}</td></tr></table>`)).toBe(expected);
    });

    it("adds the destination after content that cannot carry a link", () => {
      expect(plain(`<a href="${url}"><ul><li>One</li></ul></a>`)).toBe(`• One\n\n${url}`);
    });

    it.each(["<ul><li>https://other.example</li></ul>", "<pre>https://other.example</pre>"])(
      "adds the destination after content that shows another address",
      (content) => {
        const source = `<a href="${url}">${content}</a>`;
        const { classicHtml, richHtml } = renderStructuredEmailHtml(source);
        expect(plain(source)).toMatch(/https:\/\/other\.example\n\nhttps:\/\/example\.com/);
        expect(classicHtml).toContain(`<a href="${url}">example.com</a>`);
        expect(richHtml).toContain(`<a href="${url}">example.com</a>`);
      },
    );

    it("reads text in a named anchor like any other text", () => {
      for (const content of [`see ${url}`, `<p>Hi</p><p>see ${url}</p>`]) {
        const { richHtml } = renderStructuredEmailHtml(`<a name="top">${content}</a>`);
        expect(richHtml).toContain(`see <a href="${url}">${url}</a>`);
      }
      const { richHtml } = renderStructuredEmailHtml(`<p><a name="top">${url}</a>2</p>`);
      expect(richHtml).toBe(`<p><a href="${url}2">${url}2</a></p>`);
      expect(plain('<a name="top"><p>Hi <img alt="Chart"></p></a>')).toBe("Hi Chart");
    });

    it("keeps text around a divider or an empty block apart", () => {
      expect(plain("<table><tr><td>one<hr>two</td><td>a<p></p>b</td></tr></table>")).toBe(
        "one\ntwo · a b",
      );
      const quote = renderStructuredEmailHtml(`<blockquote>${url}<hr>Next</blockquote>`);
      expect(quote.richHtml).toContain(`<a href="${url}">${url}</a>`);
      expect(plain("<ul><li>a<div></div><div>b</div></li></ul>")).toBe("• a\nb");
      expect(plain("<ul><li>a<pre></pre>b</li></ul>")).toBe("• a b");
      expect(plain("<blockquote>a<br><div><div></div></div>b</blockquote>")).toBe("> a\n> b");
      expect(plain("<blockquote>x<ul><li>a</li><li><p></p></li><li>b</li></ul></blockquote>")).toBe(
        "> x\n> • a\n> • b",
      );
    });

    it("keeps links that hold only images apart", () => {
      const image = (host: string) => `<a href="https://${host}/x"><img src="i"></a>`;
      expect(plain(`<p>See${image("a.example")}${image("b.example")}now</p>`)).toBe(
        "See https://a.example/x https://b.example/x now",
      );
    });

    it("keeps cells with blocks in them on the line of their row", () => {
      const row = (a: string, b: string) => `<tr><td><p>${a}</p></td><td>${b}<hr></td></tr>`;
      const table = `<table>${row("a", "b")}${row("c", "d")}</table>`;
      expect(plain(`<blockquote>${table}</blockquote>`)).toBe("> a · b\n> c · d");
    });

    it("keeps links in the labels of formatted tables", () => {
      const link = (name: string) => `<a href="https://example.com/${name}">${name}</a>`;
      const row = (tag: string, ...cells: string[]) =>
        `<tr>${cells.map((cell) => `<${tag}>${cell}</${tag}>`).join("")}</tr>`;
      const classic = (rows: string) =>
        renderStructuredEmailHtml(`<table>${rows}</table>`).classicHtml;
      expect(classic(row("td", link("Shop"), link("Contact")))).toBe(
        `<b>${link("Shop")}</b>: ${link("Contact")}`,
      );
      const records = classic(row("th", link("Name"), "Price") + row("td", "Hat", "$5"));
      expect(records).toContain(link("Name"));
    });

    it("links every text block inside a link in formatted messages", () => {
      const source = `<a href="${url}"><table><tr><td>Title</td></tr><tr><td>Text</td></tr></table></a>`;
      const { classicHtml, richHtml } = renderStructuredEmailHtml(source);
      expect(classicHtml).toBe(`<a href="${url}">Title</a>\n\n<a href="${url}">Text</a>`);
      expect(richHtml).toBe(`<p><a href="${url}">Title</a></p><p><a href="${url}">Text</a></p>`);
    });

    it("shows the host of an image link without a description in formatted messages", () => {
      const { classicHtml } = renderStructuredEmailHtml(`<a href="${url}"><img src="x"></a>`);
      expect(classicHtml).toBe(`<a href="${url}">example.com</a>`);
    });

    it("never links an address used as the label of a link around a block", () => {
      const source = `<a href="${url}"><p>https://other.example/</p></a>`;
      const { richHtml, plainText } = renderStructuredEmailHtml(source);
      expect(richHtml).toBe(`<p><a href="${url}">https://other.example/</a></p>`);
      expect(plainText).toBe(`https://other.example/ [${url}]`);
    });

    it.each([
      ["a table in a list", (link: string) => `<ul><li><table><tr><td>${link}</table></ul>`, "• "],
      ["a table in a quote", (link: string) => `<blockquote><table><tr><td>${link}</table>`, "> "],
      ["preformatted text", (link: string) => `<pre>${link}</pre>`, ""],
    ])("keeps link destinations in %s", (_, wrap, prefix) => {
      expect(plain(wrap(`<a href="${url}">log</a>`))).toBe(`${prefix}log [${url}]`);
    });

    it("keeps rows and cells of a table inside a list item apart", () => {
      const inner = "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>";
      expect(plain(`<ul><li>Data ${inner}</li><li>end</li></ul>`)).toBe(
        "• Data\na · b\nc · d\n• end",
      );
    });

    it("keeps lists that sit directly in another list", () => {
      expect(plain("<ul><li>a</li><ul><li>b</li><li>c</li></ul><li>d</li></ul>")).toBe(
        "• a\n• b\n• c\n• d",
      );
      expect(plain("<ul><ul><li>a</li><li>b</li></ul></ul>")).toBe("• a\n• b");
      expect(plain("<ul>text<li>a</li></ul>")).toBe("• text\n• a");
    });

    it("reads line breaks in the source as spaces", () => {
      expect(plain("<p>one\ntwo\r\n  three<br>\nfour</p>\n<p>five\n<b>six</b></p>")).toBe(
        "one two three\nfour\n\nfive six",
      );
      expect(plain("<div>one <i>two</i>\n<b>three</b><p>x</p></div>")).toBe("one two three\n\nx");
    });

    it("keeps line breaks in preformatted text", () => {
      expect(plain("<pre>a\n\tb</pre>")).toBe("a\n\tb");
      expect(plain("<ul><li><pre>a\nb</pre></li></ul>")).toBe("• a\nb");
    });

    it("names the first column of a record", () => {
      const source =
        "<table><tr><th>Name:</th><th>Status</th></tr><tr><td>KM-1C</td><td>Warning</td></tr></table>";
      expect(plain(source)).toBe("Name: KM-1C\nStatus: Warning");
      expect(plain(source.replace("Name:", ""))).toBe("KM-1C\nStatus: Warning");
    });

    it("marks quoted lines once, at any depth", () => {
      expect(
        plain("<p>a</p><blockquote>b<br>c<blockquote>d</blockquote></blockquote><p>e</p>"),
      ).toBe("a\n\n> b\n> c\n> d\n\ne");
      expect(plain("<table><tr><td>a<blockquote>b<br>c</blockquote></td><td>d</td></tr>")).toBe(
        "a\n> b\n> c · d",
      );
    });

    it("keeps the text of forms and image descriptions only for plain text", () => {
      const source =
        '<form><p>Survey</p><input value="x"><button>Send</button></form><img src="x" alt="Chart">';
      expect(plain(source)).toBe("Survey\n\nSend\n\nChart");
      expect(renderStructuredEmailHtml(source).plainText).toBe("");
    });

    it("reads text outside the cells of a malformed layout table", () => {
      expect(plain("<table><tr>a<td><table><tr><td>b</td></tr></table></td></tr></table>")).toBe(
        "a\n\nb",
      );
    });

    it("ignores element names that are properties of every object", () => {
      expect(plain("<p><constructor>a</constructor></p>")).toBe("a");
    });
  });

  describe("marked link destinations", () => {
    it("turns known destinations into links and nothing else", () => {
      const { markedPlainText } = renderStructuredEmailHtml(
        '<p><a href="https://example.com/?t=1">https://example.com/?t=1</a>(valid) ' +
          '<a href="https://real.example/">https://decoy.example</a> ' +
          '<a href="mailto:ops@example.com">write</a> &lt;b&gt; <code>https://example.com/c</code></p>',
      );

      expect(markedLinksToHtml(markedPlainText)).toBe(
        '<a href="https://example.com/?t=1">https://example.com/?t=1</a>(valid) ' +
          'https://decoy.example [<a href="https://real.example/">https://real.example/</a>] ' +
          'write [<a href="mailto:ops@example.com">ops@example.com</a>] &lt;b&gt; ' +
          '<a href="https://example.com/c">https://example.com/c</a>',
      );
      expect(withoutLinkMarks(markedPlainText)).not.toMatch(/[\ufdd0\ufdd1]/);
    });

    it("takes no marks from the source", () => {
      const { markedPlainText } = renderStructuredEmailHtml(
        "<p>&#xFDD0;https&#58;//example.com/a b&#xFDD1;</p>",
      );
      expect(markedLinksToHtml(markedPlainText)).toBe(
        '<a href="https://example.com/a">https://example.com/a</a> b',
      );
    });

    it("leaves a cut mark out of the text", () => {
      expect(markedLinksToHtml("a \ufdd0https://exam")).toBe("a https://exam");
    });
  });
});
