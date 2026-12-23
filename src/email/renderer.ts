import type { ParsedEmail } from "./types.js";
import {
  markedLinksToHtml,
  renderStructuredEmailHtml,
  sanitizeTelegramHtml,
  withoutLinkMarks,
  type StructuredHtmlResult,
} from "../utils/telegramHtml.js";
import {
  escapeHtml,
  escapeHtmlAttribute,
  hasVisibleText,
  sliceWholeCharacters,
} from "../utils/html.js";
import { renderMarkedPlainText } from "../utils/structuredEmailHtml.js";
import { mailboxDomainForDisplay } from "./addressDisplay.js";
import { cleanEmailBody } from "./cleaner.js";
import type { RichIneligibleReason } from "../observability/metrics.js";

const MAX_LEN = 4096;
const TRUNCATION_NOTICE = "\n[... truncated]";
const SEPARATOR = "\n\n";
const MAX_RICH_TEXT_CHARACTERS = 32_768;
const MAX_RICH_BLOCKS = 500;
/**
 * How much of a text body is rendered at all, far more than either transport
 * can carry. HTML bodies have the same cap inside renderStructuredEmailHtml,
 * which also says in its output that content was omitted.
 */
const MAX_TEXT_INPUT_CHARACTERS = 1_000_000;
/** Blocks the rich header costs against MAX_RICH_BLOCKS: blockquote + hr. */
const RICH_HEADER_BLOCKS = 2;
/** The privacy alert's Sender line when the From has no valid domain. */
const UNKNOWN_SENDER = "unknown sender";

export interface AttachmentLink {
  filename: string;
  sizeBytes: number;
  url: string;
}

/** Every render mode an alias can be set to; the one list the bot and settings share. */
export const RENDER_MODES = ["plaintext", "html"] as const;

export type RenderMode = (typeof RENDER_MODES)[number];

export function isRenderMode(value: string): value is RenderMode {
  return (RENDER_MODES as readonly string[]).includes(value);
}

/**
 * Stored render modes are free text in the database. "markdown" existed until
 * v1.9 and never had production users; any such row now renders as html.
 */
export function normalizeRenderMode(value: string | null | undefined): RenderMode {
  return value === "html" || value === "markdown" ? "html" : "plaintext";
}

type HtmlParseMode = "HTML";

type SelectedBody =
  | { kind: "text"; content: string }
  | { kind: "html"; content: string; structured?: StructuredHtmlResult };

export interface RenderedEmailForDelivery {
  text: string;
  parseMode: HtmlParseMode | undefined;
  /** Safe Telegram Rich HTML. Omitted for plaintext mode and over-budget content. */
  richHtml?: string;
  /** Why a non-empty body has no `richHtml`: a limit, not privacy mode or an empty body. */
  richIneligibleReason?: RichIneligibleReason;
}

export function renderEmail(
  email: ParsedEmail,
  mode: RenderMode,
  aliasFullAddress: string,
  attachmentLinks: AttachmentLink[],
): string {
  return renderEmailForDelivery(email, mode, aliasFullAddress, attachmentLinks).text;
}

/**
 * Select one MIME body source, then derive both Telegram transports from it.
 * This keeps the rich primary and classic fallback semantically identical.
 */
