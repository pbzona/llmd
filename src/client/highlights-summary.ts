// Client-side highlights summary rendered on markdown pages.

import { getAnnotationRoot } from "./highlight-renderer";

export type SummaryHighlight = {
  id: string;
  exact: string;
  notes: string | null;
  createdAt: number;
  isStale: boolean;
};

// Called when a summary item is activated, with the item's element.
export type SummarySelectHandler = (highlightId: string, item: HTMLElement) => void;

const formatDate = (timestamp: number): string => {
  const date = new Date(timestamp);
  return date.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
};

const truncateText = (text: string, maxLength: number): string =>
  text.length > maxLength ? `${text.slice(0, maxLength)}...` : text;

// Build one summary list item using textContent (no HTML injection).
const buildSummaryItem = (h: SummaryHighlight, onSelect: SummarySelectHandler): HTMLLIElement => {
  const li = document.createElement("li");
  li.className = "highlight-summary-item";
  li.dataset.highlightId = h.id;
  const accent = h.isStale ? "var(--highlight-stale-bg)" : "var(--accent)";
  li.style.cssText = `margin: 8px 0; padding: 8px; background: var(--bg); border-radius: 4px; border-left: 3px solid ${accent}; cursor: pointer; transition: background 0.2s;`;
  li.addEventListener("mouseover", () => {
    li.style.background = "var(--hover)";
  });
  li.addEventListener("mouseout", () => {
    li.style.background = "var(--bg)";
  });
  li.addEventListener("click", () => onSelect(h.id, li));

  const preview = document.createElement("div");
  if (h.isStale) {
    preview.style.cssText = "text-decoration: line-through; opacity: 0.5;";
  }
  preview.textContent = truncateText(h.exact, 80);
  li.appendChild(preview);

  if (h.notes) {
    const note = document.createElement("div");
    note.style.cssText =
      "margin-top: 4px; padding: 6px; background: var(--sidebar-bg); border-radius: 3px; font-size: 11px; opacity: 0.8;";
    note.textContent = `Note: ${truncateText(h.notes, 60)}`;
    li.appendChild(note);
  }

  const meta = document.createElement("div");
  meta.style.cssText = "opacity: 0.5; font-size: 12px; margin-top: 4px;";
  meta.textContent = h.isStale
    ? `${formatDate(h.createdAt)} (stale: text no longer in this document)`
    : formatDate(h.createdAt);
  li.appendChild(meta);

  return li;
};

// Render (or re-render) the highlights summary box above the document body.
export const renderHighlightsSummary = (
  highlights: SummaryHighlight[],
  onSelect: SummarySelectHandler
): void => {
  const root = getAnnotationRoot();
  if (!root) {
    return;
  }

  // Remove any previous summary so repeated renders don't stack.
  root.parentElement?.querySelector(".highlights-summary")?.remove();

  if (highlights.length === 0) {
    return;
  }

  const summary = document.createElement("div");
  summary.className = "highlights-summary";

  const box = document.createElement("div");
  box.style.cssText =
    "background: var(--code-bg); border: 1px solid var(--border); border-radius: 8px; padding: 16px 20px; margin: 24px 0;";

  const heading = document.createElement("h3");
  heading.style.cssText =
    "font-size: 0.875rem; margin: 0 0 12px 0; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 700; opacity: 0.8;";
  heading.textContent = `Highlights (${highlights.length})`;
  box.appendChild(heading);

  const list = document.createElement("ul");
  list.style.cssText = "list-style: none; padding: 0; margin: 0; font-size: 14px;";
  for (const h of highlights) {
    list.appendChild(buildSummaryItem(h, onSelect));
  }
  box.appendChild(list);

  const footer = document.createElement("div");
  footer.style.cssText =
    "margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border);";
  const link = document.createElement("a");
  link.href = "/highlights";
  link.style.cssText =
    "color: var(--accent); text-decoration: none; font-size: 13px; font-weight: 500;";
  link.textContent = "View all highlights";
  footer.appendChild(link);
  box.appendChild(footer);

  summary.appendChild(box);

  // Insert the summary just before the rendered document body.
  root.parentElement?.insertBefore(summary, root);
};
