import { Parser } from "htmlparser2";
import {
  DomHandler,
  isTag,
  isText,
  type ChildNode,
  type Document,
  type Element,
  type ParentNode,
} from "domhandler";
import { escapeHtml, escapeHtmlAttribute, hasVisibleText, sliceWholeCharacters } from "./html.js";

const MAX_INPUT_CHARACTERS = 1_000_000;
const MAX_DOM_NODES = 20_000;
/** The document is already bounded; this only stops work that repeats for the same nodes. */
const MAX_VISITED_NODES = 100_000;
/** Nesting a browser would build too. Real mail with quoted threads stays well below it. */
const MAX_OPEN_ELEMENTS = 512;
/** Longer style attributes are read up to here. */
const MAX_STYLE_CHARACTERS = 4_096;
const MAX_MODEL_BLOCKS = 600;
const MAX_RICH_TEXT_CHARACTERS = 32_768;
const MAX_RICH_BLOCKS = 500;
const MAX_RICH_TABLE_COLUMNS = 20;
/** Wider tables are rendered without their column structure. */
const MAX_TABLE_COLUMNS = 500;
/** Uneven rows are filled up with empty cells only while the table stays this small. */
const MAX_PADDED_TABLE_CELLS = 20_000;
/** A link around several blocks repeats its destination in each; the first copy is not counted. */
const MAX_REPEATED_LINK_BYTES = 64 * 1024;
/** A column header is repeated in front of every value below it. */
const MAX_REPEATED_LABEL_CHARACTERS = 128;
/** All repeated column headers of a mail. A single document has too few cells to reach it. */
const MAX_REPEATED_LABELS_TOTAL = 1_280_000;
const MAX_IMAGE_LABEL_CHARACTERS = 256;
const OMITTED_NOTICE = "[... content omitted]";

/**
 * Noncharacters around every link destination in `markedPlainText`. They keep
 * known destinations apart from the text next to them until the message is
 * built, and never come from the source.
 */
const LINK_START = "\ufdd0";
const LINK_END = "\ufdd1";
const LINK_MARKS = /[\ufdd0\ufdd1]/g;
const MARKED_LINK = /\ufdd0([^\ufdd0\ufdd1\n]*)\ufdd1/g;

const DROPPED_ELEMENTS = new Set([
  "applet",
  "audio",
  "button",
  "canvas",
  "embed",
  "form",
  "head",
  "iframe",
  "img",
  "input",
  "link",
  "math",
  "meta",
  "noscript",
  "object",
  "option",
  "script",
  "select",
  "source",
  "style",
  "svg",
  "textarea",
  "title",
  "track",
  "video",
]);

/** Dropped from formatted messages, but their text belongs to a plain text one. */
const PLAIN_TEXT_ELEMENTS = new Set(["button", "form", "img"]);

const BLOCK_CONTAINERS = new Set([
  "address",
  "article",
  "aside",
  "body",
  "caption",
  "center",
  "div",
  "form",
  "header",
  "html",
  "main",
  "nav",
  "p",
  "section",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
]);

const INLINE_TAGS = new Map([
  ["b", "b"],
  ["strong", "b"],
  ["i", "i"],
  ["em", "i"],
  ["u", "u"],
  ["ins", "u"],
  ["s", "s"],
  ["strike", "s"],
  ["del", "s"],
  ["code", "code"],
]);

type TableKind = "key_value" | "records" | "grid";

/**
 * What the levels above need to know about a text, so that none of them has to
 * read it again. A text with nothing visible has its line breaks on both sides.
 */
interface TextLayout {
  isVisible: boolean;
  breakBefore: boolean;
  breakInside: boolean;
  breakAfter: boolean;
}

interface InlineContent {
  text: string;
  layout: TextLayout;
  /** `text` with each link's marked destination after its label, for a message without markup. */
  plainText: string;
  classicHtml: string;
  richHtml: string;
  hasLinks: boolean;
  maxDepth: number;
  containsCode: boolean;
  containsAnchor: boolean;
  /** Belongs to a link that is only on a later block; no other link may take this text. */
  isUnlinkedLabel?: boolean;
  /**
   * True when the content is escaped text with no markup of its own, so
   * adjacent plain parts can be joined and linkified as one string (a URL
   * split by <wbr>, <span> or a comment must not become a link to its
   * first half).
   */
  plain?: boolean;
}

const EMPTY_INLINE: Readonly<InlineContent> = Object.freeze({
  text: "",
  layout: { isVisible: false, breakBefore: false, breakInside: false, breakAfter: false },
  plainText: "",
  classicHtml: "",
  richHtml: "",
  hasLinks: false,
  maxDepth: 0,
  containsCode: false,
  containsAnchor: false,
  plain: true,
});

interface TableCell extends InlineContent {
  isHeader: boolean;
  isStrong: boolean;
  colspan: number;
  rowspan: number;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
}

/** One object for every cell a table is filled up with. */
const EMPTY_TABLE_CELL: Readonly<TableCell> = Object.freeze({
  ...EMPTY_INLINE,
  isHeader: false,
  isStrong: false,
  colspan: 1,
  rowspan: 1,
});

interface PositionedTableCell {
  cell: TableCell;
  column: number;
}

interface StructuredTable {
  rows: TableCell[][];
  caption: InlineContent | null;
  kind: TableKind;
  logicalColumns: number;
}

type StructuredBlock =
  | { kind: "paragraph"; content: InlineContent }
  | { kind: "heading"; level: number; content: InlineContent }
  | { kind: "pre"; text: string; plainText: string }
  | { kind: "list"; ordered: boolean; start: number; items: InlineContent[] }
  | { kind: "quote"; content: InlineContent }
  | { kind: "divider" }
  | { kind: "footer"; content: InlineContent }
  | { kind: "table"; table: StructuredTable };

interface ParseContext {
  visitedNodes: number;
  sourceTruncated: boolean;
  domTruncated: boolean;
  nodeLimitExceeded: boolean;
  modelTruncated: boolean;
  forPlainText: boolean;
  /** Off when only text is asked for: `classicHtml` and `richHtml` then stay empty. */
  withHtml: boolean;
  /** The caller only asks whether there is any block. */
  stopAtFirstBlock: boolean;
  allowance: RenderAllowance;
  /** Cells without visible text that are read again as part of a malformed table. */
  parsedCells: WeakMap<Element, InlineContent>;
  /** Anchors searched for an image without finding one; a link around them skips them. */
  withoutImage: WeakSet<Element>;
}

/** What is left of the limits that all documents of one mail share. */
export interface RenderAllowance {
  inputCharacters: number;
  paddedCells: number;
  repeatedLinkBytes: number;
  repeatedLabelCharacters: number;
}

export function createRenderAllowance(): RenderAllowance {
  return {
    inputCharacters: MAX_INPUT_CHARACTERS,
    paddedCells: MAX_PADDED_TABLE_CELLS,
    repeatedLinkBytes: MAX_REPEATED_LINK_BYTES,
    repeatedLabelCharacters: MAX_REPEATED_LABELS_TOTAL,
  };
}

/** What the elements around a node mean for it. */
interface ParseScope {
  /**
   * Which bare URLs become links: `all`, only the ones in `plainText` (inside
   * code and flattened tables), or `none` (the label of another link).
   */
  bareUrls: "all" | "plain" | "none";
  preserveLines: boolean;
  insideCode: boolean;
  insideQuote: boolean;
}

export interface StructuredHtmlOptions {
  /** Keep the text of forms, buttons and images, for a message built from `markedPlainText`. */
  forPlainText?: boolean;
  /** Turn bare URLs in the text into links. On unless the source already has every link. */
  linkBareUrls?: boolean;
  /** Line breaks in the source are line breaks in the message, as in Telegram's own HTML. */
  preserveLines?: boolean;
}

export interface StructuredHtmlStats {
  textCharacters: number;
  blocks: number;
  maxTableColumns: number;
  outputDepth: number;
}

export interface StructuredHtmlResult {
  classicHtml: string;
  plainText: string;
  /** `plainText` with every link destination marked, for `markedLinksToHtml`. */
  markedPlainText: string;
  richHtml: string | null;
  hasLinks: boolean;
  /** True when the source shows text. A divider or a synthetic notice does not count. */
  hasVisibleContent: boolean;
  richIneligibleReason:
    | "input_limit"
    | "text_limit"
    | "block_limit"
    | "column_limit"
    | "depth_limit"
    | null;
  stats: StructuredHtmlStats;
}