export function renderEmailForDelivery(
  email: ParsedEmail,
  mode: RenderMode,
  aliasFullAddress: string,
  attachmentLinks: AttachmentLink[],
): RenderedEmailForDelivery {
  // headerFromDisplay is null only when the From header has no address or
  // name at all, and then headerFrom and envelopeFrom are empty as well.
  const from = email.headerFromDisplay ?? "unknown";
  const subject = email.subject ?? "(no subject)";
  const selectedBody = selectBodySource(email, mode);
  const header = buildHeader(mode, from, aliasFullAddress, subject);

  // Attachments section is built with mode-appropriate escaping so filenames
  // and URLs are safe in rich Telegram parse modes.
  const attachmentsSection = buildAttachmentsSection(attachmentLinks, mode);

  const fixedCost =
    header.length +
    SEPARATOR.length +
    (attachmentsSection ? SEPARATOR.length + attachmentsSection.length : 0);

  const bodyBudget = MAX_LEN - fixedCost;

  const renderedBody = renderSelectedBody(selectedBody, mode);
  const rawBody = renderedBody.classic;
  const body = truncateToBudget(rawBody, bodyBudget, mode);

  const parts = [header, body];
  if (attachmentsSection) parts.push(attachmentsSection);

  // Safety clamp: if header + attachments alone exceed MAX_LEN (many attachments),
  // drop trailing attachment entries until the message fits.
  const text = clampToMaxLen(parts, mode);
  const richHtml = buildRichDeliveryHtml({
    mode,
    from,
    to: aliasFullAddress,
    subject,
    renderedBody,
    attachmentLinks,
  });

  const structured = renderedBody.structured;
  // The structured render's own reason (first limit hit), or the delivery
  // header or attachments tipping an eligible body over a budget.
  const richIneligibleReason = richHtml
    ? undefined
    : (structured?.richIneligibleReason ?? (structured?.richHtml ? "delivery_budget" : undefined));

  return {
    text,
    parseMode: parseModeForRenderMode(mode),
    ...(richHtml ? { richHtml } : {}),
    ...(richIneligibleReason ? { richIneligibleReason } : {}),
  };
}

export function parseModeForRenderMode(mode: RenderMode): HtmlParseMode | undefined {
  return mode === "plaintext" ? undefined : "HTML";
}

const ATTACHMENT_FALLBACK_HEAD =
  "Some image attachments could not be uploaded to Telegram. Download them here:\n\nAttachments:";

/**
 * The download links for photos Telegram did not take, in as many plain-text
 * messages as the length limit asks for. Never splits an entry.
 */
export function splitAttachmentFallback(
  links: readonly AttachmentLink[],
): { text: string; links: AttachmentLink[] }[] {
  const parts: { text: string; links: AttachmentLink[] }[] = [];
  for (const link of links) {
    const entry = `\n${sanitizeHeaderField(link.filename)}: ${link.url}`;
    const last = parts.at(-1);
    if (last && last.text.length + entry.length <= MAX_LEN) {
      last.text += entry;
      last.links.push(link);
    } else {
      parts.push({ text: ATTACHMENT_FALLBACK_HEAD + entry, links: [link] });
    }
  }
  return parts;
}

export function renderPrivacyAlert(
  email: ParsedEmail,
  aliasFullAddress: string,
  viewUrl: string,
  hasAttachments: boolean,
): string {
  const sender = escapeHtml(sanitizeHeaderField(extractSenderHint(email)) || UNKNOWN_SENDER);
  const alias = escapeHtml(aliasFullAddress);
  const attachmentLine = hasAttachments ? "\nAttachments: hidden by privacy mode" : "";

  return [
    "<b>Private email alert</b>",
    `Alias: <code>${alias}</code>`,
    `Sender: ${sender}`,
    "Subject: hidden by privacy mode",
    attachmentLine ? attachmentLine.trimStart() : "",
    `Open: <a href="${escapeHtmlAttribute(viewUrl)}">view email</a>`,
  ]
    .filter(Boolean)
    .join("\n");
}

function buildAttachmentsSection(links: AttachmentLink[], mode: RenderMode): string {
  if (links.length === 0) return "";
  const items = links.map((a) => {
    if (mode === "html") {
      // Use anchor tags so filenames are HTML-safe and URLs are clickable.
      return `<a href="${escapeHtmlAttribute(a.url)}">${escapeHtml(a.filename)}</a>`;
    }
    return `${a.filename}: ${a.url}`;
  });
  return "Attachments:\n" + items.join("\n");
}

/**
 * The privacy alert names only the domain of the first parsed From address,
 * the address the From line shows. Nothing else from the From text reaches
 * the Sender line: a display name such as "Support <help@bank.com>", a
 * name-only From such as "bank.com", an address with no `@` such as
 * "Support <bank.com>" or a malformed one such as "a@evil.com@bank.com"
 * would otherwise look like a real sender domain. These show as "unknown
 * sender". The domain is what the header claims, not a verified sender.
 */
