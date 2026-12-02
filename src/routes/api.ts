// API routes handler

import type { IncomingMessage, ServerResponse } from "node:http";
import { isLocalRequest, parseJsonBody, resolveSafePath, sendJson, sendText } from "../http-utils";
import type { Config, DatabaseHandle, EventService, EventType, ResourceType } from "../types";
import {
  handleCreateHighlight,
  handleDeleteHighlight,
  handleGetDirectoryHighlights,
  handleGetResourceHighlights,
  handleUpdateHighlight,
} from "./highlights";

// Prefix for highlight-scoped routes (used for ID extraction).
const HIGHLIGHTS_PREFIX = "/api/highlights/";
const MAX_TIMESERIES_DAYS = 365;
const DIGITS_REGEX = /^\d+$/;

// Context for route handlers (also the public entry-point argument)
export type RouteContext = {
  req: IncomingMessage;
  res: ServerResponse;
  pathname: string;
  url: URL;
  config: Config;
  eventService: EventService | null;
};

// Pure helper: validate incoming event payload
const parseEventBody = (
  body: unknown
): { type: EventType; path: string; resourceType: ResourceType } | null => {
  if (typeof body !== "object" || body === null) {
    return null;
  }
  const { type, path, resourceType } = body as Record<string, unknown>;
  const validType = type === "view" || type === "open";
  const validResource = resourceType === "file" || resourceType === "dir";
  if (!(validType && validResource && typeof path === "string" && path.length > 0)) {
    return null;
  }
  return { type, path, resourceType };
};

// Handle events API routes
const handleEventsRoute = async (ctx: RouteContext): Promise<boolean> => {
  if (ctx.pathname !== "/api/events" || ctx.req.method !== "POST") {
    return false;
  }

  if (!ctx.eventService) {
    sendText(ctx.res, 501, "Events disabled");
    return true;
  }

  try {
    const parsed = parseEventBody(await parseJsonBody(ctx.req));
    if (!parsed) {
      sendText(ctx.res, 400, "Invalid event payload");
      return true;
    }

    // Only record events for resources inside the served directory.
    const absolutePath = resolveSafePath(ctx.config.directory, parsed.path);
    if (absolutePath) {
      ctx.eventService.recordEvent(parsed.type, absolutePath, parsed.resourceType);
    }
    sendJson(ctx.res, 204, {});
    return true;
  } catch (err) {
    console.error("[events] Failed to record event:", err);
    sendText(ctx.res, 400, "Invalid request");
    return true;
  }
};

// Pure helper: resolve the directory scope for analytics API endpoints.
// Returns `{ ok: true, directory: null }` for `all=true`, a validated path
// inside `servedRoot`, or `{ ok: false }` when a supplied directory escapes root.
const resolveAnalyticsScope = (
  url: URL,
  servedRoot: string
): { ok: true; directory: string | null } | { ok: false } => {
  if (url.searchParams.get("all") === "true") {
    return { ok: true, directory: null };
  }
  const requested = url.searchParams.get("directory");
  if (!requested) {
    return { ok: true, directory: servedRoot };
  }
  const safePath = resolveSafePath(servedRoot, requested);
  return safePath ? { ok: true, directory: safePath } : { ok: false };
};

// Pure helper: parse and bound the `days` query parameter for timeseries.
const parseTimeseriesDays = (raw: string | null): number | null => {
  if (!raw) {
    return 7;
  }
  if (!DIGITS_REGEX.test(raw)) {
    return null;
  }
  const days = Number.parseInt(raw, 10);
  if (days < 1 || days > MAX_TIMESERIES_DAYS) {
    return null;
  }
  return days;
};

// Handle GET /api/analytics
const handleAnalyticsData = async (
  ctx: RouteContext,
  eventService: EventService
): Promise<void> => {
  const scope = resolveAnalyticsScope(ctx.url, ctx.config.directory);
  if (!scope.ok) {
    sendJson(ctx.res, 403, { error: "Path outside served directory" });
    return;
  }

  try {
    const analytics = await eventService.getAnalytics(scope.directory);
    sendJson(ctx.res, 200, analytics);
  } catch (err) {
    console.error("[events] Failed to get analytics:", err);
    sendJson(ctx.res, 500, { error: "Failed to get analytics" });
  }
};

// Handle GET /api/analytics/timeseries
const handleAnalyticsTimeseries = async (
  ctx: RouteContext,
  eventService: EventService
): Promise<void> => {
  const scope = resolveAnalyticsScope(ctx.url, ctx.config.directory);
  if (!scope.ok) {
    sendJson(ctx.res, 403, { error: "Path outside served directory" });
    return;
  }

  const days = parseTimeseriesDays(ctx.url.searchParams.get("days"));
  if (days === null) {
    sendJson(ctx.res, 400, {
      error: `Invalid days parameter: must be an integer 1-${MAX_TIMESERIES_DAYS}`,
    });
    return;
  }

  try {
    const timeSeries = await eventService.getActivityTimeSeries(scope.directory, days);
    sendJson(ctx.res, 200, timeSeries);
  } catch (err) {
    console.error("[events] Failed to get timeseries:", err);
    sendJson(ctx.res, 500, { error: "Failed to get timeseries" });
  }
};

