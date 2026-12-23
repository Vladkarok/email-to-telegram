/**
 * The one entry point to mailparser. A MIME message is untrusted input whose
 * parsing cost depends on its shape, not only on its size, so every caller in
 * src/ parses through here and gets the same bounds.
 */
import type { Transform } from "node:stream";
import { domainToASCII, domainToUnicode } from "node:url";
import {
  MailParser,
  simpleParser,
  type EmailAddress,
  type ParsedMail,
  type SimpleParserOptions,
} from "mailparser";
import { sliceWholeCharacters } from "../utils/html.js";
import {
  createRenderAllowance,
  renderMarkedPlainText,
  withoutLinkMarks,
} from "../utils/structuredEmailHtml.js";

/**
 * Most lines the text and HTML parts of a message may have together, as sent
 * and again after decoding. Attachments are not counted, they stay plain bytes.
 */
export const MAX_TEXT_LINES = 500_000;

/** Most bytes of the text and HTML parts together, as sent and again as UTF-8. */
export const MAX_TEXT_BYTES = 6 * 1024 * 1024;

/**
 * How many bytes as sent stand for one byte of text at most, so that encoding a
 * text within the limit never puts it over. Line ends come on top.
 */
const SENT_BYTES_PER_TEXT_BYTE: Record<string, number> = { base64: 4 / 3, "quoted-printable": 3 };

/** What an encoder adds to a line: a soft line break, or the padding of the last one. */
const ENCODED_LINE_END_BYTES = 3;

/** The same for charsets that can only be decoded in one piece, such as ISO-2022-JP. */
export const MAX_UNSTREAMED_TEXT_BYTES = 1024 * 1024;

/** How deep parts may be nested; forwarded mail adds one or two levels each time. */
export const MAX_PART_DEPTH = 50;

/** Longest header block of the message or of any part in it. Real mail stays far below. */
export const MAX_HEADER_BLOCK_BYTES = 128 * 1024;

/** All header blocks of one message together; a part has a few hundred bytes. */
export const MAX_TOTAL_HEADER_BYTES = 256 * 1024;

/**
 * Parsing an in-memory buffer takes a second or two at most. Parses run one at
 * a time, so one that never settled would otherwise hold up all inbound mail.
 */
export const MAIL_PARSE_TIMEOUT_MS = 60_000;

/** How much of the plain text parts is converted to HTML; the renderer reads no more. */
export const MAX_TEXT_LENGTH_TO_CONVERT = 1_000_000;

/**
 * Converts the plain text parts of one mail as they join its HTML body: `<p>`
 * between blank lines, `<br/>` within them, trailing spaces dropped. Quotes and
 * non-ASCII text stay as they are. The parts share one length limit; the first
 * one over it is cut with a notice, and the ones after that give null.
 */
function createTextConverter(): (text: string) => string | null {
  let remaining = MAX_TEXT_LENGTH_TO_CONVERT;
  let isCut = false;
  return (text) => {
    if (isCut) return null;
    const input = sliceWholeCharacters(text, remaining);
    remaining -= input.length;
    isCut = input.length < text.length;
    const paragraphs = escapeMarkup(input)
      .replace(/\r?\n/g, "\n")
      // The group keeps this linear: a match only starts where a run does.
      .replace(/(^|[^ \t])[ \t]+(?=\n|$)/g, "$1")
      .trim()
      .replace(/\n\n+/g, "</p><p>")
      .replace(/\n/g, "<br/>");
    return `<p>${paragraphs}</p>${isCut ? "<p>[... truncated]</p>" : ""}`;
  };
}