function extractSenderHint(email: ParsedEmail): string {
  const address = email.headerFromEmail || email.envelopeFrom || "";
  return mailboxDomainForDisplay(address) ?? UNKNOWN_SENDER;
}

function clampToMaxLen(parts: string[], mode: RenderMode): string {
  const joined = parts.join(SEPARATOR);
  if (joined.length <= MAX_LEN) return joined;

  // Drop trailing attachment entries one by one until the message fits.
  // parts = [header, body, attachmentsSection?]
  if (parts.length < 3)
    return finalizeTruncatedRichText(sliceWholeCharacters(joined, MAX_LEN), mode);

  const attLines = parts[2].split("\n"); // "Attachments:\nline1\nline2..."
  while (attLines.length > 1 && parts.join(SEPARATOR).length > MAX_LEN) {
    attLines.pop();
    parts[2] = attLines.join("\n");
  }

  const result = parts.join(SEPARATOR);
  // Last resort: if even the label line alone overflows, hard-slice.
  if (result.length <= MAX_LEN) return result;
  return finalizeTruncatedRichText(sliceWholeCharacters(result, MAX_LEN), mode);
}

/**
 * Longest header field (code points) rendered into a message. Caps a
 * sender-controlled Subject/From so the header alone can never overflow the
 * 4096 limit and force the last-resort slice, which would cut into header
 * markup.
 */
const MAX_HEADER_FIELD_LENGTH = 512;

// Strip newlines/CR, ASCII control characters, and Unicode BiDi overrides so
// a crafted Subject/From cannot inject a forged second header block or flip
// the apparent direction of the rendered header.
function sanitizeHeaderField(value: string): string {
  const cleaned = value
    .replace(/[\r\n]+/g, " ")
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, "")
    .replace(/[‪-‮⁦-⁩]/g, "");
  const points = Array.from(cleaned);
  if (points.length <= MAX_HEADER_FIELD_LENGTH) return cleaned;
  return `${points.slice(0, MAX_HEADER_FIELD_LENGTH - 1).join("")}…`;
}

function buildHeader(mode: RenderMode, from: string, to: string, subject: string): string {
  const f = sanitizeHeaderField(from);
  const t = sanitizeHeaderField(to);
  const s = sanitizeHeaderField(subject);
  if (mode === "html") {
    const e = escapeHtml;
    // Quote block + bold labels: the header reads as a distinct block from
    // the body in the classic HTML transport (no <hr> there).
    return `<blockquote><b>From:</b> ${e(f)}\n<b>To:</b> ${e(t)}\n<b>Subject:</b> ${e(s)}</blockquote>`;
  }
  // plaintext — no parse_mode, no escaping needed
  return `From: ${f}\nTo: ${t}\nSubject: ${s}`;
}

/**
 * The part the mode prefers, unless it shows nothing and the other one does.
 * Without any text, HTML that lost its content to a limit is still rendered:
 * its output says that content was omitted.
 */
function selectBodySource(email: ParsedEmail, mode: RenderMode): SelectedBody {
  const hasText = hasVisibleText(email.textBody ?? "");
  if (mode === "html") {
    if (email.htmlBody) {
      const structured = renderStructuredEmailHtml(email.htmlBody);
      if (structured.hasVisibleContent || !hasText) {
        return { kind: "html", content: email.htmlBody, structured };
      }
    }
    return { kind: "text", content: email.textBody ?? "" };
  }

  if (email.textBody && hasText) return { kind: "text", content: email.textBody };
  if (email.htmlBody) return { kind: "html", content: email.htmlBody };
  return { kind: "text", content: "" };
}

