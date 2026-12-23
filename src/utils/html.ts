/** A replacement needs far more working memory than its result, so long text is escaped in pieces. */
const ESCAPE_CHUNK_CHARACTERS = 64 * 1024;

/**
 * Escapes for **element content** only. Deliberately leaves `"` alone: every
 * call site interpolates between tags, never inside a quoted attribute. Use
 * `escapeHtmlAttribute` for attribute values — putting the output of this
 * function in an `href="…"` would allow an attribute breakout.
 */
export function escapeHtml(text: string): string {
  if (text.length <= ESCAPE_CHUNK_CHARACTERS) return escapeChunk(text);
  const chunks: string[] = [];
  for (let start = 0; start < text.length; start += ESCAPE_CHUNK_CHARACTERS) {
    chunks.push(escapeChunk(text.slice(start, start + ESCAPE_CHUNK_CHARACTERS)));
  }
  return chunks.join("");
}

function escapeChunk(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
}

export function escapeHtmlAttribute(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

/**
 * Whether plain text shows anything. Newsletters pad their preview line with
 * characters such as soft hyphens and zero-width joiners that show nothing.
 */
export function hasVisibleText(text: string): boolean {
  return /[^\s\p{Default_Ignorable_Code_Point}]/u.test(text);
}

/** The first `max` UTF-16 units, one fewer when the cut would split a surrogate pair. */
export function sliceWholeCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
