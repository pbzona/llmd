import { describe, expect, test } from "bun:test";
import { CONTEXT_LENGTH } from "../anchor";
import { parseCreateHighlightBody } from "./highlights";

describe("parseCreateHighlightBody", () => {
  test("accepts a minimal body and defaults the context", () => {
    expect(parseCreateHighlightBody({ resourcePath: "a.md", exact: "quote" })).toEqual({
      resourcePath: "a.md",
      exact: "quote",
      prefix: "",
      suffix: "",
      notes: undefined,
    });
  });

  test("trims notes and treats blank notes as absent", () => {
    const base = { resourcePath: "a.md", exact: "quote" };
    expect(parseCreateHighlightBody({ ...base, notes: "  hi  " })).toMatchObject({ notes: "hi" });
    expect(parseCreateHighlightBody({ ...base, notes: "   " })).toMatchObject({
      notes: undefined,
    });
    expect(parseCreateHighlightBody({ ...base, notes: null })).toMatchObject({ notes: undefined });
  });

  test("keeps only the context nearest the quote", () => {
    const long = "x".repeat(CONTEXT_LENGTH);
    const parsed = parseCreateHighlightBody({
      resourcePath: "a.md",
      exact: "quote",
      prefix: `far${long}`,
      suffix: `${long}far`,
    });
    expect(parsed).toMatchObject({ prefix: long, suffix: long });
  });

  test("rejects missing, blank, or non-string fields", () => {
    const invalid: unknown[] = [
      null,
      "text",
      {},
      { exact: "quote" },
      { resourcePath: "a.md" },
      { resourcePath: "a.md", exact: "   " },
      { resourcePath: "a.md", exact: 42 },
      { resourcePath: "a.md", exact: "quote", prefix: 1 },
      { resourcePath: "a.md", exact: "quote", notes: { text: "x" } },
    ];
    for (const body of invalid) {
      expect(typeof parseCreateHighlightBody(body)).toBe("string");
    }
  });

  test("rejects oversized quotes and notes", () => {
    const base = { resourcePath: "a.md", exact: "quote" };
    expect(typeof parseCreateHighlightBody({ ...base, exact: "a".repeat(20_001) })).toBe("string");
    expect(typeof parseCreateHighlightBody({ ...base, notes: "a".repeat(10_001) })).toBe("string");
  });
});