function escapeMarkup(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

interface HeaderLine {
  key: string;
  line: string;
}

interface MimePart {
  parentNode?: MimePart | false | null;
}

interface ParsedNode {
  isAttachment?: boolean;
  /** Missing for a multipart node. */
  decoder?: Transform;
  contentType?: string | false;
  encoding?: string;
  textContent?: string;
  children?: ParsedNode[];
  /** Set for a message in the message, which shows a few of its headers. */
  showMeta?: boolean;
}

/** libmime's decoder stream. It has no `decoder` for charsets it collects first. */
type CharsetStream = Transform & { decoder?: object | null };

interface CharsetDecoder {
  decodeStream: (charset: string) => CharsetStream;
}

interface TextContent {
  type: "text";
  text?: string;
  html?: string;
  textConversionError?: Error;
}

/** The MailParser internals used below, which its types leave out. */
interface ParserInternals extends MailParser {
  hasFailed: boolean;
  hasText: boolean;
  hasHtml: boolean;
  html: string | false;
  tree: ParsedNode | false;
  processHeaders: (this: ParserInternals, lines: HeaderLine[]) => Map<string, unknown>;
  createNode: (this: ParserInternals, part: MimePart) => ParsedNode;
  getDecoder: (this: ParserInternals) => CharsetDecoder;
  getTextContent: (this: ParserInternals) => TextContent;
}

const prototype = MailParser.prototype as ParserInternals;
/** mailparser's own versions of what is overridden below. */
const original = {
  processHeaders: prototype.processHeaders,
  createNode: prototype.createNode,
  getDecoder: prototype.getDecoder,
  getTextContent: prototype.getTextContent,
};

/** What one parser has read so far. */
interface ParserUsage {
  headerBytes: number;
  sentLines: number;
  /** The least text that the bytes sent can stand for. */
  sentTextBytes: number;
  textLines: number;
  textBytes: number;
  convertedBytes: number;
  unstreamedBytes: number;
}

const usageByParser = new WeakMap<ParserInternals, ParserUsage>();

function usageOf(parser: ParserInternals): ParserUsage {
  let usage = usageByParser.get(parser);
  if (!usage) {
    usage = {
      headerBytes: 0,
      sentLines: 0,
      sentTextBytes: 0,
      textLines: 0,
      textBytes: 0,
      convertedBytes: 0,
      unstreamedBytes: 0,
    };
    usageByParser.set(parser, usage);
  }
  return usage;
}

/** Ends a parse the way mailsplit does for a message over one of its limits. */
function failOverLimit(parser: ParserInternals, message: string): void {
  if (parser.hasFailed) return;
  parser.hasFailed = true;
  parser.emit("error", limitError(message));
}

function limitError(message: string): Error {
  return Object.assign(new Error(message), { code: LIMIT_ERROR_CODE });
}

/**
 * Passes a stream's output through `count`, which may end the parse. What
 * comes out after that is dropped.
 */
function watchOutput(
  parser: ParserInternals,
  stream: Transform,
  count: (chunk: Buffer) => void,
): void {
  const push = stream.push.bind(stream);
  stream.push = (chunk: Buffer | null) => {
    if (chunk !== null && !parser.hasFailed) count(chunk);
    return parser.hasFailed && chunk !== null ? true : push(chunk);
  };
}

/** Passes a stream's input through `count`, which may end the parse. What comes after that is dropped. */
function watchInput(
  parser: ParserInternals,
  stream: Transform,
  count: (chunk: Buffer) => void,
): void {
  const transform = stream._transform.bind(stream);
  stream._transform = (chunk: Buffer, encoding, done) => {
    if (!parser.hasFailed) count(chunk);
    if (parser.hasFailed) done();
    else transform(chunk, encoding, done);
  };
}

/**
 * Called with the header lines of the message and then of each part. mailsplit
 * bounds one block; this bounds their sum.
 */
function processHeaders(this: ParserInternals, lines: HeaderLine[]): Map<string, unknown> {
  const usage = usageOf(this);
  for (const { line } of lines) usage.headerBytes += line.length;
  if (usage.headerBytes <= MAX_TOTAL_HEADER_BYTES) return original.processHeaders.call(this, lines);
  failOverLimit(this, `more than ${MAX_TOTAL_HEADER_BYTES} bytes of headers`);
  return new Map();
}

/** Called for the message and for each part, before its body is decoded. */
function createNode(this: ParserInternals, part: MimePart): ParsedNode {
  const node = original.createNode.call(this, part);
  if (isDeeperThan(part, MAX_PART_DEPTH)) {
    failOverLimit(this, `parts nested more than ${MAX_PART_DEPTH} levels deep`);
  }
  if (!node.decoder || node.isAttachment) return node;

  const usage = usageOf(this);
  const expansion = SENT_BYTES_PER_TEXT_BYTE[node.encoding ?? ""] ?? 1;
  usage.sentTextBytes -= ENCODED_LINE_END_BYTES / expansion;
  watchInput(this, node.decoder, (chunk) => {
    const lines = countLines(chunk);
    usage.sentLines += lines;
    usage.sentTextBytes += Math.max(0, chunk.length - lines * ENCODED_LINE_END_BYTES) / expansion;
    if (usage.sentLines > MAX_TEXT_LINES) {
      failOverLimit(this, `more than ${MAX_TEXT_LINES} lines of encoded text`);
    } else if (usage.sentTextBytes > MAX_TEXT_BYTES) {
      failOverLimit(this, `more than ${MAX_TEXT_BYTES} bytes of encoded text`);
    }
  });
  watchOutput(this, node.decoder, (chunk) => {
    usage.textLines += countLines(chunk);
    usage.textBytes += chunk.length;
    if (usage.textLines > MAX_TEXT_LINES) {
      failOverLimit(this, `more than ${MAX_TEXT_LINES} lines of text`);
    } else if (usage.textBytes > MAX_TEXT_BYTES) {
      failOverLimit(this, `more than ${MAX_TEXT_BYTES} bytes of text`);
    }
  });
  return node;
}

function isDeeperThan(part: MimePart, limit: number): boolean {
  let depth = 0;
  for (let at = part.parentNode; at; at = at.parentNode) {
    if (++depth > limit) return true;
  }
  return false;
}

/** Called once per parser; its streams turn text in other charsets into UTF-8. */
function getDecoder(this: ParserInternals): CharsetDecoder {
  const decoder = original.getDecoder.call(this);
  return {
    decodeStream: (charset) => {
      const stream = decoder.decodeStream(charset);
      const usage = usageOf(this);
      if (!stream.decoder) boundUnstreamedInput(this, stream, usage);
      watchOutput(this, stream, (chunk) => {
        usage.convertedBytes += chunk.length;
        if (usage.convertedBytes > MAX_TEXT_BYTES) {
          failOverLimit(this, `more than ${MAX_TEXT_BYTES} bytes of text in UTF-8`);
        }
      });
      return stream;
    },
  };
}

/** Such a stream decodes everything when its input ends, so the input is what has to be bounded. */
function boundUnstreamedInput(
  parser: ParserInternals,
  stream: Transform,
  usage: ParserUsage,
): void {
  watchInput(parser, stream, (chunk) => {
    usage.unstreamedBytes += chunk.length;
    if (usage.unstreamedBytes > MAX_UNSTREAMED_TEXT_BYTES) {
      failOverLimit(
        parser,
        `more than ${MAX_UNSTREAMED_TEXT_BYTES} bytes of text to convert at once`,
      );
    }
  });
  const flush = stream._flush.bind(stream);
  stream._flush = (done) => {
    if (parser.hasFailed) done();
    else flush(done);
  };
}

/** One part of the body. The headers of an embedded message have both forms. */
interface BodyPart {
  text?: string;
  html?: string;
}

/** The parts that make up the body as text and as HTML. */
interface Body {
  text: BodyPart[];
  html: BodyPart[];
}

/**
 * Called when all parts are read. Both bodies get every part: a text part in
 * an HTML body is converted, and the other way around. Only the parts of a
 * multipart/alternative stand for each other.
 *
 * Text that is all from text parts comes without `textConversionError`. With
 * it, `text` either has converted parts or is empty, for HTML-only mail.
 */
function getTextContent(this: ParserInternals): TextContent {
  // Bytes that are not valid in their charset only grow when they become a string.
  if (this.tree && measureText(this.tree) > MAX_TEXT_BYTES) {
    throw limitError(`more than ${MAX_TEXT_BYTES} bytes of text as shown`);
  }
  const body = this.tree ? collectBody(this, this.tree) : { text: [], html: [] };
  const content: TextContent = { type: "text" };
  if (body.html.some(isHtmlOnly)) {
    const textToHtml = createTextConverter();
    content.html = body.html
      .map(({ text, html }) => html ?? textToHtml(text ?? ""))
      .filter((html) => html !== null)
      .join("<br/>\n");
    // Read by mailparser after this.
    this.html = content.html;
  }
  if (body.text.some(isHtmlOnly)) {
    content.textConversionError = new Error("part of the message has no text version");
    const htmlToText = createHtmlConverter();
    content.text = body.text.some(isWrittenText)
      ? body.text
          .map(({ text, html }) => text ?? htmlToText(html ?? ""))
          .filter((text) => text !== null)
          .join("\n")
      : "";
  } else if (body.text.length > 0) {
    content.text = body.text.map(({ text }) => text ?? "").join("\n");
  }
  return content;
}

function isHtmlOnly({ text, html }: BodyPart): boolean {
  return text === undefined && html !== undefined;
}

/** A text part with something in it, not the headers of an embedded message. */
function isWrittenText({ text, html }: BodyPart): boolean {
  return html === undefined && text !== undefined && text.trim() !== "";
}

/** The same for HTML parts in a text body, with the limits of a single HTML body. */
function createHtmlConverter(): (html: string) => string | null {
  const allowance = createRenderAllowance();
  let isCut = false;
  return (html) => {
    if (isCut) return null;
    isCut = html.length > allowance.inputCharacters;
    return withoutLinkMarks(renderMarkedPlainText(html, allowance));
  };
}

/** UTF-8 bytes of all text parts, whether or not they end up in the body. */
function measureText(node: ParsedNode): number {
  const own = Buffer.byteLength(node.textContent ?? "");
  return (node.children ?? []).reduce((sum, child) => sum + measureText(child), own);
}

function collectBody(parser: ParserInternals, node: ParsedNode): Body {
  const own: BodyPart[] = [];
  if (node.showMeta) own.push(embeddedHeaders(parser, node));
  if (node.textContent) {
    own.push(
      node.contentType === "text/html" ? { html: node.textContent } : { text: node.textContent },
    );
  }
  const children = (node.children ?? []).map((child) => collectBody(parser, child));
  const inner =
    node.contentType === "multipart/alternative" ? chooseAlternatives(children) : join(children);
  return join([{ text: own, html: own }, inner]);
}

function join(bodies: Body[]): Body {
  return {
    text: bodies.flatMap(({ text }) => text),
    html: bodies.flatMap(({ html }) => html),
  };
}

function chooseAlternatives(alternatives: Body[]): Body {
  const withHtml = alternatives.filter(({ html }) => html.some(isHtmlOnly));
  if (withHtml.length === 0) return join(alternatives);
  // The text version has to be an alternative of its own. Text next to the
  // HTML in the same one, such as a list footer, does not stand for it.
  const hasTextVersion = alternatives.some(
    ({ text }) => text.some(isWrittenText) && !text.some(isHtmlOnly),
  );
  return {
    text: hasTextVersion
      ? join(alternatives).text.filter((part) => !isHtmlOnly(part))
      : join(withHtml).text,
    html: join(withHtml).html,
  };
}

/** The headers mailparser shows above an embedded message, in both forms. */
function embeddedHeaders(parser: ParserInternals, node: ParsedNode): BodyPart {
  const view = Object.create(parser, {
    tree: { value: { ...node, textContent: "", children: [] } },
    hasText: { value: true },
    hasHtml: { value: true },
    text: { value: "", writable: true },
    html: { value: "", writable: true },
    textAsHtml: { value: "", writable: true },
  }) as ParserInternals;
  const { text = "", html = "" } = original.getTextContent.call(view);
  return { text, html };
}

// simpleParser creates its parser itself, so the prototype is the only place to
// override a method. mailParsing.test.ts fails if mailparser stops calling one.
for (const [name, value] of Object.entries({
  processHeaders,
  createNode,
  getDecoder,
  getTextContent,
})) {
  Object.defineProperty(MailParser.prototype, name, { value, configurable: true, writable: true });
}

const LINE_FEED = 0x0a;

/** The code of mailsplit's errors for a message over one of its size limits. */
const LIMIT_ERROR_CODE = "EMAXLEN";

/** The message itself cannot be parsed within bounds; a retry gives the same answer. */
export class UnparseableEmailError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "UnparseableEmailError";
  }
}

