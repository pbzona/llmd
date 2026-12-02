// Analytics page template generation

import { dirname, relative, resolve, sep } from "node:path";
import { escapeAttr, escapeHtml } from "./escape";
import { baseLayout } from "./template";
import type { AnalyticsData, Config, MarkdownFile } from "./types";

// Pure function: percent-encode a relative path for a /view/ URL
const encodePath = (path: string): string => path.split("/").map(encodeURIComponent).join("/");

// Pure function: compute the parent-path label shown under a document name
const parentLabel = (relativePath: string): string => {
  const parentPath = relativePath.slice(0, relativePath.lastIndexOf("/"));
  return parentPath ? `/${parentPath}` : "/";
};

// Pure function: compute a POSIX relative path if `docPath` is inside `servedRoot`,
// or null when the document belongs to another directory (e.g. in All History mode).
const relativeToServedRoot = (docPath: string, servedRoot: string): string | null => {
  const resolvedRoot = resolve(servedRoot);
  const resolvedDoc = resolve(docPath);
  const rel = relative(resolvedRoot, resolvedDoc);
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`)) {
    return null;
  }
  return rel.split(sep).join("/");
};

// Helper: format file size in bytes to human-readable kB
const formatFileSize = (bytes: number | null | undefined): string => {
  if (bytes === null || bytes === undefined) {
    return "—";
  }
  return `${(bytes / 1024).toFixed(1)} kB`;
};

// Pure function: format a YYYY-MM-DD UTC date string as M/D without timezone shift
const formatShortDate = (dateStr: string): string => {
  const parts = dateStr.split("-");
  if (parts.length === 3) {
    const month = Number.parseInt(parts[1] as string, 10);
    const day = Number.parseInt(parts[2] as string, 10);
    if (!(Number.isNaN(month) || Number.isNaN(day))) {
      return `${month}/${day}`;
    }
  }
  return escapeHtml(dateStr);
};

// Helper: generate bar chart SVG
const generateBarChart = (data: Array<{ date: string; count: number }>): string => {
  if (data.length === 0) {
    return '<p style="opacity: 0.6; text-align: center;">No data available</p>';
  }

  const maxCount = Math.max(...data.map((d) => d.count), 1);
  const barWidth = 40;
  const barGap = 8;
  const chartHeight = 200;
  const chartWidth = data.length * (barWidth + barGap) + barGap;

  const bars = data
    .map((d, i) => {
      const barHeight = (d.count / maxCount) * (chartHeight - 40);
      const x = i * (barWidth + barGap) + barGap;
      const y = chartHeight - barHeight - 20;
      const label = formatShortDate(d.date);

      return `
        <rect x="${x}" y="${y}" width="${barWidth}" height="${barHeight}" fill="var(--accent)" opacity="0.8" rx="2"/>
        <text x="${x + barWidth / 2}" y="${chartHeight - 5}" text-anchor="middle" fill="var(--fg)" opacity="0.6" font-size="11">${label}</text>
        <text x="${x + barWidth / 2}" y="${y - 5}" text-anchor="middle" fill="var(--fg)" opacity="0.8" font-size="12" font-weight="600">${d.count}</text>
      `;
    })
    .join("");

  return `
    <svg width="${chartWidth}" height="${chartHeight}" style="max-width: 100%; height: auto;">
      ${bars}
    </svg>
  `;
};

// Pure helper: render a document title (link if inside servedRoot, plain text otherwise)
const renderDocTitle = (
  doc: { path: string; name: string },
  servedRoot: string,
  extraStyle: string
): { titleHtml: string; subtitleHtml: string } => {
  const relPath = relativeToServedRoot(doc.path, servedRoot);
  if (relPath) {
    return {
      titleHtml: `<a href="/view/${escapeAttr(encodePath(relPath))}" style="color: var(--fg); text-decoration: none; font-size: 14px; ${extraStyle} display: block; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(doc.path)}">
                      ${escapeHtml(doc.name)}
                    </a>`,
      subtitleHtml: escapeHtml(parentLabel(relPath)),
    };
  }

  return {
    titleHtml: `<div style="color: var(--fg); font-size: 14px; ${extraStyle} white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(doc.path)}">
                    ${escapeHtml(doc.name)}
                  </div>`,
    subtitleHtml: escapeHtml(dirname(doc.path)),
  };
};

// Pure helper: render the Most Viewed Documents section
const renderMostViewedSection = (
  mostViewed: AnalyticsData["mostViewed"],
  servedRoot: string
): string => {
  if (mostViewed.length === 0) {
    return '<p style="opacity: 0.6; font-size: 14px;">No views recorded yet</p>';
  }

  const rows = mostViewed
    .map((doc, i) => {
      const { titleHtml, subtitleHtml } = renderDocTitle(doc, servedRoot, "");
      const border = i < mostViewed.length - 1 ? "1px solid var(--border)" : "none";
      const viewLabel = `${doc.views} view${doc.views === 1 ? "" : "s"}`;
      return `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 14px 20px; border-bottom: ${border};">
          <div style="display: flex; align-items: center; gap: 12px; min-width: 0; flex: 1;">
            <span style="opacity: 0.4; font-size: 13px; font-weight: 600; width: 24px; flex-shrink: 0;">${i + 1}</span>
            <div style="min-width: 0; flex: 1;">
              ${titleHtml}
              <div style="opacity: 0.5; font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(doc.path)}">
                ${subtitleHtml}
              </div>
            </div>
          </div>
          <div style="display: flex; flex-direction: column; align-items: flex-end; white-space: nowrap; margin-left: 16px;">
            <span style="opacity: 0.6; font-size: 13px; font-weight: 600;">${viewLabel}</span>
            <span style="opacity: 0.4; font-size: 11px; margin-top: 2px;">${formatFileSize(doc.sizeBytes)}</span>
          </div>
        </div>
      `;
    })
    .join("");

  return `<div style="background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; overflow: hidden;">${rows}</div>`;
};

// Pure helper: render the Zero View Documents section
const renderZeroViewsSection = (
  zeroViews: AnalyticsData["zeroViews"],
  unviewedCount: number,
  servedRoot: string
): string => {
  if (zeroViews.length === 0) {
    return "";
  }

  const displayed = zeroViews.slice(0, 20);
  const rows = displayed
    .map((doc, i) => {
      const { titleHtml, subtitleHtml } = renderDocTitle(doc, servedRoot, "opacity: 0.7;");
      const border = i < displayed.length - 1 ? "1px solid var(--border)" : "none";
      return `
        <div style="display: flex; justify-content: space-between; align-items: center; padding: 12px 20px; border-bottom: ${border};">
          <div style="min-width: 0; flex: 1;">
            ${titleHtml}
            <div style="opacity: 0.4; font-size: 11px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" title="${escapeAttr(doc.path)}">
              ${subtitleHtml}
            </div>
          </div>
          <span style="opacity: 0.4; font-size: 11px; white-space: nowrap; margin-left: 16px;">${formatFileSize(doc.sizeBytes)}</span>
        </div>
      `;
    })
    .join("");

  const overflow =
    unviewedCount > 20
      ? `<div style="padding: 12px 20px; opacity: 0.6; font-size: 13px;">...and ${unviewedCount - 20} more</div>`
      : "";

  return `
    <div>
      <h2 style="font-size: 1.25rem; font-weight: 600; margin-bottom: 16px;">Documents with Zero Views</h2>
      <div style="background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; overflow: hidden;">
        ${rows}
        ${overflow}
      </div>
    </div>
  `;
};

// Helper: generate analytics content
const generateAnalyticsContent = (
  data: AnalyticsData,
  servedRoot: string,
  showAllHistory: boolean
): string => {
  const displayDirectory = showAllHistory ? "All History" : data.currentDirectory || servedRoot;
  const viewedCount = data.totalViewedDocuments ?? data.mostViewed.length;
  const unviewedCount = data.totalUnviewedDocuments ?? data.zeroViews.length;
  const tabStyle = (active: boolean): string =>
    `padding: 12px 20px; text-decoration: none; border-bottom: 2px solid ${active ? "var(--accent)" : "transparent"}; color: ${active ? "var(--accent)" : "var(--fg)"}; cursor: pointer; font-size: 14px; font-weight: 600; opacity: ${active ? "1" : "0.6"}; transition: all 0.2s;`;

  return `
    <div style="padding: 40px; max-width: 1200px; margin: 0 auto;">
      <div style="margin-bottom: 32px;">
        <h1 style="font-size: 2rem; font-weight: 700; margin-bottom: 8px;">Analytics</h1>
        <p style="opacity: 0.6; font-size: 14px;">${escapeHtml(displayDirectory)}</p>
      </div>

      <!-- Tabs -->
      <div style="border-bottom: 1px solid var(--border); margin-bottom: 32px;">
        <div style="display: flex; gap: 0;">
          <a id="tab-current" href="/analytics" class="analytics-tab ${showAllHistory ? "" : "active"}" style="${tabStyle(!showAllHistory)}">
            Current Directory
          </a>
          <a id="tab-all" href="/analytics?all=true" class="analytics-tab ${showAllHistory ? "active" : ""}" style="${tabStyle(showAllHistory)}">
            All History
          </a>
        </div>
      </div>

      <!-- Stats Overview -->
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 16px; margin-bottom: 32px;">
        <div style="padding: 20px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px;">
          <div style="font-size: 24px; font-weight: 700; margin-bottom: 4px;">${data.totalEvents}</div>
          <div style="opacity: 0.6; font-size: 13px;">Total Events</div>
        </div>
        <div style="padding: 20px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px;">
          <div style="font-size: 24px; font-weight: 700; margin-bottom: 4px;">${data.totalResources}</div>
          <div style="opacity: 0.6; font-size: 13px;">Total Resources</div>
        </div>
        <div style="padding: 20px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px;">
          <div style="font-size: 24px; font-weight: 700; margin-bottom: 4px;">${viewedCount}</div>
          <div style="opacity: 0.6; font-size: 13px;">Viewed Documents</div>
        </div>
        <div style="padding: 20px; background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px;">
          <div style="font-size: 24px; font-weight: 700; margin-bottom: 4px;">${unviewedCount}</div>
          <div style="opacity: 0.6; font-size: 13px;">Unviewed Documents</div>
        </div>
      </div>

      <!-- Most Viewed Documents -->
      <div style="margin-bottom: 32px;">
        <h2 style="font-size: 1.25rem; font-weight: 600; margin-bottom: 16px;">Most Viewed Documents</h2>
        ${renderMostViewedSection(data.mostViewed, servedRoot)}
      </div>

      <!-- Activity Over Time -->
      <div style="margin-bottom: 32px;">
        <h2 style="font-size: 1.25rem; font-weight: 600; margin-bottom: 16px;">Activity Over Time (Last 7 Days)</h2>
        <div style="background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 24px; overflow-x: auto;">
          ${generateBarChart(data.timeSeries)}
        </div>
      </div>

      <!-- Zero View Documents -->
      ${renderZeroViewsSection(data.zeroViews, unviewedCount, servedRoot)}
    </div>
  `;
};

// Options for analytics page generation
type AnalyticsPageOptions = {
  data: AnalyticsData;
  config: Config;
  files: MarkdownFile[];
  clientScript: string;
  showAllHistory?: boolean;
};

// Public function: generate analytics page
export const generateAnalyticsPage = (options: AnalyticsPageOptions): string => {
  const { data, config, files, clientScript, showAllHistory = false } = options;

  const content = generateAnalyticsContent(data, config.directory, showAllHistory);

  return baseLayout({
    content,
    title: "Analytics",
    theme: config.theme,
    files,
    clientScript,
  });
};