class BoundedDomHandler extends DomHandler {
  private parserRef: Parser | null = null;
  private nodeCount = 0;
  truncated = false;

  override onparserinit(parser: Parser): void {
    this.parserRef = parser;
    super.onparserinit(parser);
  }

  protected override addNode(node: ChildNode): void {
    this.nodeCount++;
    // The parser looks for a closing tag among all open elements, so their
    // number has to stay bounded while it runs.
    if (this.nodeCount > MAX_DOM_NODES || this.tagStack.length > MAX_OPEN_ELEMENTS) {
      this.truncated = true;
      this.parserRef?.pause();
      return;
    }
    super.addNode(node);
  }

  finishPartialDocument(): void {
    if (this.truncated) super.onend();
  }
}

function parseBoundedDocument(input: string): { document: Document; truncated: boolean } {
  const handler = new BoundedDomHandler();
  const parser = new Parser(handler, { decodeEntities: true });
  parser.end(input);
  handler.finishPartialDocument();
  return { document: handler.root, truncated: handler.truncated };
}

/**
 * Parse untrusted email HTML once into a closed, bounded model and render both
 * Telegram formats from that model. No source tag or attribute is passed
 * through verbatim.
 */
export function renderStructuredEmailHtml(
  source: string,
  options: StructuredHtmlOptions = {},
): StructuredHtmlResult {
  const { document, context } = openDocument(source, options);
  const { blocks, hasVisibleContent } = parseModel(document, context, options);
  const stats = measureRichStats(blocks);
  const richIneligibleReason = richEligibilityReason(context, stats);
  const markedPlainText = renderPlainBlocks(blocks);

  return {
    classicHtml: renderClassicBlocks(blocks),
    plainText: withoutLinkMarks(markedPlainText),
    markedPlainText,
    richHtml: richIneligibleReason === null ? renderRichBlocks(blocks) : null,
    hasLinks: blocks.some(blockHasLinks),
    hasVisibleContent,
    richIneligibleReason,
    stats,
  };
}

/**
 * The `markedPlainText` of an HTML body, with the text of forms, buttons and
 * images. Builds no markup. Several bodies of one mail share an `allowance`.
 */
export function renderMarkedPlainText(
  source: string,
  allowance: RenderAllowance = createRenderAllowance(),
): string {
  const { document, context } = openDocument(source, { forPlainText: true }, allowance);
  context.withHtml = false;
  return renderPlainBlocks(parseModel(document, context).blocks);
}

/** Whether an HTML body shows any text. Also true for one that is too large to tell. */
export function hasVisibleEmailText(source: string): boolean {
  const { document, context } = openDocument(source, { forPlainText: true });
  context.withHtml = false;
  context.stopAtFirstBlock = true;
  if (inputWasTruncated(context)) return true;
  return parseModel(document, context).hasBlocks || inputWasTruncated(context);
}

function openDocument(
  source: string,
  options: StructuredHtmlOptions,
  allowance: RenderAllowance = createRenderAllowance(),
): { document: Document; context: ParseContext } {
  const input = sliceWholeCharacters(source, allowance.inputCharacters);
  allowance.inputCharacters -= input.length;
  const parsed = parseBoundedDocument(input);
  return {
    document: parsed.document,
    context: {
      visitedNodes: 0,
      sourceTruncated: source.length > input.length,
      domTruncated: parsed.truncated,
      nodeLimitExceeded: false,
      modelTruncated: false,
      forPlainText: options.forPlainText ?? false,
      withHtml: true,
      stopAtFirstBlock: false,
      allowance,
      parsedCells: new WeakMap(),
      withoutImage: new WeakSet(),
    },
  };
}

function parseModel(
  document: Document,
  context: ParseContext,
  options: StructuredHtmlOptions = {},
): { blocks: StructuredBlock[]; hasBlocks: boolean; hasVisibleContent: boolean } {
  const blocks = parseBlocks(document.children, context, {
    bareUrls: options.linkBareUrls === false ? "none" : "all",
    preserveLines: options.preserveLines ?? false,
    insideCode: false,
    insideQuote: false,
  });
  const hasBlocks = blocks.length > 0;
  const hasVisibleContent = blocks.some(blockHasVisibleText);

  if (inputWasTruncated(context)) {
    const notice: StructuredBlock = {
      kind: "paragraph",
      content: inlineText(OMITTED_NOTICE, context),
    };
    if (blocks.length >= MAX_MODEL_BLOCKS) blocks[MAX_MODEL_BLOCKS - 1] = notice;
    else blocks.push(notice);
  }
  return { blocks, hasBlocks, hasVisibleContent };
}

function parseBlocks(
  nodes: ChildNode[],
  context: ParseContext,
  scope: ParseScope,
): StructuredBlock[] {
  const blocks: StructuredBlock[] = [];
  let inlineRun: ChildNode[] = [];

  const pushBlocks = (...added: StructuredBlock[]): void => {
    for (const block of added) {
      if (blocks.length >= MAX_MODEL_BLOCKS) {
        context.modelTruncated = true;
        return;
      }
      blocks.push(block);
    }
  };

  const flushInlineRun = (): void => {
    if (inlineRun.length === 0) return;
    const content = parseInline(inlineRun, context, scope);
    inlineRun = [];
    if (content.text) pushBlocks({ kind: "paragraph", content });
  };

  for (const node of nodes) {
    // Nothing after this would be kept.
    if (context.modelTruncated && blocks.length >= MAX_MODEL_BLOCKS) break;
    if (context.stopAtFirstBlock && blocks.length > 0) break;
    if (!enterNode(context)) break;
    if (isText(node)) {
      if (inlineRun.length > 0 || node.data.trim()) inlineRun.push(node);
      continue;
    }
    if (!isTag(node)) continue;

    const name = node.name.toLowerCase();
    if (isDropped(name, context)) continue;

    if (!isBlockElement(name)) {
      if (containsBlockChild(node)) {
        flushInlineRun();
        pushBlocks(
          ...(name === "a"
            ? parseLinkedBlocks(node, context, scope)
            : parseBlocks(node.children, context, scope)),
        );
      } else {
        inlineRun.push(node);
      }
      continue;
    }

    flushInlineRun();

    if (/^h[1-6]$/.test(name)) {
      const content = parseInline(node.children, context, scope);
      if (content.text) {
        pushBlocks({ kind: "heading", level: Number(name.slice(1)), content });
      }
      continue;
    }

    if (name === "pre") {
      const plainText = joinInline(
        node.children,
        context,
        withoutRichUrls({ ...scope, preserveLines: true }),
      ).plainText.trimEnd();
      if (plainText) pushBlocks({ kind: "pre", text: withoutLinkMarks(plainText), plainText });
      continue;
    }

    if (name === "hr") {
      pushBlocks({ kind: "divider" });
      continue;
    }

    if (isList(name)) {
      const items = listItemContents(node)
        .map((item) => parseInline(item, context, scope))
        .filter((item) => item.text);
      if (items.length > 0) {
        pushBlocks({
          kind: "list",
          ordered: name === "ol",
          start: name === "ol" ? boundedListStart(node.attribs["start"]) : 1,
          items,
        });
      }
      continue;
    }

    if (name === "blockquote") {
      const content = parseInline(node.children, context, { ...scope, insideQuote: true });
      if (content.text) pushBlocks({ kind: "quote", content });
      continue;
    }

    if (name === "footer") {
      const content = parseInline(node.children, context, scope);
      if (content.text) pushBlocks({ kind: "footer", content });
      continue;
    }

    if (name === "table") {
      pushBlocks(...parseTableElement(node, context, scope));
      continue;
    }

    if (containsBlockChild(node)) {
      pushBlocks(...parseBlocks(node.children, context, scope));
    } else {
      const content = parseInline(node.children, context, scope);
      if (content.text) pushBlocks({ kind: "paragraph", content });
    }
  }

  flushInlineRun();
  return blocks;
}

/**
 * A link around paragraphs, an image or a layout table: every text block in it
 * leads to the destination, and plain text names it once, after the last one.
 */
