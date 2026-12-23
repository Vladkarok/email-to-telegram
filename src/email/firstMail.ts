/**
 * Which allow rule the sender of a "first mail" gets offered.
 *
 * The first mail gets in without a rule, but only when its From domain is
 * authenticated: a rule for any other sender would never match, so the mail
 * after it would bounce.
 */
import { parseAllowValue } from "../telegram/allowValue.js";
import type { SenderAuthResult } from "./authenticateSender.js";
import { comparableDomain } from "./mailParsing.js";

/** Anyone can get an address at these, so a domain rule would let everyone in. */
const PUBLIC_MAILBOX_DOMAINS = new Set([
  "126.com",
  "163.com",
  "aol.com",
  "bigmir.net",
  "bk.ru",
  "duck.com",
  "fastmail.com",
  "free.fr",
  "gmail.com",
  "gmx.at",
  "gmx.ch",
  "gmx.com",
  "gmx.de",
  "gmx.net",
  "googlemail.com",
  "hey.com",
  "i.ua",
  "icloud.com",
  "inbox.ru",
  "laposte.net",
  "libero.it",
  "list.ru",
  "live.com",
  "live.fr",
  "live.it",
  "mac.com",
  "mail.com",
  "mail.ru",
  "me.com",
  "meta.ua",
  "msn.com",
  "naver.com",
  "orange.fr",
  "outlook.com",
  "outlook.de",
  "outlook.fr",
  "outlook.it",
  "pm.me",
  "privaterelay.appleid.com",
  "proton.me",
  "protonmail.ch",
  "protonmail.com",
  "qq.com",
  "rambler.ru",
  "rocketmail.com",
  "sfr.fr",
  "t-online.de",
  "tiscali.it",
  "tuta.com",
  "tuta.io",
  "tutanota.com",
  "ukr.net",
  "virgilio.it",
  "wanadoo.fr",
  "web.de",
  "ya.ru",
  "yandex.com",
  "yandex.ru",
  "ymail.com",
  "zoho.com",
  "zohomail.com",
]);

/** Providers with one domain per country, such as `yahoo.co.uk`. */
const PUBLIC_MAILBOX_FAMILIES = /^(yahoo|hotmail)\.[a-z]{2,3}(\.[a-z]{2})?$/;

export function isPublicMailboxDomain(domain: string): boolean {
  return PUBLIC_MAILBOX_DOMAINS.has(domain) || PUBLIC_MAILBOX_FAMILIES.test(domain);
}

/**
 * The rule value to offer: the exact address at a public mailbox provider,
 * the domain otherwise (a service often writes from several addresses). Null
 * when the sender is not authenticated or no rule could match it.
 */
export function firstMailRuleFor(auth: SenderAuthResult): string | null {
  if (auth.status !== "pass" || !auth.headerFromDomain) return null;
  const domain = comparableDomain(auth.headerFromDomain);
  if (!domain || !auth.authenticatedDomains.some((d) => comparableDomain(d) === domain)) {
    return null;
  }
  if (!isPublicMailboxDomain(domain)) {
    const rule = parseAllowValue(domain);
    return rule?.matchType === "domain" && domain.length <= 253 ? rule.normalized : null;
  }
  if (auth.ambiguousAddress || !auth.headerFromEmail) return null;
  const rule = parseAllowValue(auth.headerFromEmail);
  return rule?.matchType === "exact_email" && rule.normalized.length <= 320
    ? rule.normalized
    : null;
}