/** Parsing took too long. Says nothing about the message, so it can be tried again. */
export class MailParseTimeoutError extends Error {
  constructor() {
    super(`mail parsing did not finish in ${MAIL_PARSE_TIMEOUT_MS} ms`);
    this.name = "MailParseTimeoutError";
  }
}

let lastParse: Promise<void> = Promise.resolve();

/**
 * Parses a raw message. At most one parse runs at a time in this process; the
 * others wait in call order. Throws UnparseableEmailError for a message over a
 * limit, MailParseTimeoutError, and anything unexpected as it is.
 *
 * `html` has every part of the body. So does `text`, except for HTML-only mail,
 * where it is empty. `textConversionError` is set unless `text` is all from
 * text parts.
 */
export async function parseMail(raw: Buffer): Promise<ParsedMail> {
  const parse = lastParse.then(() => runParser(raw));
  // The next parse starts whether this one resolved or threw.
  lastParse = parse.then(
    () => undefined,
    () => undefined,
  );
  return parse;
}

function isLimitError(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === LIMIT_ERROR_CODE;
}

/** maxHeadSize is an option of mailsplit, which gets the same object. */
const PARSER_OPTIONS: SimpleParserOptions & { maxHeadSize: number } = {
  maxHeadSize: MAX_HEADER_BLOCK_BYTES,
  // Leaves `cid:` links alone. Otherwise every reference to an inline image is
  // replaced by the whole image.
  skipImageLinks: true,
  // Only the headers of an embedded message still go through that conversion.
  skipTextLinks: true,
};