function parseLinkedBlocks(
  anchor: Element,
  context: ParseContext,
  scope: ParseScope,
): StructuredBlock[] {
  if (isNamedPlace(anchor)) return parseBlocks(anchor.children, context, scope);
  const blocks = parseBlocks(anchor.children, context, { ...scope, bareUrls: "none" });
  const href = safeHref(anchor.attribs["href"]);
  if (!href) return blocks;

  const carriers = blocks.filter(canCarryLink);
  const last = carriers.at(-1);
  const linksAll = carriers.length <= 1 || takeRepeatedLinks(href, carriers.length - 1, context);
  const linked = blocks.map((block): StructuredBlock => {
    if (!canCarryLink(block)) return block;
    const content =
      block === last || linksAll
        ? linkTo(block.content, href, context, block === last)
        : { ...block.content, isUnlinkedLabel: true };
    return { ...block, content };
  });
  if (last || linked.some(blockHasAnchor)) return linked;
  // Nothing but images, or content that cannot carry a link.
  if (linked.length === 0) {
    const content = imageLink(anchor, href, context);
    return content ? [{ kind: "paragraph", content }] : [];
  }
  return [...linked, { kind: "paragraph", content: destinationLink(href, context) }];
}

type ContentBlock = Extract<StructuredBlock, { content: InlineContent }>;

function canCarryLink(block: StructuredBlock): block is ContentBlock {
  return "content" in block && !block.content.containsAnchor && !block.content.isUnlinkedLabel;
}

/** Whether `copies` more copies of a destination still fit. Decided before any is made. */
function takeRepeatedLinks(href: string, copies: number, context: ParseContext): boolean {
  if (!context.withHtml) return true;
  const bytes = copies * Buffer.byteLength(escapeHtmlAttribute(href));
  if (bytes > context.allowance.repeatedLinkBytes) return false;
  context.allowance.repeatedLinkBytes -= bytes;
  return true;
}

/**
 * The content of each list item. A nested list or stray content directly in
 * the list continues the item before it, as browsers show it.
 */
function listItemContents(list: Element): ChildNode[][] {
  const items: ChildNode[][] = [];
  for (const child of list.children) {
    if (isTag(child) && child.name.toLowerCase() === "li") {
      items.push([...child.children]);
      continue;
    }
    if (!isTag(child) && !(isText(child) && child.data.trim())) continue;
    const current = items[items.length - 1];
    if (current) current.push(child);
    else if (isTag(child) && isList(child.name.toLowerCase())) {
      for (const item of listItemContents(child)) items.push(item);
    } else items.push([child]);
  }
  return items;
}

function parseTableElement(
  tableElement: Element,
  context: ParseContext,
  scope: ParseScope,
): StructuredBlock[] {
  const role = (tableElement.attribs["role"] ?? "").trim().toLowerCase();
  // A layout table is only a container: its cells are read like any other block.
  const flatten = (): StructuredBlock[] => parseBlocks(tableElement.children, context, scope);
  if (role === "presentation" || containsTable(tableElement)) return flatten();
  const cellElements = directTableRows(tableElement).map(directTableCells);
  if (cellElements.every(isSingleCell)) return flatten();

  let rows = cellElements
    .map((row) => row.map((cell) => parseTableCell(cell, context, scope)))
    .filter((row) => row.some((cell) => cell.text));
  if (rows.length === 0) return flatten();
  rows = removeEmptyUnspannedColumns(rows, context.allowance);

  const logicalColumns = measureLogicalTableColumns(rows);
  if (logicalColumns <= 1) return flatten();

  const captionElement = directChildrenNamed(tableElement, "caption")[0];
  const caption = captionElement ? parseInline(captionElement.children, context, scope) : null;
  const inferredHeader = isHeaderRow(rows[0] ?? [], rows.slice(1));
  if (inferredHeader) {
    rows[0] = (rows[0] ?? []).map((cell) => ({ ...cell, isHeader: true }));
  }

  const headerRowCount = countLeadingHeaderRows(rows);
  const kind: TableKind =
    headerRowCount > 1 || logicalColumns > MAX_TABLE_COLUMNS
      ? "grid"
      : inferredHeader && takeRepeatedLabels(rows, context.allowance)
        ? "records"
        : !inferredHeader && isKeyValueTable(rows)
          ? "key_value"
          : "grid";
  if (kind === "key_value") {
    rows = rows.map((row) =>
      row.map((cell, index) => (index % 2 === 0 ? { ...cell, isHeader: true } : cell)),
    );
  }

  return [{ kind: "table", table: { rows, caption, kind, logicalColumns } }];
}

/** Whether the headers of a table still fit in front of all values below them. */
function takeRepeatedLabels(rows: TableCell[][], allowance: RenderAllowance): boolean {
  const longest = (rows[0] ?? []).reduce((max, { text }) => Math.max(max, text.length), 0);
  const values = rows.slice(1).reduce((sum, row) => sum + row.filter(({ text }) => text).length, 0);
  const characters = values * Math.min(longest, MAX_REPEATED_LABEL_CHARACTERS);
  if (characters > allowance.repeatedLabelCharacters) return false;
  allowance.repeatedLabelCharacters -= characters;
  return true;
}

/** A row that adds no second column to its table. */
function isSingleCell(row: Element[]): boolean {
  return (
    row.length <= 1 &&
    row.every(
      ({ attribs }) => boundedSpan(attribs["colspan"]) * boundedSpan(attribs["rowspan"]) === 1,
    )
  );
}

function parseTableCell(cell: Element, context: ParseContext, scope: ParseScope): TableCell {
  const content = parseInline(cell.children, context, scope);
  const name = cell.name.toLowerCase();
  return {
    ...content,
    isHeader: name === "th",
    isStrong: name === "th" || isEntireCellStrong(cell, context),
    colspan: boundedSpan(cell.attribs["colspan"]),
    rowspan: boundedSpan(cell.attribs["rowspan"]),
    align: safeAlign(cell.attribs["align"]),
    valign: safeVAlign(cell.attribs["valign"]),
  };
}

/** The content of one block. Whitespace is settled here, once for all levels below. */
function parseInline(nodes: ChildNode[], context: ParseContext, scope: ParseScope): InlineContent {
  return settleWhitespace(joinInline(nodes, context, scope));
}

function settleWhitespace(content: InlineContent): InlineContent {
  if (!content.layout.isVisible) return EMPTY_INLINE;
  const text = normalizeInlineWhitespace(content.text);
  return {
    ...content,
    text,
    layout: { ...content.layout, breakBefore: false, breakAfter: false },
    plainText: normalizeInlineWhitespace(content.plainText),
    classicHtml: normalizeInlineWhitespace(content.classicHtml),
    richHtml: normalizeInlineRichHtml(content.richHtml),
    hasLinks: content.hasLinks || /(?:https?:\/\/|mailto:)\S+/iu.test(text),
  };
}

/** Text that may still be joined with the text next to it, or complete content. */
type InlinePart = string | InlineContent;

function joinInline(nodes: ChildNode[], context: ParseContext, scope: ParseScope): InlineContent {
  const parts: InlinePart[] = [];
  for (const node of nodes) expandInlineNode(node, context, scope, parts);
  return joinParts(linkifyPlainRuns(parts, context, scope));
}

function joinParts(parts: readonly InlineContent[]): InlineContent {
  const joined = { text: "", plainText: "", classicHtml: "", richHtml: "" };
  let layout = EMPTY_INLINE.layout;
  for (const part of parts) {
    joined.text += part.text;
    joined.plainText += part.plainText;
    joined.classicHtml += part.classicHtml;
    joined.richHtml += part.richHtml;
    layout = joinLayouts(layout, part.layout);
  }
  return {
    ...joined,
    layout,
    hasLinks: parts.some((part) => part.hasLinks),
    maxDepth: deepest(parts),
    containsCode: parts.some((part) => part.containsCode),
    containsAnchor: parts.some((part) => part.containsAnchor),
    plain: parts.every((part) => part.plain === true),
  };
}

function readLayout(text: string): TextLayout {
  const shown = text.trim();
  if (!shown) {
    const hasBreak = text.includes("\n");
    return { isVisible: false, breakBefore: hasBreak, breakInside: false, breakAfter: hasBreak };
  }
  const start = text.length - text.trimStart().length;
  return {
    isVisible: true,
    breakBefore: text.slice(0, start).includes("\n"),
    breakInside: shown.includes("\n"),
    breakAfter: text.slice(start + shown.length).includes("\n"),
  };
}

function joinLayouts(first: TextLayout, second: TextLayout): TextLayout {
  const isBreakBetween = first.breakAfter || second.breakBefore;
  if (!first.isVisible || !second.isVisible) {
    return {
      isVisible: first.isVisible || second.isVisible,
      breakBefore: first.isVisible ? first.breakBefore : isBreakBetween,
      breakInside: first.breakInside || second.breakInside,
      breakAfter: second.isVisible ? second.breakAfter : isBreakBetween,
    };
  }
  return {
    isVisible: true,
    breakBefore: first.breakBefore,
    breakInside: first.breakInside || second.breakInside || isBreakBetween,
    breakAfter: second.breakAfter,
  };
}

