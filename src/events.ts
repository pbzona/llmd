// Event tracking service with SQLite backend

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { directoryMatchParams, initializeHighlightsSchema } from "./highlights";
import type {
  AnalyticsData,
  Config,
  DatabaseHandle,
  EventService,
  EventType,
  ResourceType,
} from "./types";

// Directories to ignore (as subdirectories, not if they're the root)
const IGNORED_DIRECTORIES = [
  "node_modules",
  ".git",
  ".next",
  ".svelte-kit",
  "dist",
  "build",
  ".cache",
  ".turbo",
  ".vercel",
];

// Dynamic database creation for Bun vs Node.js compatibility using libsql
const createDatabase = (path: string): DatabaseHandle => {
  // biome-ignore lint/suspicious/noExplicitAny: Runtime detection
  if (typeof Bun !== "undefined" && (globalThis as any).Bun) {
    const { Database } = require("bun:sqlite");
    return new Database(path);
  }
  // Use libsql for Node.js - drop-in replacement for better-sqlite3, better cross-platform support
  const LibSQL = require("libsql");
  return new LibSQL(path);
};

// Pure function: resolve database path using XDG_DATA_HOME or fallback
const resolveDatabasePath = (): string => {
  const xdgDataHome = process.env.XDG_DATA_HOME;
  const baseDir = xdgDataHome || join(homedir(), ".local", "share");
  const llmdDir = join(baseDir, "llmd");

  // Ensure directory exists
  if (!existsSync(llmdDir)) {
    mkdirSync(llmdDir, { recursive: true });
  }

  return join(llmdDir, "llmd.db");
};

// Pure function: check if path should be ignored (relative to root)
const shouldIgnorePath = (absolutePath: string, rootDir: string): boolean => {
  const resolvedRoot = resolve(rootDir);
  const resolvedPath = resolve(absolutePath);

  // Never ignore the root directory itself
  if (resolvedPath === resolvedRoot) {
    return false;
  }

  // Check if any subdirectory component is in the ignored list
  const relativePath = relative(resolvedRoot, resolvedPath);
  const parts = relativePath.split(sep).filter(Boolean);
  return parts.some((part) => part !== ".." && IGNORED_DIRECTORIES.includes(part));
};

// Pure function: generate UUID v4
const generateId = (): string => randomUUID();

