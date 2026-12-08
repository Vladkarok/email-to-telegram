import type { Messages } from "../i18n/index.js";

/**
 * A prompt answered by plain text. In a group a bot in privacy mode (the
 * default) gets only commands and replies to its own messages, so an answer
 * typed as a plain message never reaches it: the prompt says to reply.
 */
export function promptText(text: string, chatType: string | undefined, messages: Messages): string {
  return chatType === "group" || chatType === "supergroup"
    ? `${text}\n\n${messages.common.groupReplyHint}`
    : text;
}