/**
 * A transparent wrapper (span, font, …) adds no markup of its own, so its
 * children join the enclosing part list directly. That way a URL split by a
 * wrapper boundary is one run, while formatted descendants (<b>, <a>, …)
 * inside the wrapper are still handled by their own branch.
 */
function expandInlineNode(
  node: ChildNode,
  context: ParseContext,
  scope: ParseScope,
  parts: InlinePart[],
): void {
  if (!enterNode(context)) return;
  if (isText(node)) {
    parts.push(readText(node.data, scope));
    return;
  }
  if (!isTag(node)) return;
  const name = node.name.toLowerCase();
  if (isDropped(name, context)) return;
  if (name === "img") {
    // In a link the image only matters when there is no other text.
    const description = scope.bareUrls === "none" ? "" : imageLabel(node.attribs["alt"] ?? "");
    if (description) parts.push({ ...inlineText(` ${description} `, context), plain: false });
    return;
  }
  if (
    name === "br" ||
    name === "li" ||
    name === "dt" ||
    name === "dd" ||
    (name === "a" && !isNamedPlace(node)) ||
    INLINE_TAGS.has(name) ||
    isBlockElement(name)
  ) {
    parts.push(parseInlineElement(node, name, context, scope));
    return;
  }
  for (const child of node.children) expandInlineNode(child, context, scope, parts);
}

/** Line breaks in the source are spaces, except in preformatted text. */
function readText(data: string, scope: ParseScope): string {
  const text = data.replace(LINK_MARKS, "");
  return scope.preserveLines
    ? text.replace(/\r\n?/g, "\n")
    : text.replace(/[ \t\r\n\f\v\u00a0]+/g, " ");
}

/** Join each maximal run of plain parts and linkify the joined text once. */
function linkifyPlainRuns(
  parts: InlinePart[],
  context: ParseContext,
  scope: ParseScope,
): InlineContent[] {
  const out: InlineContent[] = [];
  let run: string[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    out.push(inlineText(run.join(""), context, scope.bareUrls));
    run = [];
  };
  for (const part of parts) {
    if (typeof part === "string") run.push(part);
    else if (part.plain === true) run.push(part.text);
    else {
      flush();
      out.push(part);
    }
  }
  flush();
  return out;
}

function parseInlineElement(
  node: Element,
  name: string,
  context: ParseContext,
  scope: ParseScope,
): InlineContent {
  if (name === "br") {
    return lineBreak(context);
  }
  const parsedCell = context.parsedCells.get(node);
  if (parsedCell) return onOwnLines(parsedCell, context);
  if (name === "a") return parseInlineLink(node, context, scope);
  if (name === "table") return parseInlineTable(node, context, scope);
  if (name === "blockquote") return parseInlineQuote(node, context, scope);

  if (name === "pre") {
    return onOwnLines(
      joinInline(node.children, context, withoutRichUrls({ ...scope, preserveLines: true })),
      context,
    );
  }

  const safeTag = INLINE_TAGS.get(name);
  if (safeTag === "code") {
    // Text in code stays literal, and code inside code is the same code.
    const child = joinInline(
      node.children,
      context,
      withoutRichUrls({ ...scope, insideCode: true }),
    );
    if (!child.text || scope.insideCode) return { ...child, plain: false };
    if (child.containsAnchor) return { ...child, containsCode: false };
    const html = context.withHtml ? `<code>${escapeHtml(child.text)}</code>` : "";
    return {
      text: child.text,
      layout: child.layout,
      plainText: child.plainText,
      classicHtml: html,
      richHtml: html,
      hasLinks: child.hasLinks,
      maxDepth: 1,
      containsCode: true,
      containsAnchor: false,
    };
  }

  const child = joinInline(node.children, context, scope);
  if (name === "hr") return lineBreak(context);
  if (name === "li") {
    if (!child.layout.isVisible) return gap(context);
    const next = nextContent(node.next);
    const inList = isTagNamed(node.parent, isList) && !next;
    const after = inList || isTagNamed(next, isListItem) ? "" : "\n";
    return onOwnLines(child, context, listItemPrefix(node), "\n", after);
  }
  if (isList(name)) {
    // Its items already begin on new lines.
    const before = isTagNamed(nextContent(node.children[0]), isListOrItem) ? "" : "\n";
    const endsItem = isTagNamed(node.parent, isListItem) && !nextContent(node.next);
    return onOwnLines(child, context, "", before, endsItem ? "" : "\n");
  }
  if (safeTag) {
    if (!child.text || child.containsCode) return child;
    return {
      ...child,
      classicHtml: context.withHtml ? `<${safeTag}>${child.classicHtml}</${safeTag}>` : "",
      richHtml: context.withHtml ? `<${safeTag}>${child.richHtml}</${safeTag}>` : "",
      maxDepth: child.maxDepth + 1,
      plain: false,
    };
  }
  return onOwnLines(child, context);
}

function lineBreak(context: ParseContext): InlineContent {
  return { ...inlineText("\n", context), plain: false };
}

function gap(context: ParseContext): InlineContent {
  return { ...inlineText(" ", context), plain: false };
}

function separate(parts: InlineContent[], separator: InlineContent): InlineContent[] {
  return parts.flatMap((part, index) => (index > 0 ? [separator, part] : [part]));
}

function onOwnLines(
  content: InlineContent,
  context: ParseContext,
  prefix = "",
  before = "\n",
  after = "\n",
): InlineContent {
  // Nothing to show, but the text before and after it stays apart.
  if (!content.layout.isVisible && !content.layout.breakBefore) return gap(context);
  const { withHtml } = context;
  return {
    ...content,
    text: `${before}${prefix}${content.text}${after}`,
    layout: joinLayouts(
      joinLayouts(readLayout(before + prefix), content.layout),
      readLayout(after),
    ),
    plainText: `${before}${prefix}${content.plainText}${after}`,
    classicHtml: withHtml ? `${before}${prefix}${content.classicHtml}${after}` : "",
    richHtml: withHtml ? `${before && BREAK}${prefix}${content.richHtml}${after && BREAK}` : "",
    plain: false,
  };
}

/** The node itself or the first one after it that is more than whitespace. */
function nextContent(from: ChildNode | null | undefined): ChildNode | null {
  let node = from ?? null;
  while (node && !isTag(node) && !(isText(node) && node.data.trim())) node = node.next;
  return node;
}

function isTagNamed(
  node: ParentNode | ChildNode | null,
  matches: (name: string) => boolean,
): boolean {
  return node !== null && isTag(node) && matches(node.name.toLowerCase());
}

function parseInlineLink(node: Element, context: ParseContext, scope: ParseScope): InlineContent {
  // Text under a source anchor keeps that anchor's destination.
  const label = joinInline(node.children, context, { ...scope, bareUrls: "none" });
  const href = safeHref(node.attribs["href"]);
  // A dropped destination leaves its label as text that must not be
  // re-linked from the label's own words.
  if (!href) return { ...label, plain: false };
  if (label.layout.isVisible) return linkTo(label, href, context);
  const link = imageLink(node, href, context);
  return link ? joinParts([gap(context), link, gap(context)]) : { ...label, plain: false };
}

/** An anchor without an address only names a place; the text in it is ordinary text. */
function isNamedPlace(anchor: Element): boolean {
  return anchor.attribs["href"] === undefined;
}

function linkTo(
  label: InlineContent,
  href: string,
  context: ParseContext,
  nameDestination = true,
): InlineContent {
  // Malformed email HTML can nest anchors. Keep the already-normalized
  // inner link and discard the outer destination; Telegram link entities
  // cannot contain another link entity.
  if (label.containsAnchor) return { ...label, hasLinks: true };
  const anchor = (content: string): string => {
    if (!context.withHtml) return "";
    const shown = label.containsCode ? escapeHtml(label.text) : content;
    return `<a href="${escapeHtmlAttribute(href)}">${shown}</a>`;
  };
  return {
    text: label.text,
    layout: label.layout,
    plainText: nameDestination ? withDestination(label.plainText, href) : label.plainText,
    classicHtml: anchor(label.classicHtml),
    richHtml: anchor(label.richHtml),
    hasLinks: true,
    maxDepth: label.containsCode ? 1 : label.maxDepth + 1,
    containsCode: false,
    containsAnchor: true,
  };
}

