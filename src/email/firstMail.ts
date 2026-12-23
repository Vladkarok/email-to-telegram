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
  "139.com",
  "163.com",
  "alice.it",
  "aliyun.com",
  "aol.com",
  "att.net",
  "bellsouth.net",
  "bigmir.net",
  "bk.ru",
  "btinternet.com",
  "centrum.cz",
  "charter.net",
  "comcast.net",
  "cox.net",
  "daum.net",
  "duck.com",
  "earthlink.net",
  "email.cz",
  "fastmail.com",
  "fastmail.fm",
  "foxmail.com",
  "free.fr",
  "freenet.de",
  "gmail.com",
  "googlemail.com",
  "hanmail.net",
  "hey.com",
  "hushmail.com",
  "i.ua",
  "icloud.com",
  "inbox.ru",
  "interia.pl",
  "kakao.com",
  "laposte.net",
  "libero.it",
  "list.ru",
  "mac.com",
  "mail.com",
  "mail.ru",
  "mailbox.org",
  "mailfence.com",
  "mailo.com",
  "me.com",
  "meta.ua",
  "msn.com",
  "naver.com",
  "neuf.fr",
  "o2.pl",
  "onet.pl",
  "online.de",
  "orange.fr",
  "passport.com",
  "pm.me",
  "posteo.de",
  "posteo.net",
  "privaterelay.appleid.com",
  "proton.me",
  "protonmail.ch",
  "protonmail.com",
  "qq.com",
  "rambler.ru",
  "rediffmail.com",
  "rocketmail.com",
  "runbox.com",
  "sbcglobal.net",
  "seznam.cz",
  "sfr.fr",
  "sina.com",
  "sky.com",
  "sohu.com",
  "t-online.de",
  "telenet.be",
  "tin.it",
  "tiscali.it",
  "tuta.com",
  "tuta.io",
  "tutamail.com",
  "tutanota.com",
  "ukr.net",
  "ukrpost.ua",
  "verizon.net",
  "virgilio.it",
  "virginmedia.com",
  "wanadoo.fr",
  "web.de",
  "wp.pl",
  "xs4all.nl",
  "ya.ru",
  "yandex.by",
  "yandex.com",
  "yandex.kz",
  "yandex.ru",
  "yandex.ua",
  "yeah.net",
  "ymail.com",
  "ziggo.nl",
  "zoho.com",
  "zohomail.com",
  "zohomail.eu",
]);

/** Providers with one domain per country, such as `yahoo.co.uk`. */
const PUBLIC_MAILBOX_FAMILIES = /^(gmx|hotmail|live|outlook|yahoo)\.[a-z]{2,3}(\.[a-z]{2})?$/;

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
