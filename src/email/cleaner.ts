/** More lines than this below a signature delimiter are content, not a signature. */
const MAX_SIGNATURE_LINES = 10;

/** A client wraps a long attribution over a few lines; the bound keeps a real sentence out. */
const MAX_ATTRIBUTION_LINES = 3;
const MAX_ATTRIBUTION_LENGTH = 200;

/** The line Apple Mail puts above a forwarded message, in the languages the bot speaks. */
const FORWARD_INTRO_RE =
  /^(?:Begin forwarded message|Début du message (?:réexpédié|transféré)|Inizio messaggio inoltrato|Початок (?:переадресованого|пересланого) повідомлення)\s*:$/i;

/**
 * Trims what a mail client adds below a message: the signature, and the quoted
 * message at the very end of a reply. A quote anywhere else is part of what
 * the sender wrote (an inline reply, a diff, a log) and stays, and so does
 * everything in a forwarded message. Hidden quoted lines leave a note with
 * their number. A text that would end up empty is returned as it came.
 */
export function cleanEmailBody(text: string): string {
  const whole = text.trim();
  if (!whole) return "";
  const lines = text.split("\n");
  // In a forward the text below the header IS the message.
  if (lines.some(isForwardHeader)) return whole;

  // The signature may sit above the quote or below it. The quote goes first,
  // so one below a signature is counted instead of leaving with it unseen.
  let { lines: kept, hidden } = stripTrailingQuote(lines);
  kept = stripSignature(kept);
  if (hidden === 0) ({ lines: kept, hidden } = stripTrailingQuote(kept));

  const cleaned = kept.join("\n").trim();
  if (!cleaned) return text;
  if (hidden === 0) return cleaned;
  return `${cleaned}\n\n[… ${hidden} quoted ${hidden === 1 ? "line" : "lines"} hidden]`;
}

/**
 * "---------- Forwarded message ---------" in any language (Gmail,
 * Thunderbird, Outlook's "-----Original Message-----"), or Apple Mail's intro.
 * A dashed line that is something else only means less gets hidden.
 */
function isForwardHeader(rawLine: string): boolean {
  const line = rawLine.trim();
  if (line.startsWith("-----") && line.endsWith("-----")) return /[^-\s]/.test(line);
  return FORWARD_INTRO_RE.test(line);
}

function isBlank(line: string): boolean {
  return line.trim() === "";
}

/** Index just past the last non-blank line before `end`. */
function skipBlankLinesUp(lines: string[], end: number): number {
  let i = end;
  while (i > 0 && isBlank(lines[i - 1])) i--;
  return i;
}

/** Cuts the block of `>` lines at the end, with the attribution directly above it. */
function stripTrailingQuote(lines: string[]): { lines: string[]; hidden: number } {
  let start = skipBlankLinesUp(lines, lines.length);
  let hidden = 0;
  while (start > 0 && lines[start - 1].startsWith(">")) {
    start--;
    hidden++;
    // Blank lines between quoted lines belong to the block; the ones above it
    // do not matter, the result is trimmed.
    start = skipBlankLinesUp(lines, start);
  }
  if (hidden === 0) return { lines, hidden };
  return { lines: lines.slice(0, attributionStart(lines, start)), hidden };
}

/** Where the "On … wrote:" that ends just before `end` starts, or `end` when there is none. */
function attributionStart(lines: string[], end: number): number {
  if (end === 0 || !lines[end - 1].trimEnd().endsWith("wrote:")) return end;
  for (let count = 1; count <= MAX_ATTRIBUTION_LINES && count <= end; count++) {
    const start = end - count;
    if (isBlank(lines[start])) return end;
    if (!lines[start].startsWith("On ")) continue;
    const attribution = lines.slice(start, end).join("\n");
    // Over several lines only with a date in it, so that a sentence which
    // happens to start with "On" above "Bob wrote:" stays.
    const plausible = count === 1 || /\d/.test(attribution);
    return plausible && attribution.length <= MAX_ATTRIBUTION_LENGTH ? start : end;
  }
  return end;
}

/**
 * Cuts at the last RFC 3676 delimiter, exactly "-- ". A bare "--" is common in
 * plain text (tables, options, separators) and is not one.
 */
function stripSignature(lines: string[]): string[] {
  const delimiter = Math.max(lines.lastIndexOf("-- "), lines.lastIndexOf("-- \r"));
  if (delimiter === -1) return lines;
  const following = skipBlankLinesUp(lines, lines.length) - delimiter - 1;
  return following <= MAX_SIGNATURE_LINES ? lines.slice(0, delimiter) : lines;
}
