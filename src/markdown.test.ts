import { describe, expect, test } from "bun:test";
import {
  addHeadingIds,
  extractHeadings,
  extractPlainText,
  generateTOC,
  processMarkdown,
  renderMarkdown,
} from "./markdown";

describe("extractHeadings", () => {
  test("extracts headings from markdown", () => {
    const markdown = "# Title\n## Subtitle\n### Section";
    const headings = extractHeadings(markdown);

    expect(headings.length).toBe(3);
    expect(headings[0]?.text).toBe("Title");
    expect(headings[1]?.text).toBe("Subtitle");
    expect(headings[2]?.text).toBe("Section");
  });

  test("generates slugified IDs", () => {
    const markdown = "# Hello World\n## API Reference";
    const headings = extractHeadings(markdown);

    expect(headings[0]?.id).toBe("hello-world");
    expect(headings[1]?.id).toBe("api-reference");
  });

  test("handles empty markdown", () => {
    const headings = extractHeadings("");
    expect(headings.length).toBe(0);
  });

  test("slugifies headings with inline formatting consistently", () => {
    const headings = extractHeadings("# Hello **World**\n## Using `code`");
    expect(headings[0]?.id).toBe("hello-world");
    expect(headings[1]?.id).toBe("using-code");
  });

  test("disambiguates duplicate heading slugs", () => {
    const headings = extractHeadings("# Setup\n## Setup\n### Setup");
    expect(headings.map((h) => h.id)).toEqual(["setup", "setup-1", "setup-2"]);
  });

  test("ignores hash comments inside code blocks", () => {
    const markdown = `# Real Heading

\`\`\`bash
# This is a comment, not a heading
echo "test"
\`\`\`

## Another Real Heading`;
    const headings = extractHeadings(markdown);

    expect(headings.length).toBe(2);
    expect(headings[0]?.text).toBe("Real Heading");
    expect(headings[1]?.text).toBe("Another Real Heading");
  });

  test("ignores multiple hash comments in code blocks", () => {
    const markdown = `# Title

\`\`\`python
# Comment 1
def foo():
    # Comment 2
    pass
\`\`\`

## Section`;
    const headings = extractHeadings(markdown);

    expect(headings.length).toBe(2);
    expect(headings[0]?.text).toBe("Title");
    expect(headings[1]?.text).toBe("Section");
  });
});

describe("renderMarkdown", () => {
  test("renders basic markdown to HTML", () => {
    const markdown = "# Title\n\nParagraph text.";
    const html = renderMarkdown(markdown);

    expect(html).toContain("<h1>");
    expect(html).toContain("Title");
    expect(html).toContain("<p>");
  });

  test("rewrites relative markdown links", () => {
    const markdown = "[Link](./other.md)";
    const html = renderMarkdown(markdown);

    expect(html).toContain("/view/other.md");
  });

  test("rewrites markdown links without leading ./", () => {
    const markdown = "[Link](other.md)";
    const html = renderMarkdown(markdown);

    expect(html).toContain("/view/other.md");
  });

  test("preserves external links", () => {
    const markdown = "[Google](https://google.com)";
    const html = renderMarkdown(markdown);

    expect(html).toContain("https://google.com");
  });

  test("does not rewrite absolute URLs that end in .md", () => {
    const markdown = "[spec](https://example.com/spec.md)";
    const html = renderMarkdown(markdown);

    expect(html).toContain("https://example.com/spec.md");
    expect(html).not.toContain("/view/https");
  });

  test("preserves #fragment on rewritten links", () => {
    const markdown = "[Setup](./guide.md#setup)";
    const html = renderMarkdown(markdown);

    expect(html).toContain("/view/guide.md#setup");
  });

  test("renders code blocks", () => {
    const markdown = "```js\nconst x = 1;\n```";
    const html = renderMarkdown(markdown);

    expect(html).toContain("<pre>");
    expect(html).toContain("const x = 1;");
  });

  test("renders tables (GFM)", () => {
    const markdown = "| A | B |\n|---|---|\n| 1 | 2 |";
    const html = renderMarkdown(markdown);

    expect(html).toContain("<table>");
  });

  test("does not rewrite markdown links inside code blocks or inline code", () => {
    const markdown = "Inline `[doc](./a.md)`\n\n```markdown\n[doc](./b.md)\n```\n";
    const html = renderMarkdown(markdown);

    expect(html).toContain("[doc](./a.md)");
    expect(html).toContain("[doc](./b.md)");
    expect(html).not.toContain("/view/a.md");
    expect(html).not.toContain("/view/b.md");
  });

  test("resolves relative markdown links against the current file directory", () => {
    const markdown = "[API](./api.md) and [Root](../README.md#top)";
    const html = renderMarkdown(markdown, "docs/sub/guide.md");

    expect(html).toContain('href="/view/docs/sub/api.md"');
    expect(html).toContain('href="/view/docs/README.md#top"');
  });
});

describe("extractHeadings edge cases", () => {
  test("ignores backtick fences inside tilde code blocks", () => {
    const markdown = "# Start\n\n~~~markdown\n```bash\n# not a heading\n```\n~~~\n\n## End";
    const headings = extractHeadings(markdown);

    expect(headings.map((h) => h.text)).toEqual(["Start", "End"]);
  });

  test("extracts setext headings in sync with rendered HTML", async () => {
    const markdown = "Main Title\n==========\n\n## Sub\n";
    const { html, toc } = await processMarkdown(markdown, "github-light");

    expect(toc).toContain('href="#main-title"');
    expect(html).toContain('id="main-title"');
    expect(toc).toContain('href="#sub"');
    expect(html).toContain('id="sub"');
  });
});

