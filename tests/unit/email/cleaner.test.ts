import { describe, it, expect } from "vitest";
import { cleanEmailBody } from "../../../src/email/cleaner.js";

const lines = (...parts: string[]): string => parts.join("\n");
const numbered = (count: number): string[] => Array.from({ length: count }, (_, i) => `l${i + 1}`);

describe("cleanEmailBody", () => {
  it("returns body unchanged when no quotes or signature", () => {
    const text = "Hello, this is a simple message.\nNo quotes here.";
    expect(cleanEmailBody(text)).toBe(text);
  });

  it("handles empty and blank text", () => {
    expect(cleanEmailBody("")).toBe("");
    expect(cleanEmailBody(" \n\n")).toBe("");
  });

  it("trims leading and trailing whitespace from result", () => {
    expect(cleanEmailBody("\n\nHello world.\n\n")).toBe("Hello world.");
  });

  describe("signature", () => {
    it("strips below the RFC 3676 delimiter (dash dash space)", () => {
      const text = "Main message content.\n\n-- \nJohn Smith\nSupport Engineer";
      expect(cleanEmailBody(text)).toBe("Main message content.");
    });

    it("strips below a delimiter with a CRLF line ending", () => {
      expect(cleanEmailBody("Main.\r\n-- \r\nJohn")).toBe("Main.");
    });

    it.each(["--", "---", " -- ", "--  ", "-- John"])("keeps everything below %j", (line) => {
      const text = lines("Ticket resolved.", "", line, "John Smith", "Example Corp");
      expect(cleanEmailBody(text)).toBe(text);
    });

    it("strips a signature of 10 lines, not counting blank lines at the end", () => {
      expect(cleanEmailBody(lines("Hi.", "-- ", ...numbered(10), "", ""))).toBe("Hi.");
    });

    it("keeps 11 lines below the delimiter: that is content", () => {
      const text = lines("Hi.", "-- ", ...numbered(11));
      expect(cleanEmailBody(text)).toBe(text);
    });

    it("cuts at the last delimiter only", () => {
      expect(cleanEmailBody(lines("Hi.", "-- ", "middle", "-- ", "John"))).toBe(
        lines("Hi.", "-- ", "middle"),
      );
    });
  });

  describe("trailing quote", () => {
    it("replaces the quote and its attribution with a count", () => {
      const text =
        "Sounds good!\n\nOn Friday, Boss wrote:\n> Can everyone join?\n> Room B.\n> Thanks.";
      expect(cleanEmailBody(text)).toBe("Sounds good!\n\n[… 3 quoted lines hidden]");
    });

    it("uses the singular for one line", () => {
      const text =
        "Reply here.\n\nOn Fri, 3 Apr 2026 at 10:00, Boss <boss@example.com> wrote:\n> Quote";
      expect(cleanEmailBody(text)).toBe("Reply here.\n\n[… 1 quoted line hidden]");
    });

    it("strips an attribution wrapped over two lines", () => {
      const text =
        "My answer.\nOn Wed, 6 May 2026 at 09:00\nBob <bob@example.com> wrote:\n> original message\n> more quoted";
      expect(cleanEmailBody(text)).toBe("My answer.\n\n[… 2 quoted lines hidden]");
    });

    it("strips a quote with blank lines inside, below and above it, and CRLF endings", () => {
      const text = "Yes.\r\n\r\nOn Friday, Boss wrote:\r\n\r\n> a\r\n\r\n>> b\r\n\r\n";
      expect(cleanEmailBody(text)).toBe("Yes.\n\n[… 2 quoted lines hidden]");
    });

    it("strips a quote without an attribution and keeps the line above it", () => {
      expect(cleanEmailBody("See below:\n> a\n> b")).toBe(
        "See below:\n\n[… 2 quoted lines hidden]",
      );
    });

    it("keeps a sentence starting with On that is no attribution", () => {
      expect(cleanEmailBody("On second thought\nBob wrote:\n> a")).toBe(
        "On second thought\nBob wrote:\n\n[… 1 quoted line hidden]",
      );
    });

    it.each([
      ["above", "Hi.\n-- \nJohn\n\nOn Friday, Boss wrote:\n> a\n> b"],
      ["below", "Hi.\n\nOn Friday, Boss wrote:\n> a\n> b\n\n-- \nJohn"],
    ])("strips a signature %s the quote as well", (_where, text) => {
      expect(cleanEmailBody(text)).toBe("Hi.\n\n[… 2 quoted lines hidden]");
    });
  });

  describe("quotes the sender wrote around", () => {
    it.each([
      ["an inline reply", "On Friday, Boss wrote:\n> Can you join?\nYes.\n> Room B?\nFine."],
      ["a quoted passage", "The log says:\n> disk full\nPlease check."],
      ["a > inside a line", "Result: > 5\nDone."],
      ["wrote: with text after it", "Hi.\nOn Monday Sarah wrote: see the file.\nThanks."],
      ["an attribution without a quote", "Hi.\nOn Monday, Sarah wrote:\nplease check the file."],
    ])("keeps %s", (_name, text) => {
      expect(cleanEmailBody(text)).toBe(text);
    });

    it("strips only the last quote", () => {
      expect(cleanEmailBody("> first\nReply.\n> second")).toBe(
        "> first\nReply.\n\n[… 1 quoted line hidden]",
      );
    });
  });

  describe("forwarded message", () => {
    it.each([
      "---------- Forwarded message ---------",
      "-------- Переадресоване повідомлення --------",
      "-----Original Message-----",
      "Begin forwarded message:",
      "Début du message réexpédié :",
      "Inizio messaggio inoltrato:",
      "Початок переадресованого повідомлення:",
    ])("keeps everything around %j", (header) => {
      const text = lines("FYI", "", header, "From: a@example.com", "", "Body", "-- ", "A", "> q");
      expect(cleanEmailBody(text)).toBe(text);
    });

    it("does not take a plain dashed separator for a header", () => {
      expect(cleanEmailBody("a\n----------\nb\n-- \nJohn")).toBe("a\n----------\nb");
    });
  });

  describe("nothing left", () => {
    it.each([
      ["only a quote", "> a\n> b"],
      ["only an attribution and a quote", "On Friday, Boss wrote:\n> a"],
      ["only a signature", "-- \nJohn"],
    ])("returns the original text for %s", (_name, text) => {
      expect(cleanEmailBody(text)).toBe(text);
    });
  });
});
