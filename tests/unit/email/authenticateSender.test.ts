import dns from "node:dns";
import { generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dkimSign, type AuthenticateResult } from "mailauth";
import {
  SENDER_AUTH_TIMEOUT_MS,
  authenticateSender,
} from "../../../src/email/authenticateSender.js";
import { evaluateAllowRules } from "../../../src/email/allowRuleEvaluator.js";

const mockAuthenticate = vi.hoisted(() => vi.fn());

vi.mock("mailauth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("mailauth")>()),
  authenticate: (...args: unknown[]): unknown => mockAuthenticate(...args),
}));

function rawEmail(from = "Sender <sender@example.com>"): Buffer {
  return Buffer.from(
    [
      `From: ${from}`,
      "To: inbox@example.net",
      "Subject: hello",
      "Message-ID: <auth-test@example.com>",
      "",
      "Body",
    ].join("\r\n"),
  );
}

function noDmarcRecord(from: string, result = "none") {
  return { domain: from, info: "", status: { result, header: { from } } };
}

function authResult(overrides: Partial<AuthenticateResult> = {}): AuthenticateResult {
  return {
    dkim: {
      headerFrom: ["sender@example.com"],
      envelopeFrom: false,
      results: [],
    },
    spf: false,
    // What mailauth reports for a domain that publishes no DMARC record.
    dmarc: noDmarcRecord("example.com"),
    arc: false,
    bimi: false,
    headers: "",
    ...overrides,
  } as AuthenticateResult;
}

describe("authenticateSender", () => {
  beforeEach(() => {
    mockAuthenticate.mockReset();
  });

  it("accepts an aligned DKIM pass for the RFC5322 From domain", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "pass", aligned: "example.com" },
              info: "",
            },
          ],
        },
      }),
    );

    const result = await authenticateSender(rawEmail(), "bounce@mailer.example");

    expect(result.status).toBe("pass");
    expect(result.authenticatedDomains).toEqual(["example.com"]);
    const firstCall = mockAuthenticate.mock.calls[0] as
      | [
          Buffer,
          {
            sender?: string;
            disableArc?: boolean;
            disableBimi?: boolean;
            resolver?: unknown;
          },
        ]
      | undefined;
    expect(firstCall).toBeDefined();
    expect(firstCall?.[0]).toEqual(rawEmail());
    expect(firstCall?.[1]).toMatchObject({
      sender: "bounce@mailer.example",
      disableArc: true,
      disableBimi: true,
    });
    expect(typeof firstCall?.[1].resolver).toBe("function");
  });

  it("rejects a passing signature whose domain does not align with From", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "third-party.example",
              status: { result: "pass", aligned: false },
              info: "",
            },
          ],
        },
      }),
    );

    const result = await authenticateSender(rawEmail(), null);

    expect(result.status).toBe("fail");
    expect(result.dkimPassDomains).toEqual(["third-party.example"]);
    expect(result.authenticatedDomains).toEqual([]);
  });

  it("accepts a PSL-aligned DKIM pass when the From domain publishes no DMARC record", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@news.example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "pass", aligned: "example.com" },
              info: "",
            },
          ],
        },
        dmarc: noDmarcRecord("news.example.com"),
      } as Partial<AuthenticateResult>),
    );

    const result = await authenticateSender(rawEmail("Sender <sender@news.example.com>"), null);

    expect(result.status).toBe("pass");
    expect(result.authenticatedDomains).toEqual(["news.example.com"]);
  });

  it("does not let a guessed DKIM alignment stand in for a DMARC lookup that failed temporarily", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@news.example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "pass", aligned: "example.com" },
              info: "",
            },
          ],
        },
        dmarc: noDmarcRecord("news.example.com", "temperror"),
      } as Partial<AuthenticateResult>),
    );

    const result = await authenticateSender(rawEmail("Sender <sender@news.example.com>"), null);

    expect(result.status).toBe("temperror");
    expect(result.authenticatedDomains).toEqual([]);
  });

  it("lets an aligned pass win over unrelated temporary auth errors", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "pass", aligned: "example.com" },
              info: "",
            },
            {
              signingDomain: "third-party.example",
              status: { result: "temperror" },
              info: "",
            },
          ],
        },
        dmarc: {
          domain: "example.com",
          policy: "none",
          p: "none",
          sp: "none",
          status: { result: "none", header: { from: "example.com" } },
          alignment: {
            spf: { result: false, strict: false },
            dkim: { result: false, strict: false },
          },
          info: "",
        },
      }),
    );

    const result = await authenticateSender(rawEmail(), "bounce@mailer.example");

    expect(result.status).toBe("pass");
    expect(result.reason).toBe("authenticated");
  });

  it("returns a temporary failure when auth lookup has no aligned pass", async () => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom: ["sender@example.com"],
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "temperror", aligned: "example.com" },
              info: "",
            },
          ],
        },
      }),
    );

    const result = await authenticateSender(rawEmail(), "bounce@mailer.example");

    expect(result.status).toBe("temperror");
    expect(result.reason).toBe("sender_auth_temperror");
  });

  it("rejects messages with multiple RFC5322 From identities before auth lookup", async () => {
    const result = await authenticateSender(
      rawEmail("A <a@example.com>, B <b@example.com>"),
      "bounce@mailer.example",
    );

    expect(result.status).toBe("permerror");
    expect(result.reason).toBe("header_from_multiple");
    expect(mockAuthenticate).not.toHaveBeenCalled();
  });

  it.each([
    ["is at another domain", ["sender@other.example"], noDmarcRecord("other.example")],
    ["is one of two", ["sender@example.com", "a@other.example"], noDmarcRecord("example.com")],
    ["is missing", [], noDmarcRecord("example.com")],
    ["has no valid domain", ["sender@example.com"], false],
  ])("does not count an aligned pass when the checked author %s", async (_, headerFrom, dmarc) => {
    mockAuthenticate.mockResolvedValue(
      authResult({
        dkim: {
          headerFrom,
          envelopeFrom: false,
          results: [
            {
              signingDomain: "example.com",
              status: { result: "pass", aligned: "example.com" },
              info: "",
            },
          ],
        },
        dmarc,
      } as Partial<AuthenticateResult>),
    );

    const result = await authenticateSender(rawEmail(), null);

    expect(result.status).toBe("fail");
    expect(result.reason).toBe("sender_auth_permerror");
    expect(result.dmarcPass).toBe(false);
    expect(result.authenticatedDomains).toEqual([]);
  });
});