/** A link without text of its own: images show their description, a button its text. */
function imageLink(anchor: Element, href: string, context: ParseContext): InlineContent | null {
  const labels: string[] = [];
  let found = false;
  const pending: ChildNode[] = [...anchor.children].reverse();
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (isText(node)) labels.push(node.data);
    if (!isTag(node) || context.withoutImage.has(node)) continue;
    const name = node.name.toLowerCase();
    if (name === "img") labels.push(node.attribs["alt"] ?? "");
    if (name === "img" || name === "svg" || name === "button") found = true;
    if (name === "button" || !DROPPED_ELEMENTS.has(name)) {
      for (const child of [...node.children].reverse()) pending.push(child);
    }
  }
  if (!found) {
    context.withoutImage.add(anchor);
    return null;
  }
  const label = imageLabel(labels.join(" "));
  return label ? linkTo(inlineText(label, context), href, context) : destinationLink(href, context);
}

function imageLabel(raw: string): string {
  const text = raw.replace(LINK_MARKS, "").replace(/\s+/g, " ").trim();
  return sliceWholeCharacters(text, MAX_IMAGE_LABEL_CHARACTERS);
}

/** A link shown as where it leads: its host in formatted messages, all of it in plain text. */
function destinationLink(href: string, context: ParseContext): InlineContent {
  const { host, pathname } = new URL(href);
  const link = linkTo(inlineText(host || pathname, context), href, context);
  return { ...link, plainText: markDestination(shownDestination(href)) };
}

function parseInlineQuote(node: Element, context: ParseContext, scope: ParseScope): InlineContent {
  const child = joinInline(node.children, context, { ...scope, insideQuote: true });
  const lines = onOwnLines(child, context);
  // One level of marks is enough to tell quoted lines from the reply.
  if (scope.insideQuote || !child.text) return lines;
  const quoted = normalizeInlineWhitespace(child.plainText);
  return { ...lines, plainText: quoted ? `\n${quotePlainText(quoted)}\n` : "\n" };
}

/** A table inside a list item, a quote or a cell: one line per row. */
function parseInlineTable(table: Element, context: ParseContext, scope: ParseScope): InlineContent {
  const cellScope = withoutRichUrls(scope);
  const parsed: [Element, InlineContent][] = [];
  const parse = (element: Element): InlineContent => {
    const content = joinInline(element.children, context, cellScope);
    parsed.push([element, content]);
    return content;
  };
  const lines = directChildrenNamed(table, "caption").map(parse);
  for (const row of directTableRows(table)) {
    const cells = directTableCells(row)
      // Text in several nested tables is trimmed once, in the innermost one.
      .map((cell) => (containsTable(cell) ? parse(cell) : settleWhitespace(parse(cell))))
      .filter((cell) => cell.layout.isVisible);
    const separator = cells.some((cell) => cell.layout.breakInside)
      ? lineBreak(context)
      : inlineText(" · ", context);
    lines.push(joinParts(separate(cells, separator)));
  }
  const rows = lines.filter((line) => line.layout.isVisible);
  if (rows.length > 0) return onOwnLines(joinParts(separate(rows, lineBreak(context))), context);
  // Malformed tables hold their text outside cells.
  for (const [element, content] of parsed) context.parsedCells.set(element, content);
  return onOwnLines(joinInline(table.children, context, cellScope), context);
}

/** Code and flattened tables: a bare URL there may be a label, so it gets no link of its own. */
function withoutRichUrls(scope: ParseScope): ParseScope {
  return scope.bareUrls === "all" ? { ...scope, bareUrls: "plain" } : scope;
}

function shownDestination(href: string): string {
  return href.replace(/^mailto:/, "");
}

/** `label [destination]`, or only the label when it says the same. */
function withDestination(label: string, href: string): string {
  const shown = label.trim();
  const destination = shownDestination(href);
  const start = label.length - label.trimStart().length;
  const before = label.slice(0, start);
  const after = label.slice(start + shown.length);
  if (shown === destination || `${shown}/` === destination) {
    return `${before}${markDestination(shown)}${after}`;
  }
  return `${before}${shown} [${markDestination(destination)}]${after}`;
}

function markDestination(shown: string): string {
  return `${LINK_START}${shown}${LINK_END}`;
}

export function withoutLinkMarks(marked: string): string {
  return marked.replace(LINK_MARKS, "");
}

/**
 * `markedPlainText`, or a part of it, as HTML with a link for every marked
 * destination. Nothing else in the text becomes a link.
 */
export function markedLinksToHtml(marked: string): string {
  let html = "";
  let cursor = 0;
  for (const match of marked.matchAll(MARKED_LINK)) {
    const shown = match[1] ?? "";
    const href = safeHref(shown) ?? safeHref(`mailto:${shown}`);
    html += escapeHtml(withoutLinkMarks(marked.slice(cursor, match.index)));
    html += href
      ? `<a href="${escapeHtmlAttribute(href)}">${escapeHtml(shown)}</a>`
      : escapeHtml(shown);
    cursor = match.index + match[0].length;
  }
  return html + escapeHtml(withoutLinkMarks(marked.slice(cursor)));
}

function deepest(contents: readonly InlineContent[]): number {
  return contents.reduce((max, { maxDepth }) => Math.max(max, maxDepth), 0);
}

function renderClassicBlocks(blocks: StructuredBlock[]): string {
  return blocks
    .map((block) => renderClassicBlock(block))
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

function renderClassicBlock(block: StructuredBlock): string {
  switch (block.kind) {
    case "paragraph":
      return block.content.classicHtml;
    case "heading":
      return renderClassicBold(block.content);
    case "pre":
      return `<pre>${escapeHtml(block.text)}</pre>`;
    case "list":
      return block.items
        .map(
          (item, index) => `${block.ordered ? `${block.start + index}.` : "•"} ${item.classicHtml}`,
        )
        .join("\n");
    case "quote":
      return `&gt; ${block.content.classicHtml.replace(/\n/g, "\n&gt; ")}`;
    case "divider":
      return "────────";
    case "footer":
      return block.content.classicHtml;
    case "table":
      return renderClassicTable(block.table);
  }
}

function renderClassicBold(content: InlineContent): string {
  return content.containsCode ? content.classicHtml : `<b>${content.classicHtml}</b>`;
}

function classicLabel(label: InlineContent | undefined, fallback: string): string {
  if (!label?.containsAnchor) {
    return `<b>${label?.text ? escapeHtml(withoutColon(label.text)) : fallback}:</b>`;
  }
  return renderClassicBold(label) + (label.text.endsWith(":") ? "" : ":");
}

function renderClassicTable(table: StructuredTable): string {
  const caption = table.caption?.classicHtml ? `${renderClassicBold(table.caption)}\n` : "";

  if (table.kind === "key_value") {
    const rows = table.rows.map((row) => {
      const pairs: string[] = [];
      for (let index = 0; index < row.length; index += 2) {
        const label = row[index];
        const value = row[index + 1];
        if (!label?.text && !value?.text) continue;
        if (!value?.text) {
          pairs.push(label?.classicHtml ?? "");
          continue;
        }
        pairs.push(`${classicLabel(label, `Field ${index / 2 + 1}`)} ${value.classicHtml}`);
      }
      return pairs.join(" · ");
    });
    return caption + rows.join("\n");
  }

  if (table.kind === "records" && table.rows.length > 1) {
    const positionedRows = positionTableRows(table.rows).rows;
    const headers = expandHeaderCells(positionedRows[0] ?? []);
    const legend = headerLegend(positionedRows[0] ?? [], "classicHtml");
    const records = positionedRows.slice(1).map((row) => {
      const titleCell = row.find(({ column }) => column === 0)?.cell;
      const title = titleCell?.classicHtml
        ? escapeHtml(titleLabel(headers)) + renderClassicBold(titleCell)
        : "";
      const fields = row.flatMap(({ cell, column }) => {
        if (column === 0 || !cell.text) return [];
        return [`${escapeHtml(repeatedLabel(headers, column))}: ${cell.classicHtml}`];
      });
      return [title, fields.join(" · ")].filter(Boolean).join("\n");
    });
    return caption + legend + records.join("\n\n");
  }

  const rows = table.rows.map((row) =>
    row.flatMap((cell) => (cell.text ? [cell.classicHtml] : [])).join(" · "),
  );
  return caption + rows.join("\n");
}

/** The first column's header, unless that corner of the table is empty. */
function titleLabel(headers: Map<number, TableCell>): string {
  return headers.get(0)?.text ? `${repeatedLabel(headers, 0)}: ` : "";
}

/** The header row in full, once, when the labels repeated below it lack a link or the end. */
function headerLegend(headers: PositionedTableCell[], format: "classicHtml" | "plainText"): string {
  const isRepeatedInFull = headers.every(
    ({ cell }) => cell.text.length <= MAX_REPEATED_LABEL_CHARACTERS && !cell.containsAnchor,
  );
  if (isRepeatedInFull) return "";
  const labels = headers.flatMap(({ cell }) => (cell.text ? [cell[format]] : []));
  return `${labels.join(" · ")}\n\n`;
}

/** The label brings its own colon in many mails; one is enough. */
function withoutColon(label: string): string {
  return label.endsWith(":") ? label.slice(0, -1).trimEnd() : label;
}

function repeatedLabel(headers: Map<number, TableCell>, column: number): string {
  const text = headers.get(column)?.text;
  if (!text) return `Column ${column + 1}`;
  if (text.length <= MAX_REPEATED_LABEL_CHARACTERS) return withoutColon(text);
  return `${sliceWholeCharacters(text, MAX_REPEATED_LABEL_CHARACTERS - 1)}…`;
}

function renderPlainBlocks(blocks: StructuredBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "paragraph":
        case "heading":
        case "footer":
          return block.content.plainText;
        case "quote":
          return quotePlainText(block.content.plainText);
        case "pre":
          return block.plainText;
        case "divider":
          return "────────";
        case "list":
          return block.items
            .map(
              (item, index) =>
                `${block.ordered ? `${block.start + index}.` : "•"} ${item.plainText}`,
            )
            .join("\n");
        case "table":
          return renderPlainTable(block.table);
      }
    })
    .filter(Boolean)
    .join("\n\n")
    .trim();
}

