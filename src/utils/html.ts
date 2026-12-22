/**
 * Escapes for **element content** only. Deliberately leaves `"` alone: every
 * call site interpolates between tags, never inside a quoted attribute. Use
 * `escapeHtmlAttribute` for attribute values — putting the output of this
 * function in an `href="…"` would allow an attribute breakout.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/'/g, "&#39;");
}

export function escapeHtmlAttribute(text: string): string {
  return escapeHtml(text).replace(/"/g, "&quot;");
}

/** The first `max` UTF-16 units, one fewer when the cut would split a surrogate pair. */
export function sliceWholeCharacters(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}
