/**
 * DM chat rows were stored as "🏠 Name (DM)" before the menus drew their own
 * icon; a row is rewritten without it on the owner's next message. Until
 * then the menus strip it, so a button never reads "🏠 🏠 Name (DM)".
 */
const LEGACY_DM_ICON = "🏠 ";

export function chatTitleForMenu(title: string): string {
  return title.startsWith(LEGACY_DM_ICON) ? title.slice(LEGACY_DM_ICON.length) : title;
}