/** Every line marked, the way mail clients quote in plain text. */
function quotePlainText(text: string): string {
  return `> ${text.replace(/\n/g, "\n> ")}`.replace(/> $/gm, ">");
}

function renderPlainTable(table: StructuredTable): string {
  const caption = table.caption?.plainText ? `${table.caption.plainText}\n` : "";
  if (table.kind === "key_value") {
    return (
      caption +
      table.rows
        .map((row) => {
          const pairs: string[] = [];
          for (let index = 0; index < row.length; index += 2) {
            const label = row[index]?.plainText;
            const value = row[index + 1]?.plainText;
            if (label && value) pairs.push(`${withoutColon(label)}: ${value}`);
            else if (label || value) pairs.push(label || value || "");
          }
          return pairs.join(" · ");
        })
        .join("\n")
    );
  }
  if (table.kind === "records" && table.rows.length > 1) {
    const positionedRows = positionTableRows(table.rows).rows;
    const headers = expandHeaderCells(positionedRows[0] ?? []);
    return (
      caption +
      headerLegend(positionedRows[0] ?? [], "plainText") +
      positionedRows
        .slice(1)
        .map((row) => {
          const titleCell = row.find(({ column }) => column === 0)?.cell;
          const title = titleCell?.text ? titleLabel(headers) + titleCell.plainText : "";
          const fields = row.flatMap(({ cell, column }) =>
            column > 0 && cell.text ? [`${repeatedLabel(headers, column)}: ${cell.plainText}`] : [],
          );
          return [title, fields.join(" · ")].filter(Boolean).join("\n");
        })
        .join("\n\n")
    );
  }
  return (
    caption +
    table.rows
      .map((row) => row.flatMap((cell) => (cell.text ? [cell.plainText] : [])).join(" · "))
      .join("\n")
  );
}

function renderRichBlocks(blocks: StructuredBlock[]): string {
  return blocks
    .map((block) => {
      switch (block.kind) {
        case "paragraph":
          return `<p>${block.content.richHtml}</p>`;
        case "heading":
          return `<h${block.level}>${block.content.richHtml}</h${block.level}>`;
        case "pre":
          return `<pre>${escapeHtml(block.text)}</pre>`;
        case "list": {
          const tag = block.ordered ? "ol" : "ul";
          const start = block.ordered && block.start !== 1 ? ` start="${block.start}"` : "";
          return `<${tag}${start}>${block.items.map((item) => `<li>${item.richHtml}</li>`).join("")}</${tag}>`;
        }
        case "quote":
          return `<blockquote>${block.content.richHtml}</blockquote>`;
        case "divider":
          return "<hr>";
        case "footer":
          return `<footer>${block.content.richHtml}</footer>`;
        case "table":
          return renderRichTable(block.table);
      }
    })
    .join("");
}

function renderRichTable(table: StructuredTable): string {
  const caption = table.caption?.richHtml ? `<caption>${table.caption.richHtml}</caption>` : "";
  const rows = table.rows
    .map((row) => {
      const cells = row
        .map((cell) => {
          const tag = cell.isHeader ? "th" : "td";
          const attrs = [
            cell.colspan > 1 ? `colspan="${cell.colspan}"` : "",
            cell.rowspan > 1 ? `rowspan="${cell.rowspan}"` : "",
            cell.align ? `align="${cell.align}"` : "",
            cell.valign ? `valign="${cell.valign}"` : "",
          ]
            .filter(Boolean)
            .join(" ");
          return `<${tag}${attrs ? ` ${attrs}` : ""}>${cell.richHtml}</${tag}>`;
        })
        .join("");
      return `<tr>${cells}</tr>`;
    })
    .join("");
  return `<table bordered compact>${caption}${rows}</table>`;
}

function measureRichStats(blocks: StructuredBlock[]): StructuredHtmlStats {
  let textCharacters = 0;
  let blockCount = 0;
  let maxTableColumns = 0;
  let outputDepth = 0;

  for (const block of blocks) {
    blockCount += 1;
    switch (block.kind) {
      case "paragraph":
      case "heading":
      case "quote":
      case "footer":
        textCharacters += codePointLength(block.content.text);
        outputDepth = Math.max(outputDepth, 1 + block.content.maxDepth);
        break;
      case "pre":
        textCharacters += codePointLength(block.text);
        outputDepth = Math.max(outputDepth, 1);
        break;
      case "list":
        blockCount += block.items.length;
        textCharacters += block.items.reduce((sum, item) => sum + codePointLength(item.text), 0);
        outputDepth = Math.max(outputDepth, 2 + deepest(block.items));
        break;
      case "divider":
        outputDepth = Math.max(outputDepth, 1);
        break;
      case "table":
        blockCount += block.table.rows.length;
        maxTableColumns = Math.max(maxTableColumns, block.table.logicalColumns);
        textCharacters += block.table.rows.reduce(
          (sum, row) => sum + row.reduce((rowSum, cell) => rowSum + codePointLength(cell.text), 0),
          block.table.caption ? codePointLength(block.table.caption.text) : 0,
        );
        for (const row of block.table.rows) outputDepth = Math.max(outputDepth, 3 + deepest(row));
        if (block.table.caption) {
          outputDepth = Math.max(outputDepth, 2 + block.table.caption.maxDepth);
        }
        break;
    }
  }

  return { textCharacters, blocks: blockCount, maxTableColumns, outputDepth };
}

function richEligibilityReason(
  context: ParseContext,
  stats: StructuredHtmlStats,
): StructuredHtmlResult["richIneligibleReason"] {
  if (inputWasTruncated(context)) return "input_limit";
  if (stats.textCharacters > MAX_RICH_TEXT_CHARACTERS) return "text_limit";
  if (stats.blocks > MAX_RICH_BLOCKS) return "block_limit";
  if (stats.maxTableColumns > MAX_RICH_TABLE_COLUMNS) return "column_limit";
  if (stats.outputDepth > 16) return "depth_limit";
  return null;
}

function inputWasTruncated(context: ParseContext): boolean {
  return (
    context.sourceTruncated ||
    context.domTruncated ||
    context.nodeLimitExceeded ||
    context.modelTruncated
  );
}

/** Whether any text in the block is the label of a link, not just an address by itself. */
function blockHasAnchor(block: StructuredBlock): boolean {
  if ("content" in block) return block.content.containsAnchor;
  if (block.kind === "list") return block.items.some((item) => item.containsAnchor);
  if (block.kind !== "table") return false;
  const { caption, rows } = block.table;
  return (
    Boolean(caption?.containsAnchor) || rows.some((row) => row.some((cell) => cell.containsAnchor))
  );
}

function blockHasVisibleText(block: StructuredBlock): boolean {
  if ("content" in block) return hasVisibleText(block.content.text);
  switch (block.kind) {
    case "divider":
      return false;
    case "pre":
      return hasVisibleText(block.text);
    case "list":
      return block.items.some((item) => hasVisibleText(item.text));
    case "table":
      return (
        hasVisibleText(block.table.caption?.text ?? "") ||
        block.table.rows.some((row) => row.some((cell) => hasVisibleText(cell.text)))
      );
  }
}

