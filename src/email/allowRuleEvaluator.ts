import type { AllowMatchType } from "../db/repos/allowRules.js";
import { comparableDomain, isSameMailbox } from "./mailParsing.js";

export interface AllowRuleForEvaluation {
  matchType: string;
  matchValue: string;
}

export interface SenderAuthForAllowRules {
  headerFromEmail: string | null;
  headerFromDomain: string | null;
  authenticatedDomains: string[];
  /** Exact addresses do not match then; the domain still does. */
  ambiguousAddress?: boolean;
  status: "pass" | "fail" | "temperror" | "permerror";
}

export type AllowEvaluationReason =
  | "sender_not_allowed"
  | "sender_auth_failed"
  | "sender_auth_temperror";

export interface AllowEvaluationResult {
  allowed: boolean;
  reason?: AllowEvaluationReason;
}

export function evaluateAllowRules(
  rules: AllowRuleForEvaluation[],
  senderAuth?: SenderAuthForAllowRules,
): AllowEvaluationResult {
  if (rules.length === 0) return { allowed: false, reason: "sender_not_allowed" };
  if (!senderAuth) {
    return { allowed: false, reason: "sender_not_allowed" };
  }

  if (
    !hasAuthenticatedRuleCandidate(rules, senderAuth.headerFromEmail, senderAuth.headerFromDomain)
  ) {
    return { allowed: false, reason: "sender_not_allowed" };
  }

  if (senderAuth.status === "temperror") {
    return { allowed: false, reason: "sender_auth_temperror" };
  }

  if (matchesAuthenticatedRule(rules, senderAuth)) {
    return { allowed: true };
  }

  return { allowed: false, reason: "sender_auth_failed" };
}

export function hasAuthenticatedRuleCandidate(
  rules: AllowRuleForEvaluation[],
  headerFromEmail: string | null,
  headerFromDomain: string | null,
): boolean {
  return rules.some((rule) => matchesRuleIdentity(rule, headerFromEmail, headerFromDomain));
}

function matchesAuthenticatedRule(
  rules: AllowRuleForEvaluation[],
  senderAuth: SenderAuthForAllowRules,
): boolean {
  const headerFromEmail = senderAuth.ambiguousAddress ? null : senderAuth.headerFromEmail;
  const headerFromDomain = comparableDomain(senderAuth.headerFromDomain);
  if (!headerFromDomain) return false;
  const authenticatedDomains = new Set(senderAuth.authenticatedDomains.map(comparableDomain));
  if (!authenticatedDomains.has(headerFromDomain)) return false;

  return rules.some((rule) => matchesRuleIdentity(rule, headerFromEmail, headerFromDomain));
}

function matchesRuleIdentity(
  rule: AllowRuleForEvaluation,
  email: string | null,
  domain: string | null,
): boolean {
  const matchType = normalizeMatchType(rule.matchType);
  if (matchType === "exact_email") return email !== null && isSameMailbox(email, rule.matchValue);
  if (matchType !== "domain") return false;
  const senderDomain = comparableDomain(domain);
  return senderDomain !== null && senderDomain === comparableDomain(rule.matchValue);
}

function normalizeMatchType(value: string): AllowMatchType | null {
  return value === "exact_email" || value === "domain" ? value : null;
}
