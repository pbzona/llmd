# Highlight System Implementation

## Design philosophy

Highlights are anchored with a **text-quote selector** (W3C Web Annotation
model) resolved against the document's **rendered plain text**:

- Store the quoted text (`exact`) plus a short `prefix`/`suffix` of surrounding
  context — never character offsets into the markdown source.
- Resolve anchors against the rendered text, on the client, against the live
  DOM, **after** the page renders.
- Serve clean HTML; the server never injects `<mark>` into markdown source.
- Fail gracefully: if the quoted text no longer exists, the highlight is shown
  as stale (never auto-deleted, never re-anchored to unrelated text).

This avoids the failure modes of the previous source-offset design (offset
drift on edits, `<mark>` corruption inside code fences / headings / the TOC,
and ambiguous re-anchoring).

## Modules

- `src/anchor.ts` — pure, shared resolver. `buildAnchor(text, start, end)`
  produces `{ exact, prefix, suffix }`; `resolveAnchor(text, anchor)` returns a
  `{ start, end }` range or `null`. Used by both the server and the client
  bundle so resolution is identical in both.
- `src/highlights.ts` — SQLite storage and the schema migration.
- `src/routes/highlights.ts` — HTTP API (create / read / update note / delete).
- `src/client/highlight-renderer.ts` — canonical-text extraction from the
  `.markdown-body` DOM, selection → canonical offsets, and painting (splitting
  text nodes and wrapping the matched ranges in `<mark>`).
- `src/client/highlights.ts` — selection → anchor creation, fetch → paint, and
  the create / details popups.
- `src/client/highlights-summary.ts` — the per-document summary box.
- `src/markdown.ts` (`extractPlainText`) — the server's DOM-free approximation
  of the canonical text, used only for the stale flag on the highlights page.

## Canonical text

The canonical text is the concatenation, in document order, of every text node
under `.markdown-body`, **excluding** text that is not document content:
`<script>` / `<style>` bodies from raw HTML, and UI that llmd injects into the
rendered markdown (`.copy-button`). Anything added to the rendered markdown by
client code must be added to that exclusion list (`NON_DOCUMENT_SELECTOR`), or
its text ends up inside anchors.

Selections are converted to canonical offsets through the same text-node map
used for painting (never `Range.toString()`), so both sides always agree.

## Lifecycle

### Create

```
User selects text within .markdown-body
        ↓
Client computes canonical offsets of the selection (Range → text length)
        ↓
buildAnchor(canonicalText, start, end) → { exact, prefix, suffix }
        ↓
POST /api/highlights { resourcePath, exact, prefix, suffix, notes }
        ↓
Server validates and stores the anchor (no source scanning, no offsets)
        ↓
Client re-fetches the file's highlights and repaints in place (no reload)
```

The selection is clamped to `.markdown-body` and trimmed of surrounding
whitespace before the anchor is built. The server creates the file's
`resources` row on demand, so highlighting does not depend on the startup scan
or a prior view event.

### Render

```
GET /view/... → clean HTML (no server-side marks), wrapped in .markdown-body
        ↓
Client fetches the file's anchors
        ↓
For each anchor: resolveAnchor(renderedText, anchor)
        ↓
Resolved ranges are painted as <mark> elements, longest first
Unresolved anchors are reported as stale (shown in the summary / highlights page)
```

Painting only splits text nodes, so canonical offsets never move while marks
are added. Overlapping highlights therefore need no special casing: a later
(shorter) range simply wraps the text nodes inside an earlier mark, producing
nested `<mark>` elements with the shorter highlight innermost (and so the one
that receives clicks). Whitespace-only text nodes with no layout box — the
newlines between block elements — are skipped, so a `<mark>` is never inserted
directly under a `<ul>`, `<table>`, etc.

`/view/<file>#highlight-<id>` scrolls to a highlight once painting is done; the
highlights page links to it.

### Resolution

`resolveAnchor`:

1. Collapse every whitespace run to a single space in both the text and the
   anchor (keeping a map back to original offsets), and trim `exact`.
2. Find every occurrence of `exact` in the text.
3. None → `null` (stale).
4. Exactly one → that range.
5. Several → score each by how much of the stored `prefix`/`suffix` matches the
   surrounding text, and pick the best. This disambiguates duplicates and
   survives edits elsewhere in the file.

Whitespace-insensitive matching means a re-wrapped paragraph still resolves,
and it absorbs the whitespace differences between the browser's text and the
server's approximation of it. The returned range is in offsets of the original
(uncollapsed) text. Stored anchors are kept verbatim.

## Schema

```sql
CREATE TABLE highlights (
  id          TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  exact       TEXT NOT NULL,
  prefix      TEXT NOT NULL DEFAULT '',
  suffix      TEXT NOT NULL DEFAULT '',
  notes       TEXT,
  created_at  INTEGER NOT NULL,
  FOREIGN KEY (resource_id) REFERENCES resources(id) ON DELETE CASCADE
);
```

Migrations are tracked in a `schema_version` table. Moving to the anchor model
bumped the version; the migration drops any legacy offset-based `highlights`
table and recreates it (highlight data is treated as disposable across the
rewrite).

## Notes and future work

- Anchors resolve against relative-path-keyed rendered text but resources are
  still keyed by absolute path, so moving/renaming a file orphans its
  highlights. Keying resources by relative path + content hash is a possible
  future improvement.
- Highlights are single-file; there are no categories or colors yet.
- Only a highlight's note can be updated; changing what is highlighted means
  deleting it and creating a new one.
- The server-side text approximation decodes numeric entities and a table of
  named ones (all of Latin-1 plus common typographic punctuation and arrows);
  a named entity outside that table inside a highlight makes the highlights
  page report it stale even though the client paints it.
