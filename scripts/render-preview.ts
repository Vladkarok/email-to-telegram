#!/usr/bin/env tsx
/**
 * Render an .eml the way the delivery pipeline would and print every transport.
 *
 *   npm run render:preview -- path/to/message.eml [--mode html|plaintext]
 *
 * Prints the classic text (what `sendMessage` gets) and the rich HTML (what
 * `sendRichMessage` gets, or "none" when it was not eligible). The text body
 * goes through the same `cleanEmailBody` step as delivery. No network, no
 * database.
 */
import { readFile } from "node:fs/promises";
import { cleanEmailBody } from "../src/email/cleaner.js";
import { parseEmail } from "../src/email/parser.js";
import { renderEmailForDelivery, type RenderMode } from "../src/email/renderer.js";

const RENDER_MODES: readonly RenderMode[] = ["html", "plaintext"];
const USAGE = `usage: render-preview <file.eml> [--mode ${RENDER_MODES.join("|")}]`;

function parseArgs(args: readonly string[]): { file: string; mode: RenderMode } {
  const modeIndex = args.indexOf("--mode");
  const modeValue = modeIndex >= 0 ? args[modeIndex + 1] : "html";
  const file = args.find((a, i) => !a.startsWith("--") && (modeIndex < 0 || i !== modeIndex + 1));
  if (!file || modeValue === undefined) {
    console.error(USAGE);
    process.exit(2);
  }
  const mode = RENDER_MODES.find((m) => m === modeValue);
  if (!mode) {
    console.error(`unsupported --mode ${modeValue}\n${USAGE}`);
    process.exit(2);
  }
  return { file, mode };
}

const { file, mode } = parseArgs(process.argv.slice(2));

const raw = await readFile(file);
const parsed = await parseEmail(raw, raw.length);
if (parsed.textBody) {
  parsed.textBody = cleanEmailBody(parsed.textBody);
}
const rendered = renderEmailForDelivery(parsed, mode, "alias@example.net", []);

const rule = (title: string): void => console.log(`\n===== ${title} =====`);
rule(`parsed (${mode})`);
console.log(
  JSON.stringify(
    {
      subject: parsed.subject,
      headerFrom: parsed.headerFrom,
      headerFromDisplay: parsed.headerFromDisplay,
      hasText: parsed.textBody !== null,
      hasHtml: parsed.htmlBody !== null,
      attachments: parsed.attachments.length,
    },
    null,
    2,
  ),
);
rule(`classic text (parse_mode=${rendered.parseMode ?? "none"}, ${rendered.text.length} chars)`);
console.log(rendered.text);
rule(
  rendered.richHtml
    ? `rich html (${rendered.richHtml.length} chars)`
    : `rich html: none (${rendered.richIneligibleReason ?? "not eligible"})`,
);
if (rendered.richHtml) console.log(rendered.richHtml);
