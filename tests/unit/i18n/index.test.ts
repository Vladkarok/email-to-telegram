import { describe, it, expect } from "vitest";
import {
  normalizeLocale,
  localeFromTelegram,
  isLocale,
  getMessages,
} from "../../../src/i18n/index.js";

describe("normalizeLocale", () => {
  it("returns 'en' for English codes", () => {
    expect(normalizeLocale("en")).toBe("en");
    expect(normalizeLocale("en-US")).toBe("en");
    expect(normalizeLocale("EN")).toBe("en");
  });

  it("returns 'uk' for Ukrainian codes", () => {
    expect(normalizeLocale("uk")).toBe("uk");
    expect(normalizeLocale("ua")).toBe("uk");
    expect(normalizeLocale("uk-UA")).toBe("uk");
  });

  it("returns 'fr' for French codes", () => {
    expect(normalizeLocale("fr")).toBe("fr");
    expect(normalizeLocale("fr-FR")).toBe("fr");
  });

  it("returns 'it' for Italian codes", () => {
    expect(normalizeLocale("it")).toBe("it");
    expect(normalizeLocale("it-IT")).toBe("it");
  });

  it("returns null for unsupported locales", () => {
    expect(normalizeLocale("de")).toBeNull();
    expect(normalizeLocale("es")).toBeNull();
  });

  it("returns null for null or undefined input", () => {
    expect(normalizeLocale(null)).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
    expect(normalizeLocale("")).toBeNull();
  });
});

describe("localeFromTelegram", () => {
  it("delegates to normalizeLocale", () => {
    expect(localeFromTelegram("en")).toBe("en");
    expect(localeFromTelegram("uk")).toBe("uk");
    expect(localeFromTelegram(null)).toBeNull();
  });
});

describe("isLocale", () => {
  it("returns true for supported locale codes", () => {
    expect(isLocale("en")).toBe(true);
    expect(isLocale("uk")).toBe(true);
    expect(isLocale("fr")).toBe(true);
    expect(isLocale("it")).toBe(true);
  });

  it("returns false for unsupported values", () => {
    expect(isLocale("de")).toBe(false);
    expect(isLocale("")).toBe(false);
  });
});

describe("getMessages", () => {
  it("returns message catalog for each supported locale", () => {
    for (const locale of ["en", "uk", "fr", "it"] as const) {
      const messages = getMessages(locale);
      expect(messages).toBeDefined();
      expect(typeof messages.common).toBe("object");
    }
  });
});

describe("counts in the /delete_me summary", () => {
  it("use the right noun form instead of a bracketed one", () => {
    const prompt = (locale: "en" | "uk" | "fr" | "it", n: number): string =>
      getMessages(locale).deleteMe.prompt(n, n, n);
    expect(prompt("en", 1)).toContain("1 email alias and");
    expect(prompt("en", 2)).toContain("2 delivery log entries");
    expect(prompt("uk", 1)).toContain("1 email-аліас і");
    expect(prompt("uk", 3)).toContain("3 email-аліаси і");
    expect(prompt("uk", 5)).toContain("5 записів білінгу");
    expect(prompt("uk", 21)).toContain("21 запис журналу");
    expect(prompt("uk", 12)).toContain("12 записів журналу");
    expect(prompt("fr", 1)).toContain("1 entrée de journal");
    expect(prompt("it", 2)).toContain("2 voci di log");
    for (const locale of ["en", "uk", "fr", "it"] as const) {
      expect(prompt(locale, 2)).not.toMatch(/\((s|es|ies|ів)\)/);
    }
  });
});

describe("catalog completeness", () => {
  /** Every key path with the kind of its value: "a.b: string", "a.c: function/2". */
  function shape(value: unknown, path = ""): string[] {
    if (typeof value === "function") return [`${path}: function/${value.length}`];
    if (typeof value !== "object" || value === null) return [`${path}: ${typeof value}`];
    return Object.entries(value).flatMap(([key, child]) => shape(child, `${path}.${key}`));
  }

  it.each(["uk", "fr", "it"] as const)("%s has the same messages as en", (locale) => {
    expect(shape(getMessages(locale)).sort()).toEqual(shape(getMessages("en")).sort());
  });

  it.each([
    ["en", /signature/i, /exactly as typed/i],
    ["uk", /підпис/i, /точно як/i],
    ["fr", /signature/i, /exactement/i],
    ["it", /firma/i, /esattamente/i],
  ] as const)("%s says what plaintext leaves out", (locale, signature, oldClaim) => {
    const { plaintextGuidance } = getMessages(locale).renderGuidance;
    expect(plaintextGuidance).toMatch(signature);
    expect(JSON.stringify(getMessages(locale))).not.toMatch(oldClaim);
  });
});