// Handle analytics API routes
const handleAnalyticsRoute = async (ctx: RouteContext): Promise<boolean> => {
  if (ctx.req.method !== "GET") {
    return false;
  }

  const isData = ctx.pathname === "/api/analytics";
  const isTimeseries = ctx.pathname === "/api/analytics/timeseries";
  if (!(isData || isTimeseries)) {
    return false;
  }

  if (!ctx.eventService) {
    sendJson(ctx.res, 501, { error: "Events disabled" });
    return true;
  }

  if (isData) {
    await handleAnalyticsData(ctx, ctx.eventService);
  } else {
    await handleAnalyticsTimeseries(ctx, ctx.eventService);
  }
  return true;
};

// Handle markdown API routes
const handleMarkdownRoute = async (ctx: RouteContext): Promise<boolean> => {
  if (!ctx.pathname.startsWith("/api/markdown")) {
    return false;
  }

  // Get raw markdown content (constrained to `.md` files inside the served directory)
  if (ctx.pathname === "/api/markdown/raw" && ctx.req.method === "GET") {
    const markdownPath = ctx.url.searchParams.get("path");
    if (!markdownPath) {
      sendText(ctx.res, 400, "Missing path parameter");
      return true;
    }

    const absolutePath = resolveSafePath(ctx.config.directory, markdownPath);
    if (!absolutePath) {
      sendText(ctx.res, 403, "Path outside served directory");
      return true;
    }

    if (!absolutePath.endsWith(".md")) {
      sendText(ctx.res, 403, "Only markdown files can be read");
      return true;
    }

    try {
      const { readFile } = await import("node:fs/promises");
      const content = await readFile(absolutePath, "utf-8");
      sendJson(ctx.res, 200, { content });
    } catch {
      sendText(ctx.res, 404, "File not found");
    }
    return true;
  }

  return false;
};

// Handle PATCH / DELETE /api/highlights/:id
const handleHighlightItemRoute = async (ctx: RouteContext, db: DatabaseHandle): Promise<void> => {
  const rawId = ctx.pathname.slice(HIGHLIGHTS_PREFIX.length);
  let highlightId: string;
  try {
    highlightId = decodeURIComponent(rawId);
  } catch {
    sendText(ctx.res, 400, "Invalid highlight ID");
    return;
  }

  if (!highlightId || highlightId.includes("/")) {
    sendText(ctx.res, 400, "Invalid highlight ID");
    return;
  }

  const routeCtx = { config: ctx.config, db };
  if (ctx.req.method === "PATCH") {
    await handleUpdateHighlight(ctx.req, ctx.res, routeCtx, highlightId);
    return;
  }
  handleDeleteHighlight(ctx.res, routeCtx, highlightId);
};

// Handle highlights API routes
const handleHighlightsRoute = async (ctx: RouteContext): Promise<boolean> => {
  if (!ctx.pathname.startsWith("/api/highlights")) {
    return false;
  }

  if (!ctx.eventService) {
    sendText(ctx.res, 501, "Events disabled");
    return true;
  }

  const db = ctx.eventService.getDatabase();

  // Create highlight
  if (ctx.pathname === "/api/highlights" && ctx.req.method === "POST") {
    await handleCreateHighlight(ctx.req, ctx.res, { config: ctx.config, db });
    return true;
  }

  // Get highlights by resource
  if (ctx.pathname === "/api/highlights/resource" && ctx.req.method === "GET") {
    handleGetResourceHighlights(ctx.res, { config: ctx.config, db }, ctx.url);
    return true;
  }

  // Get highlights by directory
  if (ctx.pathname === "/api/highlights/directory" && ctx.req.method === "GET") {
    handleGetDirectoryHighlights(ctx.res, { config: ctx.config, db }, ctx.url);
    return true;
  }

  // Update or delete a single highlight
  const isItemMethod = ctx.req.method === "PATCH" || ctx.req.method === "DELETE";
  if (ctx.pathname.startsWith(HIGHLIGHTS_PREFIX) && isItemMethod) {
    await handleHighlightItemRoute(ctx, db);
    return true;
  }

  return false;
};

// Main API router - dispatches to specific route handlers
export const handleApiRoute = async (ctx: RouteContext): Promise<boolean> => {
  if (!ctx.pathname.startsWith("/api/")) {
    return false;
  }

  // Reject cross-origin / non-loopback requests (DNS-rebinding + CSRF guard).
  if (!isLocalRequest(ctx.req)) {
    sendText(ctx.res, 403, "Forbidden");
    return true;
  }

  // Try each route handler
  if (await handleEventsRoute(ctx)) {
    return true;
  }
  if (await handleAnalyticsRoute(ctx)) {
    return true;
  }
  if (await handleMarkdownRoute(ctx)) {
    return true;
  }
  return handleHighlightsRoute(ctx);
};
