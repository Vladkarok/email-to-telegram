import type { AppConfig } from "../config.js";
import type { Messages } from "../i18n/index.js";
import { escapeHtml } from "../utils/html.js";

const DEFAULT_SUPPORT_CONTACT = "support";

export function resolveSupportContact(config: Pick<AppConfig, "supportContact">): string {
  return config.supportContact ?? DEFAULT_SUPPORT_CONTACT;
}

/**
 * In donation mode this instance must never read as selling subscriptions
 * (donations are gifts, not payment for service — the legal basis of the
 * model), so the copy points at the operator for limits and at /donate for
 * support. Without a billing provider it gets the neutral operator-managed
 * message.
 */
export function manualBillingMessage(
  config: Pick<AppConfig, "supportContact" | "billingProvider">,
  messages: Messages,
): string {
  const contact = escapeHtml(resolveSupportContact(config));
  return config.billingProvider === "donation"
    ? messages.billingCommands.manualBillingDonation(contact)
    : messages.billingCommands.manualBilling(contact);
}

/**
 * The "how to get more" line of limit replies and quota notices: plans are
 * never sold self-serve, so it names the operator. Donation mode must never
 * read as selling a plan.
 */
export function higherLimitsContactLine(
  config: Pick<AppConfig, "supportContact">,
  messages: Messages,
): string {
  return messages.quotaNotice.higherLimitsContact(escapeHtml(resolveSupportContact(config)));
}
