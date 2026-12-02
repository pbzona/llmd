import { describe, expect, test } from "bun:test";
import { generateAnalyticsPage } from "./analytics-template";
import { baseLayout, generateIndexPage } from "./template";
import type { Config } from "./types";

const DESIGN_CASES = [
  { theme: "vesper", design: "technical", contentWidth: "920px" },
  { theme: "folio", design: "editorial", contentWidth: "700px" },
  { theme: "ember", design: "cozy", contentWidth: "780px" },
] as const;

const renderTheme = (theme: string): string =>
  baseLayout({
    content: "<p>Theme preview</p>",
    title: "Preview",
    theme,
    files: [],
  });

describe("theme visual designs", () => {
  for (const { theme, design, contentWidth } of DESIGN_CASES) {
    test(`renders the ${design} design for ${theme}`, () => {
      const html = renderTheme(theme);

      expect(html).toContain(`data-design="${design}"`);
      expect(html).toContain(`body[data-design="${design}"]`);
      expect(html).toContain(`max-width: ${contentWidth}`);
    });
  }

  test("keeps legacy themes on the original design", () => {
    const html = renderTheme("dark");

    expect(html).not.toContain("data-design=");
    expect(html).not.toContain('body[data-design="technical"]');
    expect(html).not.toContain('body[data-design="editorial"]');
    expect(html).not.toContain('body[data-design="cozy"]');
  });

  test("uses light link contrast on all dark themes on index page", () => {
    const config: Config = {
      directory: "/tmp/docs",
      port: 0,
      theme: "nord",
      open: false,
      watch: false,
      treeDepth: 5,
    };
    const html = generateIndexPage(
      [{ path: "README.md", name: "README.md", depth: 0, sizeBytes: 10 }],
      config
    );
    expect(html).toContain("color: #a0a0a0");
  });

  test("analytics page escapes directory and formats UTC dates without timezone shift", () => {
    const config: Config = {
      directory: "/tmp/docs",
      port: 0,
      theme: "dark",
      open: false,
      watch: false,
      treeDepth: 5,
    };
    const html = generateAnalyticsPage({
      config,
      files: [],
      clientScript: "",
      data: {
        currentDirectory: "/tmp/<img src=x onerror=alert(1)>",
        mostViewed: [],
        timeSeries: [{ date: "2026-12-02", count: 3 }],
        zeroViews: [],
        totalEvents: 3,
        totalResources: 1,
        totalViewedDocuments: 25,
        totalUnviewedDocuments: 60,
      },
    });

    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(html).toContain(">12/2<");
    expect(html).toContain(">25<");
    expect(html).toContain(">60<");
  });
});
