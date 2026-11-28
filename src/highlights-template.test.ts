import { describe, expect, test } from "bun:test";
import { generateHighlightsPage, type HighlightView } from "./highlights-template";
import type { Config } from "./types";

const config: Config = {
  directory: "/srv/docs",
  port: 0,
  theme: "dark",
  open: false,
  watch: false,
  treeDepth: 5,
};

const view = (overrides: Partial<HighlightView>): HighlightView => ({
  id: "abc-123",
  resourcePath: "/srv/docs/guide.md",
  exact: "quoted text",
  isStale: false,
  notes: null,
  createdAt: 0,
  ...overrides,
});

const render = (highlights: HighlightView[]): string =>
  generateHighlightsPage({ config, files: [], highlights });

describe("generateHighlightsPage", () => {
  test("links a highlight to its position in the document", () => {
    expect(render([view({})])).toContain('href="/view/guide.md#highlight-abc-123"');
  });

  test("links are relative to the served root and percent-encoded", () => {
    const html = render([view({ resourcePath: "/srv/docs/sub dir/my notes.md" })]);
    expect(html).toContain('href="/view/sub%20dir/my%20notes.md#highlight-abc-123"');
  });

  test("a stale highlight links to the file without a fragment and is flagged", () => {
    const html = render([view({ isStale: true })]);
    expect(html).toContain('href="/view/guide.md"');
    expect(html).toContain("highlight-card-stale");
  });

  test("escapes highlight text and notes", () => {
    const html = render([view({ exact: "<script>x</script>", notes: "<b>n</b>" })]);
    expect(html).not.toContain("<script>x</script>");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;n&lt;/b&gt;");
  });

  test("renders an empty state", () => {
    expect(render([])).toContain("No highlights found");
  });
});