function renderSelectedBody(
  selectedBody: SelectedBody,
  mode: RenderMode,
): { classic: string; structured: StructuredHtmlResult | null } {
  if (mode === "plaintext") {
    // Classic stays literal text (no parse_mode). The rich transport still
    // gets the shared frame (header, divider) with the same text as
    // paragraphs, so every alias looks alike.
    if (selectedBody.kind === "html") {
      const text = plainTextFromHtml(selectedBody.content);
      return { classic: withoutLinkMarks(text), structured: structuredFromMarkedText(text) };
    }
    return {
      classic: sliceWholeCharacters(selectedBody.content, MAX_TEXT_INPUT_CHARACTERS),
      structured: structuredFromText(selectedBody.content),
    };
  }

  if (selectedBody.kind === "text") {
    // Raw text must be escaped before Telegram parses it as HTML.
    return {
      classic: escapeHtml(sliceWholeCharacters(selectedBody.content, MAX_TEXT_INPUT_CHARACTERS)),
      structured: structuredFromText(selectedBody.content),
    };
  }

  const structured = selectedBody.structured ?? renderStructuredEmailHtml(selectedBody.content);
  return { classic: structured.classicHtml, structured };
}

/**
 * HTML-only mail as text with marked link destinations, without the signature
 * and the quoted reply, which the delivery steps remove from a text part. Mail
 * that is nothing but a quote stays whole.
 */
function plainTextFromHtml(html: string): string {
  const markedPlainText = renderMarkedPlainText(html);
  return cleanEmailBody(markedPlainText) || markedPlainText;
}

/**
 * Plain text as structured blocks for the rich transport: blank lines split
 * paragraphs, single newlines become line breaks, everything is escaped
 * before the structured parser sees it (so markup in a text email stays
 * literal) and bare URLs get the same rich-only linkification as HTML mail.
 * Classic output is never derived from this. An over-limit body is returned
 * with its `richIneligibleReason` and no `richHtml`; only an empty one is null.
 */
function structuredFromText(text: string): StructuredHtmlResult | null {
  const trimmed = text.trim();
  const input = sliceWholeCharacters(trimmed, MAX_TEXT_INPUT_CHARACTERS);
  const html = paragraphsToHtml(input, escapeHtml);
  if (!html) return null;
  const structured = renderStructuredEmailHtml(html);
  if (input.length === trimmed.length) return structured;
  // A cut body may collapse to something that would fit; it is still incomplete.
  return { ...structured, richHtml: null, richIneligibleReason: "input_limit" };
}

/** The same for text made from HTML, where the links are already known. */
function structuredFromMarkedText(marked: string): StructuredHtmlResult | null {
  const html = paragraphsToHtml(marked, markedLinksToHtml);
  return html ? renderStructuredEmailHtml(html, { linkBareUrls: false }) : null;
}

