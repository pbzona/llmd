// Markdown parsing and rendering (functional style)

import { posix } from "node:path";
import { Marked, type Token } from "marked";
import { escapeAttr, escapeHtml } from "./escape";
import { highlightCode } from "./highlighter";

// Slug construction regexes (top-level for performance)
const MD_LINK_REGEX = /\[([^\]]+)\]\([^)]*\)/g;
const HTML_TAG_REGEX = /<[^>]+>/g;
const MD_MARKER_REGEX = /[`*_~]/g;
const NON_SLUG_REGEX = /[^\w\s-]/g;
const WHITESPACE_REGEX = /\s+/g;

// Pure function: slugify heading text into a stable anchor id.
// Strips markdown links/emphasis and any rendered HTML tags so that the id
// computed from markdown source (TOC) matches the id computed from rendered
// HTML (heading element).
const slugifyHeading = (text: string): string =>
  text
    .replace(MD_LINK_REGEX, "$1")
    .replace(HTML_TAG_REGEX, "")
    .replace(MD_MARKER_REGEX, "")
    .toLowerCase()
    .replace(NON_SLUG_REGEX, "")
    .trim()
    .replace(WHITESPACE_REGEX, "-");

// Pure function: disambiguate duplicate slugs in document order (foo, foo-1, ...)
const makeUniqueSlug = (slug: string, seen: Map<string, number>): string => {
  const count = seen.get(slug) ?? 0;
  seen.set(slug, count + 1);
  return count === 0 ? slug : `${slug}-${count}`;
};

// Pure helper: walk marked lexer tokens in document order to collect headings.
const collectHeadingTokens = (
  tokens: Token[],
  headings: Array<{ level: number; text: string; id: string }>,
  seenSlugs: Map<string, number>
): void => {
  for (const token of tokens) {
    if (token.type === "heading") {
      const text = token.text.trim();
      const id = makeUniqueSlug(slugifyHeading(text), seenSlugs);
      headings.push({ level: token.depth, text, id });
      continue;
    }

    if (token.type === "list") {
      for (const item of token.items) {
        if (item.tokens) {
          collectHeadingTokens(item.tokens, headings, seenSlugs);
        }
      }
      continue;
    }

    if ("tokens" in token && Array.isArray(token.tokens)) {
      collectHeadingTokens(token.tokens, headings, seenSlugs);
    }
  }
};

// Pure function: extract headings from markdown for TOC using marked's lexer
// so fenced/indented code blocks, setext headings, and nested blocks match
// rendered output 1-to-1.
export const extractHeadings = (
  markdown: string
): Array<{ level: number; text: string; id: string }> => {
  const parser = new Marked({ gfm: true, breaks: false });
  const tokens = parser.lexer(markdown);
  const headings: Array<{ level: number; text: string; id: string }> = [];
  collectHeadingTokens(tokens, headings, new Map<string, number>());
  return headings;
};

const ABSOLUTE_URL_REGEX = /^(?:[a-z][a-z0-9+.-]*:)?\/\//i;
const LEADING_DOT_SLASH_REGEX = /^\.\//;

// Pure function: rewrite a relative `.md` link href to a `/view/` URL,
// resolving relative to `currentPath`'s directory when provided.
const rewriteMarkdownHref = (href: string, currentPath?: string): string => {
  const hashIndex = href.indexOf("#");
  const target = hashIndex === -1 ? href : href.slice(0, hashIndex);
  const fragment = hashIndex === -1 ? "" : href.slice(hashIndex);

  if (
    !target ||
    ABSOLUTE_URL_REGEX.test(target) ||
    target.startsWith("/") ||
    !target.endsWith(".md")
  ) {
    return href;
  }

  const baseDir = currentPath ? posix.dirname(currentPath) : "";
  const combined = baseDir && baseDir !== "." ? `${baseDir}/${target}` : target;
  const normalized = posix.normalize(combined).replace(LEADING_DOT_SLASH_REGEX, "");

  if (normalized === ".." || normalized.startsWith("../")) {
    return href;
  }

  return `/view/${normalized}${fragment}`;
};

// Pure function: render markdown to HTML, rewriting relative `.md` link tokens
// (without touching code blocks or inline code).
export const renderMarkdown = (markdown: string, currentPath?: string): string => {
  const parser = new Marked({
    gfm: true,
    breaks: false,
    walkTokens: (token) => {
      if (token.type === "link" && typeof token.href === "string") {
        token.href = rewriteMarkdownHref(token.href, currentPath);
      }
    },
  });
  return parser.parse(markdown) as string;
};

// The HTML named entities for U+00A0..U+00FF, in code point order (accented
// letters and common symbols).
const LATIN1_ENTITY_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr " +
  "deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest " +
  "Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml " +
  "Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times " +
  "Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig " +
  "ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde " +
  "ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml";
const LATIN1_FIRST_CODE_POINT = 0xa0;

// Pure function: map each Latin-1 entity name to its character.
const buildLatin1Entities = (): Record<string, string> => {
  const entities: Record<string, string> = {};
  for (const [index, name] of LATIN1_ENTITY_NAMES.split(" ").entries()) {
    entities[name] = String.fromCodePoint(LATIN1_FIRST_CODE_POINT + index);
  }
  return entities;
};

// Named entities decoded when extracting plain text. marked only emits the
// first five itself; the rest are ones authors write by hand in markdown,
// which a browser decodes when rendering: all of Latin-1, plus common
// typographic punctuation and arrows. Entity names are case-sensitive.
const NAMED_ENTITIES: Record<string, string> = {
  ...buildLatin1Entities(),
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  trade: "\u2122",
  bull: "\u2022",
  hellip: "\u2026",
  ndash: "\u2013",
  mdash: "\u2014",
  lsquo: "\u2018",
  rsquo: "\u2019",
  ldquo: "\u201c",
  rdquo: "\u201d",
  larr: "\u2190",
  uarr: "\u2191",
  rarr: "\u2192",
  darr: "\u2193",
  harr: "\u2194",
};

const HTML_ENTITY_REGEX = /&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi;
const HEX_RADIX = 16;
const DECIMAL_RADIX = 10;

// Pure function: decode one entity body (without `&` / `;`), or null when it
// is not a recognized entity.
const decodeEntity = (body: string): string | null => {
  if (!body.startsWith("#")) {
    return NAMED_ENTITIES[body] ?? null;
  }
  const isHex = body[1]?.toLowerCase() === "x";
  const codePoint = isHex
    ? Number.parseInt(body.slice(2), HEX_RADIX)
    : Number.parseInt(body.slice(1), DECIMAL_RADIX);
  try {
    return String.fromCodePoint(codePoint);
  } catch {
    return null; // Out-of-range code point
  }
};

// Pure function: decode HTML entities (numeric + common named) in one pass, so
// an escaped entity such as `&amp;lt;` decodes to `&lt;` rather than `<`.
// Unrecognized entities are left as written.
const decodeHtmlEntities = (html: string): string =>
  html.replace(HTML_ENTITY_REGEX, (match, body: string) => decodeEntity(body) ?? match);

// Non-text content a browser never exposes as selectable document text.
const NON_TEXT_BLOCK_REGEX = /<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->/gi;
const HTML_TAG_STRIP_REGEX = /<[^>]+>/g;

// Pure function: extract the rendered plain text of a markdown document.
// This approximates the text content of the rendered `.markdown-body` element
// and is the coordinate space that highlight anchors resolve against. It is
// used server-side (where there is no DOM) to flag stale highlights; anchor
// resolution ignores whitespace differences, so only the words need to agree.
export const extractPlainText = (markdown: string): string => {
  const html = renderMarkdown(markdown);
  return decodeHtmlEntities(
    html.replace(NON_TEXT_BLOCK_REGEX, "").replace(HTML_TAG_STRIP_REGEX, "")
  );
};

const INLINE_CODE_SPLIT_REGEX = /(`[^`]+`)/g;

// Pure function: HTML-escape heading text while converting inline backtick code to <code> tags.
const renderInlineCode = (text: string): string =>
  text
    .split(INLINE_CODE_SPLIT_REGEX)
    .map((part) => {
      if (part.startsWith("`") && part.endsWith("`") && part.length >= 2) {
        return `<code>${escapeHtml(part.slice(1, -1))}</code>`;
      }
      return escapeHtml(part);
    })
    .join("");

// Pure function: generate table of contents HTML from headings
export const generateTOC = (
  headings: Array<{ level: number; text: string; id: string }>
): string => {
  if (headings.length === 0) {
    return "";
  }

  const items = headings
    .map(
      (h) =>
        `<li class="toc-level-${h.level}"><a href="#${escapeAttr(h.id)}">${renderInlineCode(h.text)}</a></li>`
    )
    .join("\n");

  return `<nav class="toc collapsed"><h3>Contents</h3><ul>${items}</ul></nav>`;
};

// Heading element regex (marked emits <hN>...</hN> with no attributes)
const HEADING_ELEMENT_REGEX = /<h([1-6])>([\s\S]+?)<\/h\1>/g;

// Pure function: add IDs to headings in HTML.
// When `ids` is supplied (from extractHeadings) it is consumed in document
// order so the anchors match the TOC exactly; otherwise ids are derived here.
export const addHeadingIds = (html: string, ids?: string[]): string => {
  const seenSlugs = new Map<string, number>();
  let index = 0;

  return html.replace(HEADING_ELEMENT_REGEX, (_match, level, text) => {
    const id = ids
      ? (ids[index] ?? slugifyHeading(text))
      : makeUniqueSlug(slugifyHeading(text), seenSlugs);
    index += 1;
    return `<h${level} id="${escapeAttr(id)}">${text}</h${level}>`;
  });
};

// Code block regex for syntax highlighting (allows languages like c++, c#, objective-c, shell-session)
const CODE_BLOCK_REGEX = /<pre><code(?:\s+class="language-([^"]+)")?>([\s\S]*?)<\/code><\/pre>/g;

