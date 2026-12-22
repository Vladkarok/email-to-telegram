import { renderStructuredEmailHtml } from "./structuredEmailHtml.js";

/** Close and clean up Telegram's classic HTML, for a message that had to be cut. */
export function sanitizeTelegramHtml(html: string): string {
  return renderStructuredEmailHtml(html, { preserveLines: true }).classicHtml;
}

export {
  markedLinksToHtml,
  renderStructuredEmailHtml,
  withoutLinkMarks,
} from "./structuredEmailHtml.js";
export type { StructuredHtmlResult, StructuredHtmlStats } from "./structuredEmailHtml.js";