function blockHasLinks(block: StructuredBlock): boolean {
  switch (block.kind) {
    case "paragraph":
    case "heading":
    case "quote":
    case "footer":
      return block.content.hasLinks;
    case "list":
      return block.items.some((item) => item.hasLinks);
    case "table":
      return (
        Boolean(block.table.caption?.hasLinks) ||
        block.table.rows.some((row) => row.some((cell) => cell.hasLinks))
      );
    case "pre":
      return /(?:https?:\/\/|mailto:)\S+/iu.test(block.text);
    default:
      return false;
  }
}

function isBlockElement(name: string): boolean {
  return (
    BLOCK_CONTAINERS.has(name) || /^(?:h[1-6]|blockquote|footer|hr|ol|pre|table|ul)$/.test(name)
  );
}

function isList(name: string): boolean {
  return name === "ul" || name === "ol";
}

function isListItem(name: string): boolean {
  return name === "li";
}

function isListOrItem(name: string): boolean {
  return isList(name) || isListItem(name);
}

function isDropped(name: string, context: ParseContext): boolean {
  return DROPPED_ELEMENTS.has(name) && !(context.forPlainText && PLAIN_TEXT_ELEMENTS.has(name));
}

function containsBlockChild(element: Element): boolean {
  return element.children.some((child) => isTag(child) && isBlockElement(child.name.toLowerCase()));
}

function directChildrenNamed(element: Element, name: string): Element[] {
  return element.children.filter(
    (child): child is Element => isTag(child) && child.name.toLowerCase() === name,
  );
}

function directTableRows(table: Element): Element[] {
  const rows: Element[] = [];
  for (const child of table.children) {
    if (!isTag(child)) continue;
    const name = child.name.toLowerCase();
    if (name === "tr") rows.push(child);
    if (name === "thead" || name === "tbody" || name === "tfoot") {
      rows.push(...directChildrenNamed(child, "tr"));
    }
  }
  return rows;
}

function directTableCells(row: Element): Element[] {
  return row.children.filter(
    (node): node is Element => isTag(node) && /^(?:td|th)$/i.test(node.name),
  );
}

function containsTable(element: Element): boolean {
  const pending: ChildNode[] = [...element.children];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (!isTag(node)) continue;
    if (node.name.toLowerCase() === "table") return true;
    for (const child of node.children) pending.push(child);
  }
  return false;
}

function isEntireCellStrong(element: Element, context: ParseContext): boolean {
  const cellIsStrong = resolveStrongState(false, element);
  const pending = element.children.map((node) => ({ node, strong: cellIsStrong }));
  let hasVisibleText = false;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current) break;
    if (!enterNode(context)) return false;
    if (isText(current.node)) {
      if (!current.node.data.trim()) continue;
      hasVisibleText = true;
      if (!current.strong) return false;
      continue;
    }
    if (!isTag(current.node)) continue;
    const name = current.node.name.toLowerCase();
    if (isDropped(name, context)) continue;
    const strong = resolveStrongState(current.strong, current.node);
    for (const child of current.node.children) {
      pending.push({ node: child, strong });
    }
  }
  return hasVisibleText;
}

function resolveStrongState(inherited: boolean, element: Element): boolean {
  const name = element.name.toLowerCase();
  let strong = inherited || name === "b" || name === "strong";
  const inlineWeight = lastFontWeight(element.attribs["style"]);
  if (inlineWeight === "bold") strong = true;
  if (inlineWeight === "normal") strong = false;
  return strong;
}

const IMPORTANT = "!important";

function lastFontWeight(style: string | undefined): "bold" | "normal" | null {
  let result: "bold" | "normal" | null = null;
  for (const declaration of (style ?? "").slice(0, MAX_STYLE_CHARACTERS).split(";")) {
    const colon = declaration.indexOf(":");
    if (declaration.slice(0, Math.max(colon, 0)).trim().toLowerCase() !== "font-weight") continue;
    let value = declaration
      .slice(colon + 1)
      .trim()
      .toLowerCase();
    if (value.endsWith(IMPORTANT)) value = value.slice(0, -IMPORTANT.length).trimEnd();
    if (value === "bold" || value === "bolder") {
      result = "bold";
      continue;
    }
    if (value === "normal" || value === "lighter") {
      result = "normal";
      continue;
    }
    if (/^\d{3,4}$/.test(value)) {
      const numeric = Number(value);
      if (numeric >= 600 && numeric <= 1000) result = "bold";
      else if (numeric >= 100 && numeric <= 500) result = "normal";
    }
  }
  return result;
}

function removeEmptyUnspannedColumns(
  rows: TableCell[][],
  allowance: RenderAllowance,
): TableCell[][] {
  if (rows.some((row) => row.some((cell) => cell.colspan > 1 || cell.rowspan > 1))) return rows;
  const used: boolean[] = [];
  for (const row of rows) {
    row.forEach((cell, index) => {
      if (cell.text) used[index] = true;
    });
  }
  const keep = Array.from(used.keys()).filter((index) => used[index]);
  const sparse = rows.map((row) => row.filter((_, index) => used[index]));
  const size = keep.length * rows.length;
  const missing = size - sparse.reduce((sum, row) => sum + row.length, 0);
  if (size > MAX_PADDED_TABLE_CELLS || missing > allowance.paddedCells) return sparse;
  allowance.paddedCells -= missing;
  return rows.map((row) => keep.map((index) => row[index] ?? EMPTY_TABLE_CELL));
}

function isHeaderRow(firstRow: TableCell[], otherRows: TableCell[][]): boolean {
  if (firstRow.length === 0 || otherRows.length === 0) return false;
  if (firstRow.every((cell) => cell.isHeader)) return true;
  return firstRow.every((cell) => cell.isStrong && cell.text);
}

function countLeadingHeaderRows(rows: TableCell[][]): number {
  let count = 0;
  for (const row of rows) {
    if (!row.every((cell) => cell.isHeader)) break;
    count++;
  }
  return count;
}

function isKeyValueTable(rows: TableCell[][]): boolean {
  if (rows.length === 0) return false;
  return rows.every((row) => {
    if (row.length < 2 || row.length % 2 !== 0) return false;
    if (row.some((cell) => cell.colspan !== 1 || cell.rowspan !== 1)) return false;
    let completePairs = 0;
    for (let index = 0; index < row.length; index += 2) {
      const label = row[index];
      const value = row[index + 1];
      if (!label?.text || !value?.text) continue;
      if (!(label.isHeader || label.isStrong || looksLikeLabel(label.text))) return false;
      completePairs++;
    }
    return completePairs > 0;
  });
}

function looksLikeLabel(text: string): boolean {
  const value = text.trim();
  return value.length > 0 && value.length <= 64 && /\p{L}/u.test(value) && !/[\r\n]/.test(value);
}

function measureLogicalTableColumns(rows: TableCell[][]): number {
  return positionTableRows(rows).logicalColumns;
}

/**
 * Gives every cell its column, with spans taken into account. Stops at a table
 * wider than MAX_TABLE_COLUMNS: its `rows` are then incomplete.
 */
function positionTableRows(rows: TableCell[][]): {
  rows: PositionedTableCell[][];
  logicalColumns: number;
} {
  const occupiedUntilRow: number[] = [];
  const positionedRows: PositionedTableCell[][] = [];
  let maxColumns = 0;
  for (const [rowIndex, row] of rows.entries()) {
    const positioned: PositionedTableCell[] = [];
    let column = 0;
    for (const cell of row) {
      // The first gap as wide as the cell: an occupied column moves the start past it.
      for (let index = column; index < column + cell.colspan; index++) {
        if ((occupiedUntilRow[index] ?? 0) > rowIndex) column = index + 1;
      }
      const end = column + cell.colspan;
      maxColumns = Math.max(maxColumns, end);
      if (end > MAX_TABLE_COLUMNS) return { rows: positionedRows, logicalColumns: maxColumns };
      occupiedUntilRow.push(...Array<number>(Math.max(0, end - occupiedUntilRow.length)).fill(0));
      occupiedUntilRow.fill(rowIndex + cell.rowspan, column, end);
      positioned.push({ cell, column });
      column = end;
    }
    positionedRows.push(positioned);
  }
  return { rows: positionedRows, logicalColumns: maxColumns };
}

