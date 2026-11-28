// Text-quote anchoring (W3C Web Annotation TextQuoteSelector).
//
// A highlight is anchored to the *rendered plain text* of a document by the
// quoted text plus a small amount of surrounding context. This survives edits
// elsewhere in the file and disambiguates repeated phrases, without relying on
// fragile character offsets into the markdown source.
//
// This module is pure (no DOM / Node APIs) so it can be shared by the server
// (staleness checks) and the client bundle (painting highlights).

export type Anchor = {
  exact: string;
  prefix: string;
  suffix: string;
};

export type ResolvedRange = {
  start: number;
  end: number;
};

// Amount of surrounding context captured on each side of a selection.
export const CONTEXT_LENGTH = 32;

// Pure function: length of the longest common suffix of `a` and `b`.
const commonSuffixLength = (a: string, b: string): number => {
  const max = Math.min(a.length, b.length);
  let count = 0;
  while (count < max && a.at(-1 - count) === b.at(-1 - count)) {
    count += 1;
  }
  return count;
};

// Pure function: length of the longest common prefix of `a` and `b`.
const commonPrefixLength = (a: string, b: string): number => {
  const max = Math.min(a.length, b.length);
  let count = 0;
  while (count < max && a[count] === b[count]) {
    count += 1;
  }
  return count;
};

// Pure function: build an anchor for the range [start, end) within `text`.
export const buildAnchor = (text: string, start: number, end: number): Anchor => ({
  exact: text.slice(start, end),
  prefix: text.slice(Math.max(0, start - CONTEXT_LENGTH), start),
  suffix: text.slice(end, end + CONTEXT_LENGTH),
});

// Pure function: find every start index of `needle` in `haystack`.
const allIndicesOf = (haystack: string, needle: string): number[] => {
  const indices: number[] = [];
  let from = haystack.indexOf(needle);
  while (from !== -1) {
    indices.push(from);
    from = haystack.indexOf(needle, from + 1);
  }
  return indices;
};

const WHITESPACE_CHAR_REGEX = /\s/;
const WHITESPACE_RUN_REGEX = /\s+/g;

// Text with every whitespace run collapsed to one space, plus the index in the
// original text that each collapsed character came from.
type CollapsedText = {
  text: string;
  offsets: number[];
};

// Pure function: collapse every whitespace run in `value` to a single space.
const collapseWhitespace = (value: string): string => value.replace(WHITESPACE_RUN_REGEX, " ");

// Pure function: collapse whitespace while tracking original offsets.
const collapseWithOffsets = (source: string): CollapsedText => {
  const chars: string[] = [];
  const offsets: number[] = [];
  let inWhitespace = false;

  for (let index = 0; index < source.length; index += 1) {
    const char = source[index] as string;
    const isWhitespace = WHITESPACE_CHAR_REGEX.test(char);
    if (!(isWhitespace && inWhitespace)) {
      chars.push(isWhitespace ? " " : char);
      offsets.push(index);
    }
    inWhitespace = isWhitespace;
  }

  return { text: chars.join(""), offsets };
};

// Single-entry cache: a page resolves many anchors against the same text.
let lastCollapsed: { source: string; collapsed: CollapsedText } | null = null;

// Pure function (memoized): collapsed form of `source`.
const getCollapsedText = (source: string): CollapsedText => {
  if (lastCollapsed?.source !== source) {
    lastCollapsed = { source, collapsed: collapseWithOffsets(source) };
  }
  return lastCollapsed.collapsed;
};

// Pure function: resolve an anchor against `text`, returning the best-matching
// range (in offsets of `text`) or null when the quoted text no longer exists
// (i.e. the highlight is stale). Repeated occurrences are disambiguated by
// surrounding context.
//
// Matching ignores whitespace differences (runs of spaces / newlines compare
// equal to a single space), so re-wrapping a paragraph does not orphan a
// highlight, and the server's approximation of the rendered text agrees with
// the browser's.
export const resolveAnchor = (text: string, anchor: Anchor): ResolvedRange | null => {
  const exact = collapseWhitespace(anchor.exact).trim();
  if (!exact) {
    return null;
  }

  const collapsed = getCollapsedText(text);
  const positions = allIndicesOf(collapsed.text, exact);
  if (positions.length === 0) {
    return null;
  }

  // Map a match in the collapsed text back to offsets in the original text.
  // `exact` is trimmed, so its first and last characters are not whitespace
  // and each maps to exactly one original character.
  const toRange = (position: number): ResolvedRange => ({
    start: collapsed.offsets[position] as number,
    end: (collapsed.offsets[position + exact.length - 1] as number) + 1,
  });

  if (positions.length === 1) {
    return toRange(positions[0] as number);
  }

  // Multiple matches: pick the one whose surrounding text best matches the
  // stored prefix/suffix context. Whitespace at the junction with the quote is
  // ignored on both sides (hence the one extra character sliced, then trimmed).
  const prefix = collapseWhitespace(anchor.prefix).trimEnd();
  const suffix = collapseWhitespace(anchor.suffix).trimStart();
  let bestPosition = positions[0] as number;
  let bestScore = -1;
  for (const position of positions) {
    const matchEnd = position + exact.length;
    const before = collapsed.text
      .slice(Math.max(0, position - prefix.length - 1), position)
      .trimEnd();
    const after = collapsed.text.slice(matchEnd, matchEnd + suffix.length + 1).trimStart();
    const score = commonSuffixLength(before, prefix) + commonPrefixLength(after, suffix);
    if (score > bestScore) {
      bestScore = score;
      bestPosition = position;
    }
  }

  return toRange(bestPosition);
};