// Side effect: initialize database schema
const initializeDatabase = (db: DatabaseHandle): void => {
  // Enable foreign keys (use exec for Bun compatibility)
  db.exec("PRAGMA foreign_keys = ON");
  // WAL + a busy timeout so concurrent llmd instances don't throw SQLITE_BUSY.
  // (No-ops for in-memory databases.)
  try {
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA busy_timeout = 5000");
  } catch {
    // Some drivers/backends may not support these; safe to ignore.
  }

  // Create resources table
  db.exec(`
    CREATE TABLE IF NOT EXISTS resources (
      id TEXT PRIMARY KEY,
      path TEXT UNIQUE NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('file', 'dir')),
      created_at INTEGER NOT NULL
    );
  `);

  // Add size_bytes column to resources table (migration for existing databases)
  try {
    db.exec("ALTER TABLE resources ADD COLUMN size_bytes INTEGER;");
  } catch {
    // Column already exists - ignore error
  }

  // Create events table
  db.exec(`
    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK(type IN ('view', 'open')),
      resource_id TEXT NOT NULL,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (resource_id) REFERENCES resources(id)
    );
  `);

  // Create configuration table
  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);

  // Create indexes
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_events_resource_id ON events(resource_id);
    CREATE INDEX IF NOT EXISTS idx_events_timestamp ON events(timestamp);
    CREATE INDEX IF NOT EXISTS idx_events_type ON events(type);
    CREATE INDEX IF NOT EXISTS idx_resources_path ON resources(path);
  `);

  // Initialize highlights schema (adds columns to resources table + new highlights table)
  initializeHighlightsSchema(db);
};

// Side effect: open the analytics database at the given path (or the default
// location), ensuring the schema exists. Centralizes the create + initialize
// dance used by the CLI helpers below and by external consumers (e.g. export).
export const openDatabase = (dbPath?: string): { db: DatabaseHandle; path: string } => {
  const path = dbPath ?? resolveDatabasePath();
  const db = createDatabase(path);
  initializeDatabase(db);
  return { db, path };
};

// Side effect: recursively scan directory and create resources
const scanAndCreateResources = async (params: {
  db: DatabaseHandle;
  rootDir: string;
  maxDepth: number;
  pathMap: Map<string, string>;
  isClosed: () => boolean;
}): Promise<void> => {
  const { db, rootDir, maxDepth, pathMap, isClosed } = params;
  const { scanMarkdownFiles } = await import("./scanner");
  const resolvedRoot = resolve(rootDir);

  // Scan directory tree (same depth as the sidebar so analytics stay in sync)
  const files = await scanMarkdownFiles(resolvedRoot, maxDepth);
  if (isClosed()) {
    return;
  }

  const insertStmt = db.prepare(
    "INSERT OR IGNORE INTO resources (id, path, type, created_at, size_bytes) VALUES (?, ?, ?, ?, ?)"
  );

  const selectStmt = db.prepare("SELECT id FROM resources WHERE path = ?");

  // Insert root directory first
  const rootId = generateId();
  const rootTimestamp = Date.now();
  insertStmt.run(rootId, resolvedRoot, "dir", rootTimestamp, null);

  const existingRoot = selectStmt.get(resolvedRoot) as { id: string } | undefined;
  if (existingRoot) {
    pathMap.set(resolvedRoot, existingRoot.id);
  } else {
    pathMap.set(resolvedRoot, rootId);
  }

  // Helper: insert directory resource
  const insertDirectory = (dirPath: string, processedDirs: Set<string>): void => {
    const dirId = generateId();
    const timestamp = Date.now();
    insertStmt.run(dirId, dirPath, "dir", timestamp, null);

    const existing = selectStmt.get(dirPath) as { id: string } | undefined;
    if (existing) {
      pathMap.set(dirPath, existing.id);
    } else {
      pathMap.set(dirPath, dirId);
    }
    processedDirs.add(dirPath);
  };

  // Helper: insert file resource
  const insertFile = (absolutePath: string, sizeBytes: number): void => {
    const fileId = generateId();
    const timestamp = Date.now();
    insertStmt.run(fileId, absolutePath, "file", timestamp, sizeBytes);

    const existingFile = selectStmt.get(absolutePath) as { id: string } | undefined;
    if (existingFile) {
      pathMap.set(absolutePath, existingFile.id);
    } else {
      pathMap.set(absolutePath, fileId);
    }
  };

  // Helper: collect parent directories to create
  const collectParentDirs = (absolutePath: string, processedDirs: Set<string>): string[] => {
    let currentPath = dirname(absolutePath);
    const dirsToCreate: string[] = [];

    while (currentPath !== resolvedRoot && !processedDirs.has(currentPath)) {
      if (!shouldIgnorePath(currentPath, resolvedRoot)) {
        dirsToCreate.unshift(currentPath);
      }
      const parentPath = dirname(currentPath);
      if (parentPath === currentPath) {
        break;
      }
      currentPath = parentPath;
    }

    return dirsToCreate;
  };

  // Insert all files and their parent directories
  const transaction = db.transaction(
    (filesToInsert: Array<{ path: string; name: string; sizeBytes: number }>) => {
      const processedDirs = new Set<string>();

      for (const file of filesToInsert) {
        const absolutePath = join(resolvedRoot, file.path);

        // Skip ignored paths
        if (shouldIgnorePath(absolutePath, resolvedRoot)) {
          continue;
        }

        // Collect and insert parent directories
        const dirsToCreate = collectParentDirs(absolutePath, processedDirs);
        for (const dirPath of dirsToCreate) {
          insertDirectory(dirPath, processedDirs);
        }

        // Insert file
        insertFile(absolutePath, file.sizeBytes);
      }
    }
  );

  transaction(files);
};

// Side effect: check database file size and warn if large
const checkDatabaseSize = (dbPath: string): void => {
  // TODO: Make this threshold configurable via environment variable or config file
  const MAX_DB_SIZE_MB = 50;
  const MAX_DB_SIZE_BYTES = MAX_DB_SIZE_MB * 1024 * 1024;

  try {
    const { statSync } = require("node:fs");
    const stats = statSync(dbPath);
    const sizeMB = (stats.size / 1024 / 1024).toFixed(2);

    if (stats.size > MAX_DB_SIZE_BYTES) {
      console.warn(`[events] Database size is ${sizeMB}MB (threshold: ${MAX_DB_SIZE_MB}MB)`);
      console.warn(`[events] Consider deleting old data: rm ${dbPath}`);
    }
  } catch (_err) {
    // File doesn't exist yet or can't be read - not a problem
  }
};

// Side effect: get config value from database
const getConfigValue = (db: DatabaseHandle, key: string): string | null => {
  try {
    const stmt = db.prepare("SELECT value FROM config WHERE key = ?");
    const row = stmt.get(key) as { value: string } | undefined;
    return row?.value ?? null;
  } catch {
    return null;
  }
};

// Side effect: set config value in database
const setConfigValue = (db: DatabaseHandle, key: string, value: string): void => {
  const stmt = db.prepare("INSERT OR REPLACE INTO config (key, value) VALUES (?, ?)");
  stmt.run(key, value);
};

// Side effect: check if analytics is enabled
// Priority: 1) Environment variable, 2) Database config, 3) Default (enabled)
const isAnalyticsEnabled = (db: DatabaseHandle): boolean => {
  // Environment variable takes precedence
  if (process.env.LLMD_ENABLE_EVENTS === "false") {
    return false;
  }
  if (process.env.LLMD_ENABLE_EVENTS === "true") {
    return true;
  }

  // Check database config
  const configValue = getConfigValue(db, "analytics_enabled");

  // Default to enabled if not explicitly set
  if (configValue === "false") {
    return false;
  }
  return true; // Default: enabled
};

// Side effect: initialize event service (creates database, starts scanning)
export const initEventService = (config: Config, dbPath?: string): EventService | null => {
  const actualDbPath = dbPath ?? resolveDatabasePath();

  // Check database size and warn if large
  checkDatabaseSize(actualDbPath);

  const db = createDatabase(actualDbPath);

  // Initialize schema
  initializeDatabase(db);

  // Check if events are enabled (opt-in)
  // Priority: 1) Environment variable, 2) Database config
  if (!isAnalyticsEnabled(db)) {
    db.close();
    return null;
  }

  // In-memory map for path -> resource ID lookups
  const pathMap = new Map<string, string>();

  // Event queue (holds events until scan completes)
  const eventQueue: Array<{
    type: EventType;
    path: string;
    resourceType: ResourceType;
  }> = [];
  let isScanning = true;
  let isClosed = false;

  // Flush any events queued during scanning (also runs on scan failure so
  // events are never silently dropped - recordEventSync creates resources
  // on demand when the scan did not).
  const flushQueue = (): void => {
    isScanning = false;
    if (isClosed) {
      eventQueue.length = 0;
      return;
    }
    for (const event of eventQueue) {
      recordEventSync(event.type, event.path, event.resourceType);
    }
    eventQueue.length = 0;
  };

  // Start async resource scanning
  const scanPromise = scanAndCreateResources({
    db,
    rootDir: config.directory,
    maxDepth: config.treeDepth,
    pathMap,
    isClosed: () => isClosed,
  })
    .then(flushQueue)
    .catch((err) => {
      if (isClosed) {
        eventQueue.length = 0;
        return;
      }
      console.error("[events] Failed to scan resources:", err);
      flushQueue();
    });

  // Helper: synchronously record event (assumes resource exists)
  const recordEventSync = (
    type: EventType,
    absolutePath: string,
    resourceType: ResourceType
  ): void => {
    if (isClosed) {
      return;
    }
    // Skip ignored paths
    if (shouldIgnorePath(absolutePath, config.directory)) {
      return;
    }

    try {
      // Look up resource ID
      let resourceId = pathMap.get(absolutePath);

      // If not in map, query database
      if (!resourceId) {
        const stmt = db.prepare("SELECT id FROM resources WHERE path = ?");
        const result = stmt.get(absolutePath) as { id: string } | undefined;

        if (result) {
          resourceId = result.id;
          pathMap.set(absolutePath, resourceId);
        } else {
          // Resource doesn't exist - create it
          resourceId = generateId();
          const timestamp = Date.now();
          const insertStmt = db.prepare(
            "INSERT INTO resources (id, path, type, created_at) VALUES (?, ?, ?, ?)"
          );
          insertStmt.run(resourceId, absolutePath, resourceType, timestamp);
          pathMap.set(absolutePath, resourceId);
        }
      }

      // Insert event
      const eventId = generateId();
      const timestamp = Date.now();
      const stmt = db.prepare(
        "INSERT INTO events (id, type, resource_id, timestamp) VALUES (?, ?, ?, ?)"
      );
      stmt.run(eventId, type, resourceId, timestamp);
    } catch (err) {
      console.error("[events] Failed to record event:", err);
    }
  };

  // Public API: record event
  const recordEvent = (type: EventType, absolutePath: string, resourceType: ResourceType): void => {
    if (isScanning) {
      // Queue event until scan completes
      eventQueue.push({ type, path: absolutePath, resourceType });
    } else {
      recordEventSync(type, absolutePath, resourceType);
    }
  };

  // Pure helper: build SQL path filter clause and bound parameters.
  // Passing null targets all history across every tracked directory.
  const buildDirectoryFilter = (
    directory: string | null,
    alias = "r"
  ): { clause: string; params: string[] } => {
    if (directory === null) {
      return { clause: "1 = 1", params: [] };
    }
    const [exact, prefix] = directoryMatchParams(directory);
    return {
      clause: `(${alias}.path = ? OR ${alias}.path LIKE ? ESCAPE '!')`,
      params: [exact, prefix],
    };
  };

  // Public API: get analytics data.
  // `directory === undefined` defaults to config.directory; `null` returns all history.
  const getAnalytics = async (directory?: string | null): Promise<AnalyticsData> => {
    // Wait for scanning to complete
    await scanPromise;

    const targetDir = directory === undefined ? config.directory : directory;
    const filter = buildDirectoryFilter(targetDir, "r");

    // Get most viewed documents
    const mostViewedStmt = db.prepare(`
      SELECT r.path, r.size_bytes, COUNT(e.id) as views
      FROM resources r
      JOIN events e ON e.resource_id = r.id
      WHERE e.type = 'view' AND r.type = 'file' AND ${filter.clause}
      GROUP BY r.id
      ORDER BY views DESC
      LIMIT 20
    `);
    const mostViewed = mostViewedStmt.all(...filter.params) as Array<{
      path: string;
      size_bytes: number | null;
      views: number;
    }>;

    // Total count of distinct viewed file resources (uncapped by LIMIT 20)
    const totalViewedStmt = db.prepare(`
      SELECT COUNT(DISTINCT r.id) as count
      FROM resources r
      JOIN events e ON e.resource_id = r.id
      WHERE e.type = 'view' AND r.type = 'file' AND ${filter.clause}
    `);
    const totalViewedDocuments = (totalViewedStmt.get(...filter.params) as { count: number }).count;

    // Get documents with zero views
    const zeroViewsStmt = db.prepare(`
      SELECT r.path, r.size_bytes
      FROM resources r
      WHERE r.type = 'file'
        AND ${filter.clause}
        AND NOT EXISTS (
          SELECT 1 FROM events e
          WHERE e.resource_id = r.id AND e.type = 'view'
        )
      ORDER BY r.path
      LIMIT 50
    `);
    const zeroViews = zeroViewsStmt.all(...filter.params) as Array<{
      path: string;
      size_bytes: number | null;
    }>;

    // Total count of unviewed file resources (uncapped by LIMIT 50)
    const totalUnviewedStmt = db.prepare(`
      SELECT COUNT(*) as count
      FROM resources r
      WHERE r.type = 'file'
        AND ${filter.clause}
        AND NOT EXISTS (
          SELECT 1 FROM events e
          WHERE e.resource_id = r.id AND e.type = 'view'
        )
    `);
    const totalUnviewedDocuments = (totalUnviewedStmt.get(...filter.params) as { count: number })
      .count;

    // Get total events
    const totalEventsStmt = db.prepare(`
      SELECT COUNT(*) as count
      FROM events e
      JOIN resources r ON e.resource_id = r.id
      WHERE ${filter.clause}
    `);
    const totalEvents = (totalEventsStmt.get(...filter.params) as { count: number }).count;

    // Get total resources
    const totalResourcesStmt = db.prepare(
      `SELECT COUNT(*) as count FROM resources r WHERE ${filter.clause}`
    );
    const totalResources = (totalResourcesStmt.get(...filter.params) as { count: number }).count;

    return {
      currentDirectory: targetDir ?? "",
      mostViewed: mostViewed.map((row) => ({
        path: row.path,
        name: basename(row.path),
        views: row.views,
        sizeBytes: row.size_bytes ?? 0,
      })),
      timeSeries: [], // Will be populated by getActivityTimeSeries
      zeroViews: zeroViews.map((row) => ({
        path: row.path,
        name: basename(row.path),
        sizeBytes: row.size_bytes ?? 0,
      })),
      totalEvents,
      totalResources,
      totalViewedDocuments,
      totalUnviewedDocuments,
    };
  };

  // Public API: get activity time series. `directory === null` returns all history.
  const getActivityTimeSeries = async (
    directory: string | null,
    days: number
  ): Promise<Array<{ date: string; count: number }>> => {
    // Wait for scanning to complete
    await scanPromise;

    const filter = buildDirectoryFilter(directory, "r");
    const startTimestamp = Date.now() - days * 24 * 60 * 60 * 1000;

    const stmt = db.prepare(`
      SELECT 
        DATE(e.timestamp / 1000, 'unixepoch') as date,
        COUNT(*) as count
      FROM events e
      JOIN resources r ON e.resource_id = r.id
      WHERE e.timestamp >= ? AND ${filter.clause}
      GROUP BY date
      ORDER BY date ASC
    `);

    const results = stmt.all(startTimestamp, ...filter.params) as Array<{
      date: string;
      count: number;
    }>;

    // Fill in missing dates with zero counts
    const dateMap = new Map<string, number>();
    for (const result of results) {
      dateMap.set(result.date, result.count);
    }

    const timeSeries: Array<{ date: string; count: number }> = [];
    for (let i = 0; i < days; i += 1) {
      const date = new Date(Date.now() - i * 24 * 60 * 60 * 1000);
      const dateStr = date.toISOString().split("T")[0] as string;
      timeSeries.unshift({
        date: dateStr,
        count: dateMap.get(dateStr) || 0,
      });
    }

    return timeSeries;
  };

  // Public API: get database statistics
  const getDatabaseStatsService = async (): Promise<import("./types").DatabaseStats> => {
    // Get file size (skip for in-memory databases)
    let fileSizeBytes = 0;
    let fileSizeMB = "0.00";

    if (actualDbPath !== ":memory:") {
      const { statSync } = await import("node:fs");
      const stats = statSync(actualDbPath);
      fileSizeBytes = stats.size;
      fileSizeMB = (fileSizeBytes / (1024 * 1024)).toFixed(2);
    }

    // Get total resources
    const totalResourcesStmt = db.prepare("SELECT COUNT(*) as count FROM resources");
    const totalResources = (totalResourcesStmt.get() as { count: number }).count;

    // Get total events
    const totalEventsStmt = db.prepare("SELECT COUNT(*) as count FROM events");
    const totalEvents = (totalEventsStmt.get() as { count: number }).count;

    // Get oldest and newest event timestamps
    const oldestStmt = db.prepare("SELECT MIN(timestamp) as oldest FROM events");
    const newestStmt = db.prepare("SELECT MAX(timestamp) as newest FROM events");
    const oldestResult = oldestStmt.get() as { oldest: number | null };
    const newestResult = newestStmt.get() as { newest: number | null };

    return {
      fileSizeBytes,
      fileSizeMB,
      totalResources,
      totalEvents,
      oldestEventTimestamp: oldestResult.oldest,
      newestEventTimestamp: newestResult.newest,
      databasePath: actualDbPath,
    };
  };

  // Public API: cleanup old events
  // biome-ignore lint/suspicious/useAwait: Wrapped for consistent async API
  const cleanupOldEventsService = async (
    days: number
  ): Promise<{ deletedEvents: number; deletedResources: number }> => {
    if (!Number.isFinite(days) || days < 0) {
      throw new Error(`Invalid days value: ${days}. Must be a non-negative number`);
    }
    const cutoffTime = Date.now() - days * 24 * 60 * 60 * 1000;

    // Delete old events
    const deleteEventsStmt = db.prepare("DELETE FROM events WHERE timestamp < ?");
    const eventsResult = deleteEventsStmt.run(cutoffTime);
    const deletedEvents = eventsResult.changes || 0;

    // Delete orphaned resources that have neither events nor highlights
    // (resources with highlights must be preserved because highlights cascade on delete).
    const deleteResourcesStmt = db.prepare(`
      DELETE FROM resources
      WHERE id NOT IN (SELECT DISTINCT resource_id FROM events)
        AND id NOT IN (SELECT DISTINCT resource_id FROM highlights)
    `);
    const resourcesResult = deleteResourcesStmt.run();
    const deletedResources = resourcesResult.changes || 0;

    return { deletedEvents, deletedResources };
  };

  // Public API: clear database
  // biome-ignore lint/suspicious/useAwait: Wrapped for consistent async API
  const clearDatabaseService = async (): Promise<void> => {
    // Delete all events first (due to foreign key constraints)
    db.exec("DELETE FROM events");
    // Delete all resources
    db.exec("DELETE FROM resources");
    // Vacuum to reclaim space
    db.exec("VACUUM");
  };

  // Public API: close database
  const close = (): void => {
    isClosed = true;
    eventQueue.length = 0;
    db.close();
  };

  // Public API: get database handle (for highlights and other extensions)
  const getDatabase = (): DatabaseHandle => db;

  return {
    recordEvent,
    getAnalytics,
    getActivityTimeSeries,
    getDatabaseStats: getDatabaseStatsService,
    cleanupOldEvents: cleanupOldEventsService,
    clearDatabase: clearDatabaseService,
    getDatabase,
    close,
  };
};

// Side effect: enable analytics (sets database config)
export const enableAnalytics = (): void => {
  const { db, path } = openDatabase();
  setConfigValue(db, "analytics_enabled", "true");
  db.close();

  console.log("[events] Analytics enabled");
  console.log(`[events] Database: ${path}`);
};

// Side effect: disable analytics (sets database config)
export const disableAnalytics = (): void => {
  const { db } = openDatabase();
  setConfigValue(db, "analytics_enabled", "false");
  db.close();

  console.log("[events] Analytics disabled");
};

// Side effect: save theme preferences to database
export const saveThemePreferences = (theme: string): void => {
  try {
    // Skip if theme is empty or undefined
    if (!theme) {
      return;
    }

    const { db } = openDatabase();
    setConfigValue(db, "theme", theme);
    db.close();
  } catch (err) {
    // Silently fail - theme preferences are not critical
    console.error("[events] Failed to save theme preferences:", err);
  }
};

// Side effect: load theme preferences from database
export const loadThemePreferences = (): { theme?: string } => {
  try {
    const { db } = openDatabase();
    const theme = getConfigValue(db, "theme");
    db.close();

    return { theme: theme || undefined };
  } catch {
    // Database doesn't exist or can't be read - return empty
    return {};
  }
};

// Side effect: get database statistics
export const getDatabaseStats = async (): Promise<import("./types").DatabaseStats> => {
  const { db, path: dbPath } = openDatabase();

  try {
    // Get file size
    const { statSync } = await import("node:fs");
    const stats = statSync(dbPath);
    const fileSizeBytes = stats.size;
    const fileSizeMB = (fileSizeBytes / (1024 * 1024)).toFixed(2);

    // Get total resources
    const totalResourcesStmt = db.prepare("SELECT COUNT(*) as count FROM resources");
    const totalResources = (totalResourcesStmt.get() as { count: number }).count;

    // Get total events
    const totalEventsStmt = db.prepare("SELECT COUNT(*) as count FROM events");
    const totalEvents = (totalEventsStmt.get() as { count: number }).count;

    // Get oldest and newest event timestamps
    const oldestStmt = db.prepare("SELECT MIN(timestamp) as oldest FROM events");
    const newestStmt = db.prepare("SELECT MAX(timestamp) as newest FROM events");
    const oldestResult = oldestStmt.get() as { oldest: number | null };
    const newestResult = newestStmt.get() as { newest: number | null };

    return {
      fileSizeBytes,
      fileSizeMB,
      totalResources,
      totalEvents,
      oldestEventTimestamp: oldestResult.oldest,
      newestEventTimestamp: newestResult.newest,
      databasePath: dbPath,
    };
  } finally {
    db.close();
  }
};

// Side effect: cleanup old events (delete events older than N days)
export const cleanupOldEvents = (
  days: number
): { deletedEvents: number; deletedResources: number } => {
  if (!Number.isFinite(days) || days < 0) {
    throw new Error(`Invalid days value: ${days}. Must be a non-negative number`);
  }
  const { db } = openDatabase();

  try {
    const cutoffTime = Date.now() - days * 24 * 60 * 60 * 1000;

    // Delete old events
    const deleteEventsStmt = db.prepare("DELETE FROM events WHERE timestamp < ?");
    const eventsResult = deleteEventsStmt.run(cutoffTime);
    const deletedEvents = eventsResult.changes || 0;

    // Delete orphaned resources that have neither events nor highlights
    const deleteResourcesStmt = db.prepare(`
      DELETE FROM resources
      WHERE id NOT IN (SELECT DISTINCT resource_id FROM events)
        AND id NOT IN (SELECT DISTINCT resource_id FROM highlights)
    `);
    const resourcesResult = deleteResourcesStmt.run();
    const deletedResources = resourcesResult.changes || 0;

    return { deletedEvents, deletedResources };
  } finally {
    db.close();
  }
};

// Side effect: clear all events and resources from database
export const clearDatabase = (): void => {
  const { db } = openDatabase();

  try {
    // Delete all events first (due to foreign key constraints)
    db.exec("DELETE FROM events");
    // Delete all resources
    db.exec("DELETE FROM resources");
    // Vacuum to reclaim space
    db.exec("VACUUM");
  } finally {
    db.close();
  }
};
