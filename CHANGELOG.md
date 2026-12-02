# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.7.3] - 2026-12-02

### Security

- Reject non-local / cross-origin WebSocket upgrade requests on `/_ws` and constrain watched file paths with `resolveSafePath`
- Restrict `/api/markdown/raw` to `.md` files and resolve symlinks in `resolveSafePath` so symlinks cannot escape the served root
- Escape untrusted directory parameters on `/analytics`, replace inline `onclick` tab handlers with links, and HTML-escape heading text in the table of contents
- Use `execFileSync` instead of shell interpolation when cloning/updating docs in `llmd docs`

### Fixed

- `llmd db cleanup` no longer cascade-deletes highlights attached to files without recent view events, and rejects negative `--days`
- Bare `llmd analytics` (and `export -h`, `archive show --help`) no longer misparses command names or flags as path arguments
- Analytics "All History" tab (`/analytics?all=true`) now queries all tracked history instead of falling back to the current directory
- Analytics directory queries no longer match sibling-prefix directories or treat `_`/`%` as SQL wildcards, overview cards show uncapped document counts, and bar chart dates no longer shift by local timezone
- Markdown link rewriting no longer mutates link syntax inside code blocks/inline code and resolves relative `.md` links against the current file's directory
- TOC heading extraction now uses `marked`'s lexer so nested code fences and setext headings stay in sync with rendered heading IDs
- Unsupported Shiki `codeTheme` values fall back cleanly to `github-dark` instead of failing every code block, non-word code fence languages (`c++`, `shell-session`) are highlighted, and concurrent Shiki initialization is deduplicated
- File watcher keys watches by full path and retries re-arming across atomic editor saves instead of leaving dead watchers
- Server handles malformed `Host` headers with `400`, rejects `startServer` cleanly on port conflicts, and buffers JSON request bodies as UTF-8 `Buffer` chunks
- Startup event scan guards against `eventService.close()` races, `collectParentDirs` stops at filesystem root, and `IGNORED_DIRECTORIES` matches the file scanner
- `validateConfig` rejects non-directory paths and missing initial `.md` files, `computeInitialUrl` percent-encodes initial file paths, and deleted saved custom themes fall back to `dark`
- Dark/light theme detection uses WCAG luminance (fixing 3-digit/8-digit hex and index page link contrast on non-`dark` dark themes)
- Client highlight popups mutually exclude each other, stay clamped inside the viewport, ignore drags originating inside note textareas, and guard malformed `#highlight-` hashes; sidebar resize uses `--sidebar-width` so mobile layout still applies
- `llmd archive show` now matches the 8-character resource ID prefixes printed by `llmd archive list`

### Changed

- Pinned Bun `1.4.5` in CI and release workflows

## [0.7.2] - 2026-11-27

### Fixed

- Overlapping highlights are now painted (nested, with the overlap drawn
  darker) instead of the later one silently never appearing
- Files with spaces or non-ASCII characters in their path can be highlighted
  again (the client sent the percent-encoded path, which matched no file)
- The code block **Copy** button text no longer leaks into highlight anchors,
  which made those highlights show as stale on the highlights page
- `#highlight-<id>` deep links now scroll to the highlight (they ran before
  highlights were painted), and the highlights page links to them
- Highlights page links are relative to the served root, so they still work
  when the page is scoped to a subdirectory
- A highlight spanning list items or table cells no longer inserts `<mark>`
  elements directly inside `<ul>` / `<table>`
- Creating a highlight no longer fails with "Resource not found" for files
  added after startup or before the startup scan finishes
- The highlights page no longer reports a highlight as stale because of
  hand-written entities such as `&mdash;`, `&nbsp;` or `&eacute;` in the source
- `llmd export` keeps every line of a multi-line highlight inside its blockquote
- Tests no longer write file backups into the real `~/.cache/llmd` archive

### Changed

- Anchor resolution ignores whitespace differences, so re-wrapping a paragraph
  no longer makes its highlights stale
- Creating or deleting a highlight repaints in place instead of reloading the
  page; failures are shown in the popup instead of only in the console
- The create popup is positioned next to the selection (it used to cover it),
  stays inside the viewport, and also appears for keyboard selections
- Selections are trimmed of surrounding whitespace and clamped to the document
- `POST /api/highlights` validates its body and returns `400` with a message
  for blank or oversized fields
- No highlight UI is offered when the tracking service is disabled

### Added

- Edit or remove a highlight's note from its popup in the document
  (`PATCH /api/highlights/:id`)
- Delete a highlight from its popup in the document (two-click confirm)
- Stale highlights in the summary box open the same popup, so they can be
  edited and deleted without leaving the document

## [0.7.1] - 2026-07-21

### Added

- Three new built-in themes with distinct visual systems:
  - `vesper` - Compact technical workspace with sharp surfaces and a wider
    reading column
  - `folio` - Print-inspired editorial layout with generous serif typography
  - `ember` - Relaxed low-light layout with rounded surfaces and warm depth
