import { describe, expect, it } from "vitest";
import { evaluateAllowRules } from "../../../src/email/allowRuleEvaluator.js";

const domainRule = {
  matchType: "domain",
  matchValue: "github.com",
};

const exactRule = {
  matchType: "exact_email",
  matchValue: "notifications@github.com",
};

describe("evaluateAllowRules", () => {
  it("does not allow a matching rule without sender auth", () => {
    expect(evaluateAllowRules([domainRule])).toEqual({
      allowed: false,
      reason: "sender_not_allowed",
    });
  });

  it("allows an authenticated domain rule when RFC5322 From domain is authenticated", () => {
    expect(
      evaluateAllowRules([domainRule], {
        headerFromEmail: "notifications@github.com",
        headerFromDomain: "github.com",
        authenticatedDomains: ["github.com"],
        status: "pass",
      }),
    ).toEqual({ allowed: true });
  });

  it("requires exact email match for authenticated exact-email rules", () => {
    expect(
      evaluateAllowRules([exactRule], {
        headerFromEmail: "security@github.com",
        headerFromDomain: "github.com",
        authenticatedDomains: ["github.com"],
        status: "pass",
      }),
    ).toEqual({ allowed: false, reason: "sender_not_allowed" });
  });

  it("returns a temporary reason for auth lookup errors when a candidate rule matches", () => {
    expect(
      evaluateAllowRules([domainRule], {
        headerFromEmail: "notifications@github.com",
        headerFromDomain: "github.com",
        authenticatedDomains: [],
        status: "temperror",
      }),
    ).toEqual({ allowed: false, reason: "sender_auth_temperror" });
  });

  it("returns sender_auth_failed when candidate identity matches but auth does not pass", () => {
    expect(
      evaluateAllowRules([domainRule], {
        headerFromEmail: "notifications@github.com",
        headerFromDomain: "github.com",
        authenticatedDomains: [],
        status: "fail",
      }),
    ).toEqual({ allowed: false, reason: "sender_auth_failed" });
  });

  it.each([
    ["b\u00fccher.example", "xn--bcher-kva.example"],
    ["xn--bcher-kva.example", "b\u00fccher.example"],
    ["example.com.", "example.com"],
    ["example.com", "Example.com."],
  ])("matches a sender at %s with a rule for %s", (headerFromDomain, matchValue) => {
    const evaluate = (value: string) =>
      evaluateAllowRules([{ matchType: "domain", matchValue: value }], {
        headerFromEmail: `a@${headerFromDomain}`,
        headerFromDomain,
        authenticatedDomains: [headerFromDomain],
        status: "pass",
      });
    expect(evaluate(matchValue)).toEqual({ allowed: true });
    expect(evaluate("other.example")).toEqual({ allowed: false, reason: "sender_not_allowed" });
  });

  it("does not match a rule or a sender without a usable domain", () => {
    expect(
      evaluateAllowRules([{ matchType: "domain", matchValue: "a/b" }], {
        headerFromEmail: "a@c/d",
        headerFromDomain: "c/d",
        authenticatedDomains: ["c/d"],
        status: "pass",
      }),
    ).toEqual({ allowed: false, reason: "sender_not_allowed" });
  });

  it.each([
    ["a@b\u00fccher.example", "a@xn--bcher-kva.example", true],
    ["a@xn--bcher-kva.example", "A@b\u00fccher.example", true],
    ["a@example.com.", "a@example.com", true],
    ["b@example.com", "a@example.com", false],
    ["a@example.com", "example.com", false],
  ])("compares the exact address %s with a rule for %s: %s", (email, matchValue, allowed) => {
    const domain = email.slice(email.indexOf("@") + 1);
    const evaluate = (ambiguousAddress?: boolean) =>
      evaluateAllowRules([{ matchType: "exact_email", matchValue }], {
        headerFromEmail: email,
        headerFromDomain: domain,
        authenticatedDomains: [domain],
        ambiguousAddress,
        status: "pass",
      }).allowed;
    expect(evaluate()).toBe(allowed);
    expect(evaluate(true)).toBe(false);
  });
});
