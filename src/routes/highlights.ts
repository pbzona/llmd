// API routes for highlights management

import { readFileSync, statSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { CONTEXT_LENGTH } from "../anchor";
import {
  backupFile,
  computeFileHash,
  createHighlight,
  deleteHighlight,
  ensureFileResource,
  getHighlightsByDirectory,
  getHighlightsByResource,
  getResourceByPath,
  updateHighlightNotes,
  updateResourceBackup,
} from "../highlights";
import { parseJsonBody, resolveSafePath, sendJson } from "../http-utils";
import type { Config, DatabaseHandle } from "../types";

// Context object for route handlers
type RouteContext = {
  config: Config;
  db: DatabaseHandle;
};

// Side effect: back up a file the first time it gains a highlight, so an
// original copy is retained in the archive (`llmd archive`).
const backupOnFirstHighlight = (
  ctx: RouteContext,
  resource: { id: string; backupPath: string | null },
  absolutePath: string
): void => {
  if (resource.backupPath) {
    return;
  }
  try {
    const contentHash = computeFileHash(readFileSync(absolutePath, "utf-8"));
    const backupPath = backupFile(absolutePath, resource.id, Date.now());
    updateResourceBackup(ctx.db, resource.id, contentHash, backupPath);
  } catch (err) {
    // Backup is best-effort; never block highlight creation on it.
    console.error("[highlights] Failed to back up file:", err);
  }
};

// Limits on stored highlight fields.
const MAX_EXACT_LENGTH = 20_000;
const MAX_NOTES_LENGTH = 10_000;

// A validated create-highlight request body.
type CreateHighlightInput = {
  resourcePath: string;
  exact: string;
  prefix: string;
  suffix: string;
  notes?: string;
};

const isOptionalString = (value: unknown): value is string | undefined =>
  value === undefined || typeof value === "string";

// Pure function: describe what is wrong with a note value, or null when it is
// acceptable (absent, null, or a string within the length limit).
const describeNoteProblem = (notes: unknown): string | null => {
  if (notes === undefined || notes === null) {
    return null;
  }
  if (typeof notes !== "string") {
    return "notes must be a string";
  }
  return notes.length > MAX_NOTES_LENGTH
    ? `Note is too long (max ${MAX_NOTES_LENGTH} characters)`
    : null;
};

// Pure function: trim a validated note; blank or absent notes become null.
const normalizeNote = (notes: unknown): string | null =>
  (typeof notes === "string" ? notes.trim() : "") || null;

// Pure function: validate a create-highlight request body. Returns the
// normalized input, or an error message describing the first problem.
export const parseCreateHighlightBody = (body: unknown): CreateHighlightInput | string => {
  const { resourcePath, exact, prefix, suffix, notes } = (body ?? {}) as Record<string, unknown>;

  if (!(typeof resourcePath === "string" && resourcePath)) {
    return "Missing required field: resourcePath";
  }
  if (!(typeof exact === "string" && exact.trim())) {
    return "Missing required field: exact";
  }
  if (exact.length > MAX_EXACT_LENGTH) {
    return `Highlight is too long (max ${MAX_EXACT_LENGTH} characters)`;
  }
  if (!(isOptionalString(prefix) && isOptionalString(suffix))) {
    return "prefix and suffix must be strings";
  }
  const noteProblem = describeNoteProblem(notes);
  if (noteProblem) {
    return noteProblem;
  }

  return {
    resourcePath,
    exact,
    // Context is only a disambiguation hint; keep the part nearest the quote.
    prefix: (prefix ?? "").slice(-CONTEXT_LENGTH),
    suffix: (suffix ?? "").slice(0, CONTEXT_LENGTH),
    notes: normalizeNote(notes) ?? undefined,
  };
};

// Pure function: validate an update-highlight request body. `notes` must be
// present: a string replaces the note, null (or a blank string) clears it.
export const parseUpdateHighlightBody = (body: unknown): { notes: string | null } | string => {
  const { notes } = (body ?? {}) as Record<string, unknown>;

  if (notes === undefined) {
    return "Missing required field: notes";
  }
  const noteProblem = describeNoteProblem(notes);
  if (noteProblem) {
    return noteProblem;
  }

  return { notes: normalizeNote(notes) };
};

// Side effect: whether `absolutePath` is an existing regular file.
const isExistingFile = (absolutePath: string): boolean => {
  try {
    return statSync(absolutePath).isFile();
  } catch {
    return false;
  }
};

// POST /api/highlights - Create a new text-quote-anchored highlight
export const handleCreateHighlight = async (
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RouteContext
): Promise<void> => {
  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body" });
    return;
  }

  try {
    const input = parseCreateHighlightBody(body);
    if (typeof input === "string") {
      sendJson(res, 400, { error: input });
      return;
    }

    const absolutePath = resolveSafePath(ctx.config.directory, input.resourcePath);
    if (!absolutePath) {
      sendJson(res, 403, { error: "Path outside served directory" });
      return;
    }

    // The resource row normally exists already (startup scan / view event),
    // but create it on demand so highlighting never depends on that timing.
    const resource = isExistingFile(absolutePath) ? ensureFileResource(ctx.db, absolutePath) : null;
    if (!resource) {
      sendJson(res, 404, { error: "File not found" });
      return;
    }

    backupOnFirstHighlight(ctx, resource, absolutePath);

    const highlightId = createHighlight({
      db: ctx.db,
      resourceId: resource.id,
      exact: input.exact,
      prefix: input.prefix,
      suffix: input.suffix,
      notes: input.notes,
    });

    sendJson(res, 201, { id: highlightId });
  } catch (err) {
    console.error("[highlights] Failed to create highlight:", err);
    sendJson(res, 500, { error: "Failed to create highlight" });
  }
};