// Pure function: decode HTML entities produced by marked inside code blocks.
// `&amp;` is decoded last so escaped entities (e.g. `&amp;quot;`) survive.
const decodeCodeEntities = (code: string): string =>
  code
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");

// Function: apply syntax highlighting to code blocks in HTML using exact match offsets
const applySyntaxHighlighting = async (html: string, codeTheme?: string): Promise<string> => {
  const matches = Array.from(html.matchAll(CODE_BLOCK_REGEX));
  if (matches.length === 0) {
    return html;
  }

  const parts: string[] = [];
  let cursor = 0;

  for (const match of matches) {
    const fullMatch = match[0];
    const lang = match[1];
    const code = match[2];
    const matchIndex = match.index ?? 0;

    parts.push(html.slice(cursor, matchIndex));
    cursor = matchIndex + fullMatch.length;

    if (!code) {
      parts.push(fullMatch);
      continue;
    }

    const decodedCode = decodeCodeEntities(code);
    const highlighted = await highlightCode(decodedCode, lang, codeTheme);
    parts.push(highlighted);
  }

  parts.push(html.slice(cursor));
  return parts.join("");
};

// Combined function: full markdown processing pipeline
export const processMarkdown = async (
  markdown: string,
  codeTheme?: string,
  currentPath?: string
): Promise<{ html: string; toc: string }> => {
  const headings = extractHeadings(markdown);
  const rawHtml = renderMarkdown(markdown, currentPath);
  const htmlWithIds = addHeadingIds(
    rawHtml,
    headings.map((h) => h.id)
  );
  const htmlWithHighlighting = await applySyntaxHighlighting(htmlWithIds, codeTheme);
  const toc = generateTOC(headings);

  return { html: htmlWithHighlighting, toc };
};
