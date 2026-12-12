import { describe, expect, it } from "vitest";
import {
  normalizeInboundBlockValue,
  senderDomainFromEmail,
} from "../../../../src/db/repos/hostedInboundBlocks.js";

describe("hosted inbound block helpers", () => {
  it("normalizes block values", () => {
    expect(normalizeInboundBlockValue("  Alerts@Example.COM ")).toBe("alerts@example.com");
  });

  it("extracts sender domains case-insensitively", () => {
    expect(senderDomainFromEmail("Sender@Example.COM")).toBe("example.com");
    expect(senderDomainFromEmail("missing-at")).toBeNull();
  });
});