async function runParser(raw: Buffer): Promise<ParsedMail> {
  let timer: NodeJS.Timeout | undefined;
  const timedOut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MailParseTimeoutError()), MAIL_PARSE_TIMEOUT_MS);
  });
  try {
    return await Promise.race([simpleParser(raw, PARSER_OPTIONS), timedOut]);
  } catch (err: unknown) {
    if (!isLimitError(err)) throw err;
    throw new UnparseableEmailError("message is over a parser limit", { cause: err });
  } finally {
    clearTimeout(timer);
  }
}

function countLines(chunk: Buffer): number {
  let lines = 0;
  for (let at = chunk.indexOf(LINE_FEED); at !== -1; at = chunk.indexOf(LINE_FEED, at + 1)) lines++;
  return lines;
}

/** The parsed From addresses. Null for a message without a single author. */
export function fromMailboxes(parsed: ParsedMail): EmailAddress[] | null {
  // Missing for an empty message, whatever the types say.
  // Messages with more than one From field have no single author.
  const headerLines = (parsed.headerLines as ParsedMail["headerLines"] | undefined) ?? [];
  const fields = headerLines.filter(({ line }) => {
    const name = line.slice(0, Math.max(line.indexOf(":"), 0));
    return name.replace(/[^\x21-\x7e]/g, "").toLowerCase() === "from";
  });
  return fields.length > 1 ? null : (parsed.from?.value ?? []);
}