- Optional `technical`, `editorial`, and `cozy` design variants for custom
  themes
- Contrast and layout regression coverage for the new themes

### Fixed

- `llmd docs` now preserves `--theme`, `--port`, `--tree-depth`, `--watch`, and
  open behavior instead of falling back to saved preferences and defaults
- Theme config metadata keys beginning with `_`, plus legacy `colorThemes` and
  `fontThemes` containers, are ignored without noisy invalid-theme warnings
- Server shutdown no longer hangs on interrupted or incomplete HTTP requests

### Changed

- The contrast checker now supports current unified themes and three-digit hex
  colors
- Added a pnpm lockfile for reproducible pnpm installs
- Biome now ignores editor-only Cursor files, and the pre-commit hook uses the
  pinned local Biome version

## [0.7.0] - 2026-07-10

### Changed
- Re-architected highlights onto a text-quote anchor model (W3C
  TextQuoteSelector). Highlights now store the quoted text plus a short
  prefix/suffix of context instead of markdown-source character offsets:
  - Highlights survive edits elsewhere in the file and disambiguate repeated
    phrases by their surrounding context
  - Anchors resolve against the document's rendered plain text, so highlights no
    longer corrupt code fences, headings, or the table of contents
  - Resolution and painting happen on the client against the live DOM; the
    server serves clean HTML and stores/serves anchors only
  - Staleness is recomputed on every view and is display-only; highlights are
    never auto-deleted or silently re-anchored to unrelated text
- New shared, unit-tested resolver in `anchor.ts` used by both server and client
- Database: `highlights` table rebuilt on the anchor model behind a
  `schema_version` migration; enabled WAL + busy_timeout to avoid `SQLITE_BUSY`
  between concurrent instances
- The highlights summary now renders from a single fetch (no duplicate request)

### Added
- Rewritten highlights documentation (`docs/highlights.md`,
  `docs/highlight_implementation.md`) describing the anchor model

## [0.6.0] - 2026-07-10

### Security
- Constrain all file-path inputs (`/view/*`, `/api/markdown/raw`, highlight
  create) to the served directory, rejecting absolute paths and `..` traversal
- Validate `Host`/`Origin` on every `/api/*` request (localhost-only) to guard
  against DNS-rebinding and cross-origin/CSRF requests
- Escape all interpolated user/filesystem-derived values in server-rendered
  HTML and inline scripts (stored-XSS fix in the highlights UI)

### Fixed
- Highlights could not be deleted from the UI and restore never worked, due to
  an off-by-one when parsing the highlight ID from the request path
- Reads (page views and highlight fetches) no longer delete highlights; a
  changed file marks its highlights stale instead (non-destructive)
- Markdown views now URL-decode paths, so files with spaces/non-ASCII names load
- Table-of-contents anchors now match heading element ids for headings with
  inline formatting, and duplicate headings get unique ids
- Empty markdown files render instead of returning 404
- `--port`/`--tree-depth` reject non-integer values instead of crashing
- Dev mode (`bun index.ts`) now finds and serves the client bundle
- Live reload survives editor atomic-saves (`rename` events) and reconnects with
  capped backoff; watchers/sockets are cleaned up on shutdown

### Changed
- Split shared HTTP/escaping/path logic into `http-utils.ts` and `escape.ts`
- Highlights page and markdown decoration no longer access the database directly
- Analytics resource scan now respects `--tree-depth`
- `check` script and the build now run `tsc --noEmit`; the project typechecks
  cleanly and passes the linter with zero errors

### Removed
- Half-wired features: `llmd highlights enable/disable`, sidebar highlight
  indicators, and the highlight export/restore HTTP endpoints + restore UI
- Dead code: orphaned client highlight renderer, stale `.bak` file, unused
  `figlet`/`fast-glob` dependencies, and duplicated helpers

## [0.5.0] - 2026-01-15

### Added
- File size tracking for markdown files
  - File sizes captured during scanning and stored in database
  - Analytics page now displays file sizes in kB format
  - Data prepared for future client-side caching implementation
- Collapsible directory sections in sidebar
  - Fixed initialization of collapsible functionality
  - State persisted in localStorage
- Improved sidebar organization
  - Directory names now show up to 2 levels to reduce naming conflicts
  - Root-level files displayed at top of sidebar without grouping

### Changed
- Database schema: Added `size_bytes INTEGER` column to resources table
- MarkdownFile type: Added `sizeBytes` field
- Analytics queries: Now retrieve and display file size information
- Analytics display: Shows file sizes alongside view counts

## [0.4.7] - 2024-12-21

### Fixed
- Sidebar file tree alignment by using consistent depth-0 class

## [0.4.6] - 2024-12-21

### Added
- `--tree-depth` flag to control directory scanning depth (1-20, default 5)

## [0.4.5] - 2024-12-21

### Fixed
- Sidebar file tree alignment to properly nest files under directories

## [0.4.4] - 2024-12-21

### Fixed
- Render inline code as monospace in TOC instead of showing backticks