function expandHeaderCells(row: PositionedTableCell[]): Map<number, TableCell> {
  const headers = new Map<number, TableCell>();
  for (const { cell, column } of row) {
    for (let offset = 0; offset < cell.colspan; offset++) {
      headers.set(column + offset, cell);
    }
  }
  return headers;
}

function listItemPrefix(item: Element): string {
  const parent = item.parent;
  if (!parent || !isTag(parent) || parent.name.toLowerCase() !== "ol") return "• ";
  const explicitValue = safeListNumber(item.attribs["value"]);
  if (explicitValue !== null) return `${explicitValue}. `;
  return `${listItemNumber(parent, item)}. `;
}

const listItemNumbers = new WeakMap<Element, number>();

/** Numbers all items of the list when the first one asks, not each one anew. */
function listItemNumber(list: Element, item: Element): number {
  if (!listItemNumbers.has(item)) {
    const start = boundedListStart(list.attribs["start"]);
    directChildrenNamed(list, "li").forEach((child, index) =>
      listItemNumbers.set(child, start + index),
    );
  }
  return listItemNumbers.get(item) ?? 1;
}

function boundedListStart(raw: string | undefined): number {
  return safeListNumber(raw) ?? 1;
}

function safeListNumber(raw: string | undefined): number | null {
  if (!raw || !/^-?\d+$/.test(raw.trim())) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && Math.abs(value) <= 1_000_000 ? value : null;
}

function boundedSpan(raw: string | undefined): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return 1;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 1 && value <= 500 ? value : 1;
}

function safeAlign(raw: string | undefined): TableCell["align"] {
  const value = raw?.trim().toLowerCase();
  return value === "left" || value === "center" || value === "right" ? value : undefined;
}

function safeVAlign(raw: string | undefined): TableCell["valign"] {
  const value = raw?.trim().toLowerCase();
  return value === "top" || value === "middle" || value === "bottom" ? value : undefined;
}

function safeHref(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  // eslint-disable-next-line no-control-regex
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "http:" &&
      parsed.protocol !== "https:" &&
      parsed.protocol !== "mailto:"
    ) {
      return null;
    }
    if ((parsed.protocol === "http:" || parsed.protocol === "https:") && !parsed.hostname)
      return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Collapses whitespace in time linear in the input. Runs shrink to one space
 * first, so the newline pattern never has a long run to rescan.
 */
function normalizeInlineWhitespace(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeInlineRichHtml(value: string): string {
  return collapseBreakRuns(value).replace(/ {2,}/g, " ").trim();
}

const BREAK = "<br>";

/**
 * Three or more `<br>` with only whitespace between them become two, together
 * with the whitespace around them; shorter runs stay as they are. Splits on
 * the tag instead of matching `\s*<br>\s*` repeatedly, which rescans long
 * whitespace runs.
 */
function collapseBreakRuns(value: string): string {
  const parts = value.split(BREAK);
  if (parts.length <= 3) return value;

  const output: string[] = [];
  let pending = parts[0] ?? "";
  // parts[i] and parts[i + 1] have one break between them. A run of breaks
  // starts after `pending` and goes on while the text after it is blank.
  let i = 1;
  while (i < parts.length) {
    const first = i;
    while (i < parts.length - 1 && (parts[i] ?? "").trim() === "") i++;
    const breaks = i - first + 1;
    const next = parts[i] ?? "";
    if (breaks >= 3) {
      output.push(pending.trimEnd(), BREAK, BREAK);
      pending = next.trimStart();
    } else {
      output.push(pending, BREAK, ...parts.slice(first, i).flatMap((gap) => [gap, BREAK]));
      pending = next;
    }
    i++;
  }
  output.push(pending);
  return output.join("");
}

function enterNode(context: ParseContext): boolean {
  if (context.nodeLimitExceeded) return false;
  context.visitedNodes++;
  if (context.visitedNodes > MAX_VISITED_NODES) {
    context.nodeLimitExceeded = true;
    return false;
  }
  return true;
}

function codePointLength(value: string): number {
  let length = value.length;
  for (let index = 1; index < value.length; index++) {
    if (isSurrogatePair(value.charCodeAt(index - 1), value.charCodeAt(index))) length--;
  }
  return length;
}

function isSurrogatePair(first: number, second: number): boolean {
  return first >= 0xd800 && first <= 0xdbff && second >= 0xdc00 && second <= 0xdfff;
}

/**
 * Bare `http(s)://` and `mailto:` text becomes a link in rich output only.
 * Classic output keeps the escaped text: Telegram detects URLs there itself
 * and the sender disables previews. Rich payloads are sent with entity
 * detection off, so without this a bare URL would not be clickable.
 */
function inlineText(
  text: string,
  context: ParseContext,
  bareUrls: ParseScope["bareUrls"] = "none",
): InlineContent {
  const { withHtml } = context;
  const escaped = withHtml ? escapeHtml(text) : "";
  const plain: InlineContent = {
    text,
    layout: readLayout(text),
    plainText: text,
    classicHtml: escaped,
    richHtml: escaped.replace(/\n/g, BREAK),
    hasLinks: false,
    maxDepth: 0,
    containsCode: false,
    containsAnchor: false,
    plain: true,
  };
  if (bareUrls === "none") return plain;

  let richHtml = "";
  let plainText = "";
  let cursor = 0;
  let linked = 0;
  for (const match of text.matchAll(BARE_LINK_PATTERN)) {
    const start = match.index;
    const candidate = trimLinkCandidate(match[0]);
    if (candidate === null) continue;
    const href = synthesizedHref(candidate);
    if (!href) continue;
    if (withHtml && bareUrls === "all") {
      richHtml +=
        escapeHtml(text.slice(cursor, start)) +
        `<a href="${escapeHtmlAttribute(href)}">${escapeHtml(candidate)}</a>`;
    }
    // Marked only when the text alone gives the same destination.
    plainText +=
      text.slice(cursor, start) +
      (safeHref(candidate) === href ? markDestination(candidate) : candidate);
    cursor = start + candidate.length;
    linked += 1;
  }
  if (linked === 0) return plain;
  plainText += text.slice(cursor);
  if (bareUrls === "plain") return { ...plain, plainText, plain: false };
  if (withHtml) richHtml += escapeHtml(text.slice(cursor));
  return {
    ...plain,
    plainText,
    richHtml: richHtml.replace(/\n/g, BREAK),
    hasLinks: true,
    maxDepth: 1,
    containsAnchor: true,
    plain: false,
  };
}

const BARE_LINK_PATTERN =
  /(?:https?:\/\/|mailto:)[^\s<>"'`\u00ab\u00bb\u2018\u2019\u201c\u201d]+/giu;
const MAX_SYNTHESIZED_LINK_LENGTH = 2048;
const CLOSER_TO_OPENER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u;

/**
 * Trailing sentence punctuation and unbalanced closers belong to the prose.
 * Linear: bracket counts are taken once and adjusted while trimming, and an
 * over-long candidate is rejected before any work.
 */
function trimLinkCandidate(raw: string): string | null {
  if (raw.length > MAX_SYNTHESIZED_LINK_LENGTH) return null;
  const opens: Record<string, number> = { "(": 0, "[": 0, "{": 0 };
  const closes: Record<string, number> = { ")": 0, "]": 0, "}": 0 };
  for (const ch of raw) {
    if (ch in opens) opens[ch] += 1;
    else if (ch in closes) closes[ch] += 1;
  }
  let end = raw.length;
  while (end > 0) {
    const last = raw[end - 1] ?? "";
    if (".,;:!?\u3002\u3001\uff0c\uff01\uff1f".includes(last)) {
      end -= 1;
      continue;
    }
    const opener = CLOSER_TO_OPENER[last];
    if (opener && (closes[last] ?? 0) > (opens[opener] ?? 0)) {
      closes[last] -= 1;
      end -= 1;
      continue;
    }
    break;
  }
  return end > 0 ? raw.slice(0, end) : null;
}

function synthesizedHref(candidate: string): string | null {
  if (BIDI_CONTROLS.test(candidate)) return null;
  const href = safeHref(candidate);
  if (!href) return null;
  const parsed = new URL(href);
  if (parsed.username || parsed.password) return null;
  if (parsed.protocol === "mailto:") {
    // Address only: a query (?cc=, ?body=) in prose is not something we
    // should turn into a prefilled draft.
    return /^[^\s@/?]+@[^\s@/?]+\.[^\s@/?]+$/u.test(parsed.pathname)
      ? `mailto:${parsed.pathname}`
      : null;
  }
  return href;
}
