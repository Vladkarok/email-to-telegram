import { describe, expect, it } from "vitest";
import type { SenderAuthResult } from "../../../src/email/authenticateSender.js";
import { firstMailRuleFor, isPublicMailboxDomain } from "../../../src/email/firstMail.js";

function auth(email: string, overrides: Partial<SenderAuthResult> = {}): SenderAuthResult {
  const domain = email.split("@")[1];
  return {
    headerFromEmail: email,
    headerFromDomain: domain,
    dkimPassDomains: [domain],
    dmarcPass: true,
    authenticatedDomains: [domain],
    status: "pass",
    reason: "authenticated",
    ...overrides,
  };
}

describe("the allow rule offered for a first mail", () => {
  it("is the domain for a service", () => {
    expect(firstMailRuleFor(auth("noreply@github.com"))).toBe("github.com");
    expect(firstMailRuleFor(auth("alerts@mail.shop.example"))).toBe("mail.shop.example");
  });

  it.each([
    "gmail.com",
    "outlook.com",
    "ukr.net",
    "icloud.com",
    "yahoo.co.uk",
    "hotmail.fr",
    "live.co.uk",
    "gmx.fr",
    "outlook.es",
    "seznam.cz",
  ])("is the exact address at %s, where anyone can get one", (domain) => {
    expect(isPublicMailboxDomain(domain)).toBe(true);
    expect(firstMailRuleFor(auth(`person@${domain}`))).toBe(`person@${domain}`);
  });

  it("does not take a look-alike for a public mailbox provider", () => {
    expect(isPublicMailboxDomain("yahoo.example.com")).toBe(false);
    expect(isPublicMailboxDomain("notgmail.com")).toBe(false);
  });

  it("is null for a sender that did not authenticate", () => {
    for (const status of ["fail", "permerror", "temperror"] as const) {
      expect(firstMailRuleFor(auth("a@github.com", { status }))).toBeNull();
    }
    expect(
      firstMailRuleFor(auth("a@github.com", { authenticatedDomains: ["sender.example"] })),
    ).toBeNull();
    expect(firstMailRuleFor(auth("a@github.com", { headerFromDomain: null }))).toBeNull();
  });

  it("is null when several mailbox addresses share the From header", () => {
    expect(firstMailRuleFor(auth("a@gmail.com", { ambiguousAddress: true }))).toBeNull();
    // A domain rule does not depend on which address wrote it.
    expect(firstMailRuleFor(auth("a@github.com", { ambiguousAddress: true }))).toBe("github.com");
  });
});