describe("generateTOC", () => {
  test("generates TOC from headings", () => {
    const headings = [
      { level: 1, text: "Title", id: "title" },
      { level: 2, text: "Section", id: "section" },
    ];
    const toc = generateTOC(headings);

    expect(toc).toContain("Contents");
    expect(toc).toContain("Title");
    expect(toc).toContain("Section");
    expect(toc).toContain("#title");
  });

  test("returns empty string for no headings", () => {
    const toc = generateTOC([]);
    expect(toc).toBe("");
  });

  test("converts backtick code to monospace in TOC", () => {
    const headings = [
      { level: 1, text: "The `foo` function", id: "the-foo-function" },
      { level: 2, text: "Using `bar` and `baz`", id: "using-bar-and-baz" },
    ];
    const toc = generateTOC(headings);

    expect(toc).toContain("<code>foo</code>");
    expect(toc).toContain("<code>bar</code>");
    expect(toc).toContain("<code>baz</code>");
    expect(toc).not.toContain("`foo`");
    expect(toc).not.toContain("`bar`");
  });

  test("escapes HTML in heading text and inline code in TOC", () => {
    const headings = [
      { level: 1, text: "The <script>alert(1)</script> & `<div>` tag", id: "the-tag" },
    ];
    const toc = generateTOC(headings);

    expect(toc).not.toContain("<script>");
    expect(toc).not.toContain("<div>");
    expect(toc).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(toc).toContain("<code>&lt;div&gt;</code>");
  });
});

describe("addHeadingIds", () => {
  test("adds IDs to HTML headings", () => {
    const html = "<h1>Hello World</h1><h2>API</h2>";
    const result = addHeadingIds(html);

    expect(result).toContain('id="hello-world"');
    expect(result).toContain('id="api"');
  });

  test("uses provided ids in document order (matches TOC)", () => {
    const html = "<h1>Hello <strong>World</strong></h1><h2>API</h2>";
    const result = addHeadingIds(html, ["hello-world", "api"]);

    expect(result).toContain('id="hello-world"');
    expect(result).toContain('id="api"');
  });
});

describe("processMarkdown heading anchors", () => {
  test("TOC anchors match heading element ids for formatted headings", async () => {
    const markdown = "# Hello **World**\n\ntext\n\n## Using `code`\n\nmore";
    const { html, toc } = await processMarkdown(markdown, "github-light");

    expect(toc).toContain('href="#hello-world"');
    expect(html).toContain('id="hello-world"');
    expect(toc).toContain('href="#using-code"');
    expect(html).toContain('id="using-code"');
  });

  test("preserves escaped entities inside code blocks", async () => {
    const markdown = '```js\nconst s = "&quot;";\n```';
    const { html } = await processMarkdown(markdown, "github-light");

    // Should not double-decode: the literal text &quot; must survive rendering.
    expect(html).not.toContain('const s = """');
  });
});

describe("processMarkdown", () => {
  test("returns HTML and TOC", async () => {
    const markdown = "# Title\n\nSome text.";
    const { html, toc } = await processMarkdown(markdown, "github-light");

    expect(html).toContain("<h1");
    expect(html).toContain("Title");
    expect(toc).toContain("Contents");
  });

  test("integrates link rewriting", async () => {
    const markdown = "[Link](./file.md)";
    const { html } = await processMarkdown(markdown, "github-light");

    expect(html).toContain("/view/file.md");
  });

  test("highlights non-word language fences and tolerates unknown code themes", async () => {
    const markdown = "```c++\nint main() { return 0; }\n```\n";
    const { html } = await processMarkdown(markdown, "not-a-bundled-shiki-theme");

    expect(html).toContain("shiki");
    expect(html).toContain("int main()");
  });
});

describe("extractPlainText", () => {
  test("strips markup and keeps the words", () => {
    const text = extractPlainText("# Title\n\nSome **bold** and `code`.\n\n- one\n- two\n");
    expect(text).toContain("Title");
    expect(text).toContain("Some bold and code.");
    expect(text).not.toContain("<");
    expect(text).not.toContain("*");
  });

  test("decodes entities the way a browser would", () => {
    const text = extractPlainText(
      "Caf&eacute; &mdash; a &lt;b&gt; &copy; &#169; &#xA9; x&amp;lt;y &alpha; &Eacute;&yuml;&nbsp;z"
    );
    // Known named, numeric and hex entities are decoded.
    expect(text).toContain("Caf\u00e9 \u2014 a <b> \u00a9 \u00a9 \u00a9");
    // The Latin-1 table is case-sensitive and covers its whole range.
    expect(text).toContain("\u00c9\u00ff\u00a0z");
    // An escaped entity decodes exactly one level.
    expect(text).toContain("x&lt;y");
    // Unknown entities are left as written rather than dropped.
    expect(text).toContain("&alpha;");
  });

  test("drops script, style and comment content", () => {
    const text = extractPlainText(
      "before\n\n<style>.x { color: red; }</style>\n\n<script>alert(1)</script>\n\n<!-- hidden -->\n\nafter"
    );
    expect(text).toContain("before");
    expect(text).toContain("after");
    expect(text).not.toContain("color");
    expect(text).not.toContain("alert");
    expect(text).not.toContain("hidden");
  });

  test("keeps code block text", () => {
    const text = extractPlainText('```js\nreturn "a" < 1;\n```\n');
    expect(text).toContain('return "a" < 1;');
  });
});
