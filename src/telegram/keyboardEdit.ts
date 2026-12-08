import type { Context } from "grammy";
import { InlineKeyboard } from "grammy";

/**
 * The keyboard of the message whose button was tapped, without the callback
 * buttons whose data `drop` matches; empty rows are removed. Null when the
 * message or its keyboard is not available (an inaccessible message), so
 * the caller can fall back to a keyboard of its own.
 */
export function tappedKeyboardWithout(
  ctx: Context,
  drop: (callbackData: string) => boolean,
): InlineKeyboard | null {
  const message = ctx.callbackQuery?.message;
  const rows = message && "reply_markup" in message ? message.reply_markup?.inline_keyboard : null;
  if (!rows) return null;
  const kept = rows
    .map((row) =>
      row.filter((button) => !("callback_data" in button && drop(button.callback_data))),
    )
    .filter((row) => row.length > 0);
  return new InlineKeyboard(kept);
}
