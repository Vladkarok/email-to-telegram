import { afterEach, describe, expect, it, vi } from "vitest";
import { loadStartupConfig } from "../../../src/startup/runtime.js";
import { getConfig, resetStartupConfigForTests } from "../../../src/config.js";
import { applyPlanLimitOverrides, getPlanDefinition } from "../../../src/billing/plans.js";

describe("startup runtime helpers", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    applyPlanLimitOverrides({});
    resetStartupConfigForTests();
  });

  it("makes PLAN_LIMITS effective while loading the startup config", () => {
    vi.stubEnv("DATABASE_URL", "postgres://app:pass@localhost:5432/db");
    vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:ABC");
    vi.stubEnv("MAIL_DOMAIN", "tgmail.example.com");
    vi.stubEnv("PUBLIC_BASE_URL", "https://tgmail.example.com");
    vi.stubEnv("HTTP_PORT", "3000");
    vi.stubEnv("HMAC_SECRET", "a".repeat(32));
    vi.stubEnv("WORKER_SECRET", "b".repeat(32));
    vi.stubEnv("ATTACHMENT_DIR", "/tmp/attachments");
    vi.stubEnv("RAW_EMAIL_DIR", "/tmp/rawemails");
    vi.stubEnv("PLAN_LIMITS", '{"free":{"deliveredEmailsMonth":300}}');

    loadStartupConfig();

    expect(getPlanDefinition("free").limits.deliveredEmailsMonth).toBe(300);
  });

  it("caches the startup config for getConfig()", () => {
    stubValidEnv();
    vi.stubEnv("SUPPORT_CONTACT", "@first");

    const startup = loadStartupConfig();
    vi.stubEnv("SUPPORT_CONTACT", "@changed-after-startup");

    expect(getConfig()).toBe(startup);
    expect(getConfig().supportContact).toBe("@first");
  });

  it("parses the environment fresh in getConfig() until startup has cached a config", () => {
    stubValidEnv();
    vi.stubEnv("SUPPORT_CONTACT", "@first");
    expect(getConfig().supportContact).toBe("@first");

    vi.stubEnv("SUPPORT_CONTACT", "@second");
    expect(getConfig().supportContact).toBe("@second");
  });
});

function stubValidEnv(): void {
  vi.stubEnv("DATABASE_URL", "postgres://app:pass@localhost:5432/db");
  vi.stubEnv("TELEGRAM_BOT_TOKEN", "123456:ABC");
  vi.stubEnv("MAIL_DOMAIN", "tgmail.example.com");
  vi.stubEnv("PUBLIC_BASE_URL", "https://tgmail.example.com");
  vi.stubEnv("HTTP_PORT", "3000");
  vi.stubEnv("HMAC_SECRET", "a".repeat(32));
  vi.stubEnv("WORKER_SECRET", "b".repeat(32));
  vi.stubEnv("ATTACHMENT_DIR", "/tmp/attachments");
  vi.stubEnv("RAW_EMAIL_DIR", "/tmp/rawemails");
}