// mailauth itself runs here (its DKIM check, its From parser and its DMARC
// evaluation); only the DNS answers are ours.
describe("authenticateSender with real mailauth", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const dnsKey = publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const SELECTOR = "test";
  const IDN = "b\u00fccher.example";
  const IDN_ASCII = "xn--bcher-kva.example";

  /** Publishes a DKIM key for `domain`, and a DMARC record when given one. */
  function publish(domain: string, dmarcRecord?: string): void {
    vi.spyOn(dns.promises, "resolve").mockImplementation((name: string, rrtype?: string) => {
      const lower = name.toLowerCase().replace(/\.$/, "");
      if (rrtype === "TXT" && lower === `${SELECTOR}._domainkey.${domain}`) {
        const record = `v=DKIM1; k=rsa; p=${dnsKey}`;
        return Promise.resolve([record.match(/.{1,255}/g) ?? []]);
      }
      if (rrtype === "TXT" && dmarcRecord && lower === `_dmarc.${domain}`) {
        return Promise.resolve([[dmarcRecord]]);
      }
      return Promise.reject(Object.assign(new Error(`ENOTFOUND ${name}`), { code: "ENOTFOUND" }));
    });
  }

  async function signedMail(from: string, signingDomain: string): Promise<Buffer> {
    const message = rawEmail(from);
    const signed = await dkimSign(message, {
      signatureData: [
        {
          signingDomain,
          selector: SELECTOR,
          privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
        },
      ],
    });
    expect(signed.errors).toEqual([]);
    return Buffer.concat([Buffer.from(signed.signatures), message]);
  }

  beforeEach(async () => {
    const { authenticate } = await vi.importActual<typeof import("mailauth")>("mailauth");
    mockAuthenticate.mockReset();
    mockAuthenticate.mockImplementation(authenticate as (...args: unknown[]) => unknown);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    ["a DMARC pass", "a@example.com", "example.com", "v=DMARC1; p=reject", true],
    ["aligned DKIM without a DMARC record", "a@example.com", "example.com", undefined, false],
    ["a subdomain without a DMARC record", "a@news.example.com", "example.com", undefined, false],
    ["a mixed-case domain", "a@Example.COM", "example.com", undefined, false],
    ["a trailing dot", "<a@example.com.>", "example.com", undefined, false],
    ["a quoted local part containing @", '"a@other.example"@example.com', "example.com"],
    ["an IDN in punycode", `a@${IDN_ASCII}`, IDN_ASCII],
    ["an IDN in Unicode", `a@${IDN}`, IDN_ASCII],
    ["an IDN below an ASCII label", `a@mail.${IDN_ASCII}`, IDN_ASCII],
  ])("accepts %s", async (_, from, signingDomain, dmarcRecord?: string, dmarcPass = false) => {
    publish(signingDomain, dmarcRecord);

    const result = await authenticateSender(await signedMail(from, signingDomain), null);

    expect(result).toMatchObject({ status: "pass", reason: "authenticated", dmarcPass });
    expect(result.authenticatedDomains).toEqual([result.headerFromDomain]);
  });

  it("handles quoted local parts by the domain after the closing quote", async () => {
    publish("other.example", "v=DMARC1; p=none");

    const result = await authenticateSender(
      await signedMail('"a@other.example"@example.com', "other.example"),
      null,
    );

    expect(result.headerFromDomain).toBe("example.com");
    expect(result.status).toBe("fail");
    expect(result.authenticatedDomains).toEqual([]);
  });

  it("compares domains in the form their records are looked up in", async () => {
    publish("xn--xample-hy68a.com");

    const mail = await signedMail("a@\uff45xample.com", "xn--xample-hy68a.com");
    const result = await authenticateSender(mail, null);

    expect(result).toMatchObject({ status: "fail", authenticatedDomains: [] });
  });

  it.each(["other.example", "example.com"])(
    "refuses an address with two unquoted @, signed by %s",
    async (signingDomain) => {
      publish(signingDomain, "v=DMARC1; p=none");

      const result = await authenticateSender(
        await signedMail("a@other.example@example.com", signingDomain),
        null,
      );

      expect(result).toMatchObject({
        headerFromDomain: null,
        status: "permerror",
        reason: "header_from_invalid",
        authenticatedDomains: [],
      });
    },
  );

  it("fails when the display name is an address at another domain", async () => {
    publish("example.com", "v=DMARC1; p=none");

    const result = await authenticateSender(
      await signedMail("b@other.example <a@example.com>", "example.com"),
      null,
    );

    expect(result).toMatchObject({ status: "fail", reason: "sender_auth_permerror" });
  });

  it("names no author for a message with two From fields", async () => {
    publish("example.com", "v=DMARC1; p=none");
    const signed = await signedMail("a@example.com", "example.com");
    const first = Buffer.from("Received: x\r\nFrom: b@example.com\r\n");

    const result = await authenticateSender(Buffer.concat([first, signed]), null);

    expect(result).toMatchObject({
      headerFromEmail: null,
      status: "permerror",
      reason: "header_from_multiple",
      authenticatedDomains: [],
    });
  });

  it("passes the domain but no exact address when the From field has two of one domain", async () => {
    publish("example.com", "v=DMARC1; p=none");

    const result = await authenticateSender(
      await signedMail("support@example.com <noreply@example.com>", "example.com"),
      null,
    );

    expect(result).toMatchObject({ status: "pass", ambiguousAddress: true });
    const allows = (matchType: string, matchValue: string) =>
      evaluateAllowRules([{ matchType, matchValue }], result).allowed;
    expect(allows("domain", "example.com")).toBe(true);
    expect(allows("exact_email", "noreply@example.com")).toBe(false);
    expect(allows("exact_email", "support@example.com")).toBe(false);
  });

  it("passes both for a quoted address as the display name", async () => {
    publish("example.com", "v=DMARC1; p=none");

    const result = await authenticateSender(
      await signedMail('"support@example.com" <noreply@example.com>', "example.com"),
      null,
    );

    expect(result.status).toBe("pass");
    expect(result.ambiguousAddress).toBeUndefined();
  });

  describe("with many signatures", () => {
    async function manySignatures(count: number): Promise<Buffer> {
      const signed = (await signedMail("a@example.com", "example.com")).toString();
      const others = Array.from({ length: count }, (_, i) =>
        ["DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed; h=from; bh=AAAA; b=AAAA;", ""].join(
          ` d=other${i}.example; s=test\r\n`,
        ),
      );
      return Buffer.from(others.join("") + signed);
    }

    it("checks the first five", async () => {
      publish("example.com");
      expect(await authenticateSender(await manySignatures(4), null)).toMatchObject({
        status: "pass",
      });
      expect((await authenticateSender(await manySignatures(5), null)).status).not.toBe("pass");
    });

    it("reports a temporary failure when the lookups together take too long", async () => {
      const mail = await manySignatures(4);
      vi.useFakeTimers();
      try {
        const lookup = vi.spyOn(dns.promises, "resolve").mockReturnValue(new Promise(() => {}));
        const startedAt = Date.now();
        const pending = authenticateSender(mail, null).then((result) => ({
          result,
          elapsed: Date.now() - startedAt,
        }));
        await vi.advanceTimersByTimeAsync(SENDER_AUTH_TIMEOUT_MS + 5_000);
        const { result, elapsed } = await pending;
        expect(result).toMatchObject({ status: "temperror", reason: "sender_auth_timeout" });
        expect(elapsed).toBeLessThan(SENDER_AUTH_TIMEOUT_MS + 1_000);

        // The rest of the lookups is not made any more.
        const lookups = lookup.mock.calls.length;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(lookup.mock.calls.length).toBe(lookups);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("fails an unsigned mail from a domain without a DMARC record", async () => {
    publish("example.com");

    const result = await authenticateSender(rawEmail(), null);

    expect(result).toMatchObject({ status: "fail", reason: "sender_auth_failed" });
  });
});