// GET /api/highlights/resource?path=... - Get highlights for a resource.
// Read-only: never mutates highlight data. The client resolves anchors against
// the rendered document and paints them.
export const handleGetResourceHighlights = (
  res: ServerResponse,
  ctx: RouteContext,
  url: URL
): void => {
  try {
    const resourcePath = url.searchParams.get("path");
    if (!resourcePath) {
      sendJson(res, 400, { error: "Missing path parameter" });
      return;
    }

    const absolutePath = resolveSafePath(ctx.config.directory, resourcePath);
    if (!absolutePath) {
      sendJson(res, 403, { error: "Path outside served directory" });
      return;
    }

    const resource = getResourceByPath(ctx.db, absolutePath);
    if (!resource) {
      sendJson(res, 200, { highlights: [] });
      return;
    }

    sendJson(res, 200, { highlights: getHighlightsByResource(ctx.db, resource.id) });
  } catch (err) {
    console.error("[highlights] Failed to get resource highlights:", err);
    sendJson(res, 500, { error: "Failed to get resource highlights" });
  }
};

// GET /api/highlights/directory?path=... - Get highlights for a directory
export const handleGetDirectoryHighlights = (
  res: ServerResponse,
  ctx: RouteContext,
  url: URL
): void => {
  try {
    const directoryPath = url.searchParams.get("path") ?? ctx.config.directory;

    const absolutePath = resolveSafePath(ctx.config.directory, directoryPath);
    if (!absolutePath) {
      sendJson(res, 403, { error: "Path outside served directory" });
      return;
    }

    sendJson(res, 200, { highlights: getHighlightsByDirectory(ctx.db, absolutePath) });
  } catch (err) {
    console.error("[highlights] Failed to get directory highlights:", err);
    sendJson(res, 500, { error: "Failed to get directory highlights" });
  }
};

// PATCH /api/highlights/:id - Replace (or clear) a highlight's note
export const handleUpdateHighlight = async (
  req: IncomingMessage,
  res: ServerResponse,
  ctx: RouteContext,
  highlightId: string
): Promise<void> => {
  let body: unknown;
  try {
    body = await parseJsonBody(req);
  } catch {
    sendJson(res, 400, { error: "Invalid request body" });
    return;
  }

  try {
    const input = parseUpdateHighlightBody(body);
    if (typeof input === "string") {
      sendJson(res, 400, { error: input });
      return;
    }

    if (updateHighlightNotes(ctx.db, highlightId, input.notes) === 0) {
      sendJson(res, 404, { error: "Highlight not found" });
      return;
    }
    sendJson(res, 204, {});
  } catch (err) {
    console.error("[highlights] Failed to update highlight:", err);
    sendJson(res, 500, { error: "Failed to update highlight" });
  }
};

// DELETE /api/highlights/:id - Delete a highlight
export const handleDeleteHighlight = (
  res: ServerResponse,
  ctx: RouteContext,
  highlightId: string
): void => {
  try {
    if (deleteHighlight(ctx.db, highlightId) === 0) {
      sendJson(res, 404, { error: "Highlight not found" });
      return;
    }
    sendJson(res, 204, {});
  } catch (err) {
    console.error("[highlights] Failed to delete highlight:", err);
    sendJson(res, 500, { error: "Failed to delete highlight" });
  }
};
