import { createHash } from "crypto";
import { formatAddressDisplay } from "./addressDisplay.js";
import { fromMailboxes, mailboxDomain, parseMail } from "./mailParsing.js";
import { renderStructuredEmailHtml } from "../utils/structuredEmailHtml.js";
import type { ParsedEmail, ParsedEmailAttachment } from "./types.js";

export async function parseEmail(raw: Buffer, rawSizeBytes: number): Promise<ParsedEmail> {
  const parsed = await parseMail(raw);

  const fromAddr = parsed.from?.value[0];
  const envelopeFrom = sanitizeAddressField(fromAddr?.address ?? null);
  const headerFrom = sanitizeAddressField(parsed.from?.text ?? null);
  const headerFromDisplay = parsed.from
    ? stripNulOrNull(formatAddressDisplay(parsed.from.value))
    : null;
  // Matched against allow rules, so the identity stays exactly as parsed.
  const authors = fromMailboxes(parsed);
  const headerFromEmail =
    authors?.length === 1 ? (authors[0]?.address?.toLowerCase() ?? null) : null;
  const headerFromDomain = mailboxDomain(headerFromEmail);

  const textBody = parsed.text || null;
  const htmlBody = parsed.html || null;
  // Set when the text is not, or not only, what the sender wrote as text.
  const textIsComplete = parsed.textConversionError === undefined;
  const bodySha256 =
    textIsComplete && textBody !== null
      ? sha256(textBody)
      : hashBodies(textBody, htmlBody !== null && isBlankHtml(htmlBody) ? null : htmlBody);

  const attachments: ParsedEmailAttachment[] = (parsed.attachments ?? []).map((att) => ({
    filename: sanitizeAttachmentFilename(
      typeof att.filename === "string" ? att.filename : "attachment",
    ),
    // mailparser gives `false`, not a string, for an empty Content-Type header.
    contentType: sanitizeAttachmentContentType(
      typeof att.contentType === "string" ? att.contentType : "application/octet-stream",
    ),
    sizeBytes: att.size ?? att.content.length,
    content: att.content,
    sha256: sha256(att.content),
  }));

  return {
    messageId: sanitizeMessageId(parsed.messageId),
    subject: stripNulOrNull(parsed.subject ?? null),
    envelopeFrom,
    headerFrom,
    headerFromDisplay,
    headerFromEmail,
    headerFromDomain,
    textBody,
    htmlBody,
    bodySha256,
    attachments,
    rawSizeBytes,
  };
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

/** Mail without a visible body, such as one that is all subject, has no body to compare. */
function isBlankHtml(html: string): boolean {
  if (/<img\b/i.test(html)) return false;
  const { hasVisibleContent, richIneligibleReason } = renderStructuredEmailHtml(html, {
    forPlainText: true,
  });
  return !hasVisibleContent && richIneligibleReason !== "input_limit";
}

/** A body of one kind hashes as itself. NUL keeps two bodies apart. */
function hashBodies(textBody: string | null, htmlBody: string | null): string | null {
  const bodies = [textBody, htmlBody].filter((body) => body !== null);
  return bodies.length > 0 ? sha256(bodies.join("\0")) : null;
}

// attachments.original_filename is varchar(255) and content_type varchar(127).
// Postgres counts characters (code points) and rejects NUL in text, so an
// unbounded value from the sender would fail the insert.
const MAX_ATTACHMENT_FILENAME_CHARS = 255;
const MAX_ATTACHMENT_CONTENT_TYPE_CHARS = 127;
// Longest extension (dot included) worth keeping when a filename is cut.
const MAX_KEPT_EXTENSION_CHARS = 16;

/** delivery_logs.message_id_header is varchar(998). */
const MAX_MESSAGE_ID_BYTES = 998;
/** delivery_logs.envelope_from and header_from are varchar(320). */
const MAX_ADDRESS_FIELD_CHARS = 320;

function stripNul(value: string): string {
  return value.replaceAll("\u0000", "");
}

// Array.from splits by code point, so a surrogate pair is never cut in half.
function truncateCodePoints(value: string, max: number): string {
  if (value.length <= max) return value;
  const codePoints = Array.from(value);
  return codePoints.length <= max ? value : codePoints.slice(0, max).join("");
}

function stripNulOrNull(value: string | null): string | null {
  return value === null ? null : stripNul(value);
}

/**
 * The Message-ID as stored and deduplicated on. An oversized one becomes its
 * hash, so two mails with the same ID still match. Measured in bytes, which is
 * also what the column's btree index is limited by.
 */
function sanitizeMessageId(value: string | undefined): string | null {
  const messageId = stripNul(value ?? "");
  if (!messageId) return null;
  if (Buffer.byteLength(messageId) <= MAX_MESSAGE_ID_BYTES) return messageId;
  return `<sha256:${createHash("sha256").update(messageId).digest("hex")}>`;
}

/** A From or envelope sender as it fits its delivery_logs column. */
export function sanitizeAddressField(value: string | null): string | null {
  return value === null ? null : truncateCodePoints(stripNul(value), MAX_ADDRESS_FIELD_CHARS);
}

export function sanitizeAttachmentFilename(filename: string): string {
  const cleaned = stripNul(filename);
  // Only NUL bytes: keep the fallback name rather than an empty one.
  if (cleaned === "" && filename !== "") return "attachment";
  const truncated = truncateCodePoints(cleaned, MAX_ATTACHMENT_FILENAME_CHARS);
  if (truncated === cleaned) return cleaned;

  const dot = cleaned.lastIndexOf(".");
  if (dot <= 0) return truncated;
  const extension = Array.from(cleaned.slice(dot));
  if (extension.length < 2 || extension.length > MAX_KEPT_EXTENSION_CHARS) return truncated;
  const stem = truncateCodePoints(
    cleaned.slice(0, dot),
    MAX_ATTACHMENT_FILENAME_CHARS - extension.length,
  );
  return stem + extension.join("");
}

export function sanitizeAttachmentContentType(contentType: string): string {
  return truncateCodePoints(stripNul(contentType), MAX_ATTACHMENT_CONTENT_TYPE_CHARS);
}
