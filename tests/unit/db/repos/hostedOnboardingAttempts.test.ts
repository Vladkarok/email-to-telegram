import { describe, expect, it } from "vitest";
import { hostedOnboardingWindowStart } from "../../../../src/db/repos/hostedOnboardingAttempts.js";

describe("hosted onboarding window helper", () => {
  it("uses UTC day windows", () => {
    expect(hostedOnboardingWindowStart(new Date("2026-04-28T23:59:59.000Z"))).toBe("2026-04-28");
  });
});
