import { promises as dns } from "node:dns";
import { authenticate, type AuthenticateResult, type DNSResolver } from "mailauth";
import {
  comparableDomain,
  fromMailboxes,
  isSameMailbox,
  mailboxDomain,
  parseMail,
} from "./mailParsing.js";

const AUTH_DNS_TIMEOUT_MS = 5_000;
/**
 * For all lookups of one mail together; mailauth makes them one after another.
 * The Worker is waiting for an answer meanwhile, and a mail that ran out of
 * time is retried.
 */
export const SENDER_AUTH_TIMEOUT_MS = 10_000;
/** Checked from the top of the message, where the last sending server signs. */
const MAX_DKIM_SIGNATURES = 5;

const TIMEOUT_REASON = "sender_auth_timeout";

export interface SenderAuthResult {
  headerFromEmail: string | null;
  headerFromDomain: string | null;
  dkimPassDomains: string[];
  dmarcPass: boolean;
  authenticatedDomains: string[];
  /** The From header names several addresses of its one domain, so none counts as the author. */
  ambiguousAddress?: boolean;
  status: "pass" | "fail" | "temperror" | "permerror";
  reason: string;
}

export async function authenticateSender(
  rawEmail: Buffer,
  envelopeFrom: string | null,
): Promise<SenderAuthResult> {
  const parsed = await parseMail(rawEmail);
  const fromValues = fromMailboxes(parsed);
  if (fromValues?.length !== 1) {
    return {
      headerFromEmail: null,
      headerFromDomain: null,
      dkimPassDomains: [],
      dmarcPass: false,
      authenticatedDomains: [],
      status: "permerror",
      reason: fromValues?.length === 0 ? "header_from_missing" : "header_from_multiple",
    };
  }

  const headerFromEmail = normalizeEmail(fromValues[0]?.address);
  const headerFromDomain = mailboxDomain(headerFromEmail);
  if (!headerFromEmail || !headerFromDomain) {
    return {
      headerFromEmail,
      headerFromDomain,
      dkimPassDomains: [],
      dmarcPass: false,
      authenticatedDomains: [],
      status: "permerror",
      reason: "header_from_invalid",
    };
  }

  let result: AuthenticateResult;
  let timedOut = false;
  try {
    const authentication = authenticate(rawEmail, {
      sender: envelopeFrom ?? undefined,
      // Past the deadline the rest of the lookups fail at once.
      resolver: (domain, rrtype) =>
        timedOut ? Promise.reject(new Error(TIMEOUT_REASON)) : resolveAuthDns(domain, rrtype),
      maxSignatures: MAX_DKIM_SIGNATURES,
      disableArc: true,
      disableBimi: true,
      mta: "email-to-telegram",
    });
    result = await withTimeout(authentication, SENDER_AUTH_TIMEOUT_MS, TIMEOUT_REASON);
  } catch (err: unknown) {
    timedOut = true;
    return {
      headerFromEmail,
      headerFromDomain,
      dkimPassDomains: [],
      dmarcPass: false,
      authenticatedDomains: [],
      status: "temperror",
      reason: err instanceof Error ? err.message : "sender_auth_exception",
    };
  }

  const dkimPassDomains = result.dkim.results
    .filter((row) => row.status.result === "pass")
    .map((row) => row.signingDomain?.toLowerCase())
    .filter((domain): domain is string => Boolean(domain));
  // Every verdict below is about the domain mailauth read from the From header.
  // It only counts for this mail when that is the domain the allow rules are
  // matched against. mailauth reports `dmarc` as false when it finds no single
  // valid author domain; a domain that merely publishes no DMARC record still
  // gives an object, with result "none".
  const authors = result.dkim.headerFrom || [];
  const comparableFromDomain = comparableDomain(headerFromDomain);
  const isSameDomain =
    result.dmarc !== false &&
    comparableFromDomain !== null &&
    authors.length > 0 &&
    authors.every((author) => comparableDomain(mailboxDomain(author)) === comparableFromDomain);
  if (!isSameDomain) {
    return {
      headerFromEmail,
      headerFromDomain,
      dkimPassDomains,
      dmarcPass: false,
      authenticatedDomains: [],
      status: "fail",
      reason: "sender_auth_permerror",
    };
  }
  // `support@example.com <noreply@example.com>` has one domain but no single address.
  const hasOneAddress =
    authors.length === 1 && authors.every((author) => isSameMailbox(author, headerFromEmail));

  // mailauth reports `aligned` as the aligned signing domain (string) or
  // false. Once DMARC found a record it mirrors the DMARC verdict; without a
  // record it is a relaxed-alignment guess from the Public Suffix List.
  const alignedDkimPass = result.dkim.results.some(
    (row) => row.status.result === "pass" && Boolean(row.status.aligned),
  );
  const dmarcPass = result.dmarc !== false && result.dmarc.status.result === "pass";
  const dmarcTempError = result.dmarc !== false && isTempAuthResult(result.dmarc.status.result);
  const hasTempError =
    result.dkim.results.some((row) => isTempAuthResult(row.status.result)) || dmarcTempError;

  // A DMARC lookup that failed temporarily may hide a strict policy, so the
  // PSL-guessed DKIM alignment must not stand in for it: report temperror and
  // let the retry path re-run authentication instead.
  const authenticated = dmarcPass || (alignedDkimPass && !dmarcTempError);
  const authenticatedDomains = authenticated ? [headerFromDomain] : [];
  if (authenticatedDomains.length > 0) {
    return {
      headerFromEmail,
      headerFromDomain,
      dkimPassDomains,
      dmarcPass,
      authenticatedDomains,
      ...(hasOneAddress ? {} : { ambiguousAddress: true }),
      status: "pass",
      reason: "authenticated",
    };
  }

  if (hasTempError) {
    return {
      headerFromEmail,
      headerFromDomain,
      dkimPassDomains,
      dmarcPass,
      authenticatedDomains: [],
      status: "temperror",
      reason: "sender_auth_temperror",
    };
  }

  return {
    headerFromEmail,
    headerFromDomain,
    dkimPassDomains,
    dmarcPass,
    authenticatedDomains,
    status: "fail",
    reason: "sender_auth_failed",
  };
}

const resolveAuthDns: DNSResolver = async (domain, rrtype) => {
  return (await withTimeout(
    dns.resolve(domain, rrtype),
    AUTH_DNS_TIMEOUT_MS,
    `DNS ${rrtype} lookup timed out for ${domain}`,
  )) as string[][] | string[];
};

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

function isTempAuthResult(value: string): boolean {
  return value === "temperror" || value === "temperr";
}

function normalizeEmail(value: string | null | undefined): string | null {
  const normalized = value?.trim().toLowerCase();
  return normalized && normalized.includes("@") ? normalized : null;
}
