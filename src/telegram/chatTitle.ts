/**
 * DM chat rows were stored as "🏠 Name (DM)", and the menus draw their own
 * icon. A row is rewritten without it on the owner's next message (hosted)
 * or next /start (self-hosted); until then the menus strip it from DM rows,
 * so a button never reads "🏠 🏠 Name (DM)". A group's own title is kept as
 * it is, house included.
 */
const LEGACY_DM_ICON = "🏠 ";

export function chatTitleForMenu(chat: { type: string; title: string }): string {
  return chat.type === "private" && chat.title.startsWith(LEGACY_DM_ICON)
    ? chat.title.slice(LEGACY_DM_ICON.length)
    : chat.title;
}