/** A local part that is one complete quoted string, which may contain `@`. */
const QUOTED_LOCAL_PART = /^"(?:[^"\\]|\\.)*"$/s;

/**
 * The domain of a parsed mailbox: what follows its last `@`. Null when the
 * address has no local part or domain, or has another `@` outside a quoted
 * local part.
 */
export function mailboxDomain(address: string | null | undefined): string | null {
  if (!address) return null;
  const at = address.lastIndexOf("@");
  const localPart = address.slice(0, Math.max(at, 0));
  const domain = address.slice(at + 1);
  if (!localPart || !domain) return null;
  if (localPart.includes("@") && !QUOTED_LOCAL_PART.test(localPart)) return null;
  return domain;
}

/**
 * A domain in the one form domains are compared in: lowercase A-labels without
 * the root dot. Null when it is not a host name, or not written as one: only
 * case and Unicode composition may differ, as for the sender check.
 */
export function comparableDomain(value: string | null | undefined): string | null {
  // domainToASCII reads its input as a URL host and drops anything from these on.
  if (!value || /[/?#\\]/.test(value)) return null;
  const name = value.normalize("NFC").toLowerCase().replace(/\.$/, "");
  const labels = name.split(".");
  const asciiLabels = domainToASCII(name).split(".");
  const isAsWritten =
    labels.length === asciiLabels.length &&
    asciiLabels.every((ascii, i) => labels[i] === ascii || labels[i] === domainToUnicode(ascii));
  return isAsWritten ? asciiLabels.join(".") || null : null;
}

/** Whether two parsed addresses name the same mailbox, ignoring case and needless quotes. */
export function isSameMailbox(a: string, b: string): boolean {
  const [mailboxA, mailboxB] = [comparableMailbox(a), comparableMailbox(b)];
  return mailboxA !== null && mailboxA === mailboxB;
}

function comparableMailbox(address: string): string | null {
  const domain = comparableDomain(mailboxDomain(address));
  if (!domain) return null;
  const localPart = address.slice(0, address.lastIndexOf("@"));
  const unquoted = QUOTED_LOCAL_PART.test(localPart)
    ? localPart.slice(1, -1).replace(/\\(.)/gs, "$1")
    : localPart;
  return `${unquoted.toLowerCase()}@${domain}`;
}