function paragraphsToHtml(text: string, toHtml: (paragraph: string) => string): string {
  const normalized = text.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return "";
  // A blank line may carry spaces, tabs or NBSP and still separates paragraphs.
  return normalized
    .split(/\n[ \t\u00a0]*\n(?:[ \t\u00a0]*\n)*/)
    .map((paragraph) => `<p>${toHtml(paragraph).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

function buildRichDeliveryHtml(input: {
  mode: RenderMode;
  from: string;
  to: string;
  subject: string;
  renderedBody: { classic: string; structured: StructuredHtmlResult | null };
  attachmentLinks: AttachmentLink[];
}): string | undefined {
  const structured = input.renderedBody.structured;
  if (!structured?.richHtml) return undefined;

  const from = sanitizeHeaderField(input.from);
  const to = sanitizeHeaderField(input.to);
  const subject = sanitizeHeaderField(input.subject);
  const headerText = `From: ${from}\nTo: ${to}\nSubject: ${subject}`;
  const textBudget =
    MAX_RICH_TEXT_CHARACTERS - structured.stats.textCharacters - Array.from(headerText).length;
  const blocksUsed = structured.stats.blocks + RICH_HEADER_BLOCKS;
  if (textBudget < 0 || blocksUsed > MAX_RICH_BLOCKS) return undefined;

  const attachments = buildRichAttachmentsSection(input.attachmentLinks, textBudget);
  if (attachments === undefined) return undefined;
  if (attachments && blocksUsed + 1 > MAX_RICH_BLOCKS) return undefined;

  // Header is bot-generated and identical for every sender: a quote block
  // with bold labels, then a divider so the body starts on a visible boundary.
  const header =
    `<blockquote><b>From:</b> ${escapeHtml(from)}<br><b>To:</b> ${escapeHtml(to)}` +
    `<br><b>Subject:</b> ${escapeHtml(subject)}</blockquote><hr>`;
  return `${header}${structured.richHtml}${attachments ?? ""}`;
}

const RICH_ATTACHMENTS_LABEL = "Attachments:";

/**
 * One paragraph (one rich block) listing the same TTL-bearing links the
 * classic message carries. Returns null when there are no attachments and
 * undefined when not a single entry fits the remaining text budget, which
 * sends the message classic. Over budget, whole trailing entries are dropped
 * and the omission is stated; links are never cut.
 */
function buildRichAttachmentsSection(
  links: AttachmentLink[],
  textBudget: number,
): string | null | undefined {
  if (links.length === 0) return null;
  const names = links.map((link) => sanitizeFilename(link.filename));
  const cost = (count: number, omitted: number): number =>
    codePoints(RICH_ATTACHMENTS_LABEL) +
    names.slice(0, count).reduce((sum, name) => sum + 1 + codePoints(name), 0) +
    (omitted > 0 ? 1 + codePoints(omissionNotice(omitted)) : 0);

  let keep = links.length;
  while (keep > 0 && cost(keep, links.length - keep) > textBudget) keep -= 1;
  // No download link fitting at all: classic keeps the links and trims the
  // body instead, which serves the reader better than a notice alone.
  if (keep === 0) return undefined;

  const lines = links
    .slice(0, keep)
    .map(
      (link, i) => `<a href="${escapeHtmlAttribute(link.url)}">${escapeHtml(names[i] ?? "")}</a>`,
    );
  if (keep < links.length) lines.push(escapeHtml(omissionNotice(links.length - keep)));
  return `<p><b>${RICH_ATTACHMENTS_LABEL}</b><br>${lines.join("<br>")}</p>`;
}

function omissionNotice(count: number): string {
  return `${count} attachment${count === 1 ? "" : "s"} omitted`;
}

function sanitizeFilename(value: string): string {
  // Control characters break the line structure; directional controls can
  // disguise an extension ("invoice\u202Efdp.exe" reads as "invoiceexe.pdf").
  const cleaned = value
    // eslint-disable-next-line no-control-regex
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "")
    .trim();
  return cleaned || "attachment";
}

function codePoints(value: string): number {
  return Array.from(value).length;
}

function truncateToBudget(text: string, budget: number, mode: RenderMode): string {
  if (budget <= 0) return TRUNCATION_NOTICE;
  if (text.length <= budget) return text;
  const cutLen = budget - TRUNCATION_NOTICE.length;
  if (cutLen <= 0) return TRUNCATION_NOTICE;
  if (mode === "plaintext") return sliceWholeCharacters(text, cutLen) + TRUNCATION_NOTICE;
  return cutTelegramHtml(text, cutLen) + TRUNCATION_NOTICE;
}

/** Closing what was cut open takes room as well, so the cut may have to move up. */
function cutTelegramHtml(html: string, maxLength: number): string {
  let cutLength = maxLength;
  while (cutLength > 0) {
    const cut = sliceWholeCharacters(html, cutLength)
      // A tag or an entity that is not complete.
      .replace(/<[^<>]*$/, "")
      .replace(/&[^&;\s]*$/, "");
    const closed = sanitizeTelegramHtml(cut);
    if (closed.length <= maxLength) return closed;
    cutLength = Math.min(cut.length, cutLength) - (closed.length - maxLength);
  }
  return "";
}

function finalizeTruncatedRichText(text: string, mode: RenderMode): string {
  if (mode === "plaintext") return text;
  return sanitizeTelegramHtml(text);
}
