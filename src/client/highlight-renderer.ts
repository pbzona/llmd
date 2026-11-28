// Client-side highlight painting and navigation.
//
// Highlights are stored as text-quote anchors (see ../anchor). On each page
// load the client resolves them against the rendered document text and wraps
// the matching ranges in <mark> elements. Nothing is persisted here.

import { type Anchor, resolveAnchor } from "../anchor";

export type PaintableHighlight = Anchor & { id: string };

export type PaintResult = {
  // Highlights whose quoted text could not be found in the document.
  staleIds: Set<string>;
};

// A selection expressed in canonical-text coordinates.
export type CanonicalSelection = {
  text: string;
  start: number;
  end: number;
};

type TextSpan = { node: Text; start: number; end: number };

const ANNOTATION_ROOT_SELECTOR = ".markdown-body";
const MARK_SELECTOR = "mark.llmd-highlight";
// Text that is not part of the document: raw-HTML script/style content, and UI
// that llmd itself injects into the rendered markdown (code copy buttons).
const NON_DOCUMENT_SELECTOR = "script, style, .copy-button";
const FLASH_DURATION_MS = 1000;
const WHITESPACE_REGEX = /\s/;

// The element whose text highlights are anchored against.
export const getAnnotationRoot = (): HTMLElement | null =>
  document.querySelector(ANNOTATION_ROOT_SELECTOR);

const isDocumentText = (node: Node): boolean => !node.parentElement?.closest(NON_DOCUMENT_SELECTOR);

// Walk every document text node under `root`, building the canonical text and
// a map of each text node to its [start, end) offset within that text.
const buildTextMap = (root: Element): { text: string; spans: TextSpan[] } => {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (candidate) =>
      isDocumentText(candidate) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT,
  });
  const spans: TextSpan[] = [];
  const parts: string[] = [];
  let length = 0;

  let node = walker.nextNode();
  while (node) {
    const value = node.textContent ?? "";
    spans.push({ node: node as Text, start: length, end: length + value.length });
    parts.push(value);
    length += value.length;
    node = walker.nextNode();
  }

  return { text: parts.join(""), spans };
};

// Canonical offset of a DOM boundary point (node + offset within it). Points
// outside the root clamp to the start/end of the canonical text.
const boundaryOffset = (spans: TextSpan[], node: Node, offset: number): number => {
  const own = spans.find((span) => span.node === node);
  if (own) {
    return own.start + Math.min(offset, own.end - own.start);
  }

  // Element (or non-document text) boundary: every mapped text node that
  // starts before the point lies entirely before it.
  const point = document.createRange();
  point.setStart(node, offset);
  point.collapse(true);

  let total = 0;
  for (const span of spans) {
    if (point.comparePoint(span.node, 0) >= 0) {
      break;
    }
    total = span.end;
  }
  return total;
};

// Convert a DOM range to canonical-text offsets, clamped to the root and
// trimmed of surrounding whitespace. Returns null when no document text is
// selected.
export const getCanonicalSelection = (root: Element, range: Range): CanonicalSelection | null => {
  if (!range.intersectsNode(root)) {
    return null;
  }

  const { text, spans } = buildTextMap(root);
  let start = boundaryOffset(spans, range.startContainer, range.startOffset);
  let end = boundaryOffset(spans, range.endContainer, range.endOffset);

  while (start < end && WHITESPACE_REGEX.test(text[start] as string)) {
    start += 1;
  }
  while (end > start && WHITESPACE_REGEX.test(text[end - 1] as string)) {
    end -= 1;
  }

  return start < end ? { text, start, end } : null;
};

// Remove existing highlight marks (including nested ones), restoring the
// original text nodes.
const removeExistingHighlights = (root: Element): void => {
  for (const mark of Array.from(root.querySelectorAll(MARK_SELECTOR))) {
    mark.replaceWith(...Array.from(mark.childNodes));
  }
  root.normalize();
};

// Whitespace between block elements (e.g. the newline between two <li>) is in
// the canonical text but has no layout box. Wrapping it would put a <mark>
// where only block/list/table children are valid, for no visible effect.
const isUnrenderedWhitespace = (node: Text): boolean => {
  if ((node.textContent ?? "").trim()) {
    return false;
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  return range.getClientRects().length === 0;
};

// Wrap [localStart, localEnd) of a single text node in a <mark>.
const wrapTextNode = (span: TextSpan, localStart: number, localEnd: number, id: string): void => {
  const value = span.node.textContent ?? "";
  const middle = value.slice(localStart, localEnd);
  const parent = span.node.parentNode;
  if (!(parent && middle) || isUnrenderedWhitespace(span.node)) {
    return;
  }

  const before = value.slice(0, localStart);
  const after = value.slice(localEnd);

  const mark = document.createElement("mark");
  mark.className = "llmd-highlight";
  mark.dataset.highlightId = id;
  mark.textContent = middle;

  const fragment = document.createDocumentFragment();
  if (before) {
    fragment.appendChild(document.createTextNode(before));
  }
  fragment.appendChild(mark);
  if (after) {
    fragment.appendChild(document.createTextNode(after));
  }
  parent.replaceChild(fragment, span.node);
};

// Wrap a resolved [start, end) range, splitting across intersecting text nodes.
const applyRange = (spans: TextSpan[], start: number, end: number, id: string): void => {
  for (const span of spans) {
    if (span.start < end && span.end > start) {
      wrapTextNode(span, Math.max(0, start - span.start), Math.min(span.end, end) - span.start, id);
    }
  }
};

// Resolve and paint highlights into the annotation root.
export const paintHighlights = (root: Element, highlights: PaintableHighlight[]): PaintResult => {
  removeExistingHighlights(root);

  const canonical = buildTextMap(root).text;
  const staleIds = new Set<string>();

  const resolved: Array<{ id: string; start: number; end: number }> = [];
  for (const highlight of highlights) {
    const range = resolveAnchor(canonical, highlight);
    if (range) {
      resolved.push({ id: highlight.id, start: range.start, end: range.end });
    } else {
      staleIds.add(highlight.id);
    }
  }

  // Paint longest first. Wrapping only splits text nodes (canonical offsets
  // never move), and an overlapping highlight nests its <mark> inside the
  // earlier one - so the shorter highlight ends up innermost and clickable.
  resolved.sort((a, b) => b.end - b.start - (a.end - a.start));
  for (const range of resolved) {
    applyRange(buildTextMap(root).spans, range.start, range.end, range.id);
  }

  return { staleIds };
};

// Scroll to a painted highlight by id. Returns true if it was found.
export const scrollToHighlight = (
  highlightId: string,
  behavior: ScrollBehavior = "smooth"
): boolean => {
  const marks = Array.from(document.querySelectorAll<HTMLElement>(MARK_SELECTOR)).filter(
    (mark) => mark.dataset.highlightId === highlightId
  );

  const firstMark = marks[0];
  if (!firstMark) {
    return false;
  }

  firstMark.scrollIntoView({ behavior, block: "center" });
  for (const mark of marks) {
    mark.classList.add("highlight-flash");
    setTimeout(() => mark.classList.remove("highlight-flash"), FLASH_DURATION_MS);
  }
  return true;
};
