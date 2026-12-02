// Tests for event tracking service

import { beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { initEventService } from "./events";
import { createHighlight, getHighlightsByDirectory, getResourceByPath } from "./highlights";
import type { Config } from "./types";

// Test fixture directory
const TEST_DIR = join(import.meta.dir, "../test-fixtures/events-test");

// Helper: create test config
const createTestConfig = (directory: string): Config => ({
  directory,
  port: 0,
  theme: "dark",
  open: false,
  watch: false,
  treeDepth: 5,
});

// Helper: setup test directory with markdown files
const setupTestDirectory = (): void => {
  // Clean up if exists
  if (existsSync(TEST_DIR)) {
    rmSync(TEST_DIR, { recursive: true, force: true });
  }

  // Create test structure
  mkdirSync(TEST_DIR, { recursive: true });
  mkdirSync(join(TEST_DIR, "docs"), { recursive: true });
  mkdirSync(join(TEST_DIR, "node_modules"), { recursive: true });

  // Create test markdown files
  writeFileSync(join(TEST_DIR, "README.md"), "# Test");
  writeFileSync(join(TEST_DIR, "docs", "guide.md"), "# Guide");
  writeFileSync(join(TEST_DIR, "docs", "api.md"), "# API");
  writeFileSync(join(TEST_DIR, "node_modules", "ignored.md"), "# Ignored");
};

// Helper: cleanup test directory
const cleanupTestDirectory = (): void => {
  if (existsSync(TEST_DIR)) {
    rmSync(TEST_DIR, { recursive: true, force: true });
  }
};

describe("Event Service", () => {
  beforeEach(() => {
    setupTestDirectory();
  });

  test("should initialize by default when LLMD_ENABLE_EVENTS is not set (opt-out)", () => {
    // Events are enabled by default (opt-out)
    Reflect.deleteProperty(process.env, "LLMD_ENABLE_EVENTS");
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    expect(service).not.toBeNull();
    service?.close();

    Reflect.deleteProperty(process.env, "LLMD_ENABLE_EVENTS");
    cleanupTestDirectory();
  });

  test("should initialize database and scan resources", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    expect(service).not.toBeNull();

    // Wait for scanning to complete
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const analytics = await service!.getAnalytics();

    // Should have root dir + docs subdir + 3 markdown files (excluding node_modules)
    expect(analytics.totalResources).toBeGreaterThanOrEqual(5);
    expect(analytics.totalEvents).toBe(0); // No events recorded yet
    expect(analytics.zeroViews).toHaveLength(3); // All 3 files unviewed

    service!.close();
    cleanupTestDirectory();
  });

  test("should record view events", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    // Wait for scanning
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Record view event
    const filePath = join(TEST_DIR, "README.md");
    service!.recordEvent("view", filePath, "file");

    // Give it a moment to process
    await new Promise((resolve) => setTimeout(resolve, 100));

    const analytics = await service!.getAnalytics();

    expect(analytics.totalEvents).toBe(1); // Just the view event
    expect(analytics.mostViewed).toHaveLength(1);
    expect(analytics.mostViewed[0]?.name).toBe("README.md");
    expect(analytics.mostViewed[0]?.views).toBe(1);
    expect(analytics.zeroViews).toHaveLength(2); // 2 files still unviewed

    service!.close();
    cleanupTestDirectory();
  });

  test("should track multiple views of same file", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    const filePath = join(TEST_DIR, "README.md");

    // Record multiple views
    service!.recordEvent("view", filePath, "file");
    service!.recordEvent("view", filePath, "file");
    service!.recordEvent("view", filePath, "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const analytics = await service!.getAnalytics();

    expect(analytics.mostViewed[0]?.views).toBe(3);

    service!.close();
    cleanupTestDirectory();
  });

  test("should get activity time series", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    const filePath = join(TEST_DIR, "README.md");
    service!.recordEvent("view", filePath, "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const timeSeries = await service!.getActivityTimeSeries(null, 7);

    expect(timeSeries).toHaveLength(7);
    expect(timeSeries[6]?.count).toBeGreaterThanOrEqual(1); // Today should have at least 1 event

    service!.close();
    cleanupTestDirectory();
  });

  test("should filter by directory", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    // View file in docs subdirectory
    const docsFile = join(TEST_DIR, "docs", "guide.md");
    service!.recordEvent("view", docsFile, "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    // Get analytics for docs subdirectory only
    const docsDir = join(TEST_DIR, "docs");
    const analytics = await service!.getAnalytics(docsDir);

    expect(analytics.mostViewed).toHaveLength(1);
    expect(analytics.mostViewed[0]?.name).toBe("guide.md");

    service!.close();
    cleanupTestDirectory();
  });

  test("should ignore node_modules directory", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    const analytics = await service!.getAnalytics();

    // node_modules/ignored.md should not be in resources
    const hasIgnored = analytics.zeroViews.some((doc) => doc.name === "ignored.md");
    expect(hasIgnored).toBe(false);

    service!.close();
    cleanupTestDirectory();
  });

  test("should queue events during scanning", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    // Record event immediately (before scan completes)
    const filePath = join(TEST_DIR, "README.md");
    service!.recordEvent("view", filePath, "file");

    // Wait for scanning to complete and queue to process
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const analytics = await service!.getAnalytics();

    // Event should have been queued and then processed
    expect(analytics.totalEvents).toBe(1); // Queued view event
    expect(analytics.mostViewed).toHaveLength(1);

    service!.close();
    cleanupTestDirectory();
  });

  test("should handle non-existent files gracefully", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Record event for non-existent file (should create resource)
    const fakePath = join(TEST_DIR, "nonexistent.md");
    service!.recordEvent("view", fakePath, "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const analytics = await service!.getAnalytics();

    // Should still have recorded the event
    expect(analytics.totalEvents).toBe(1); // Just the view event

    service!.close();
    cleanupTestDirectory();
  });

  test("should return empty analytics for empty directory", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    const emptyDir = join(TEST_DIR, "empty");
    mkdirSync(emptyDir, { recursive: true });

    const config = createTestConfig(emptyDir);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    const analytics = await service!.getAnalytics();

    expect(analytics.totalResources).toBe(1); // Just the root dir
    expect(analytics.totalEvents).toBe(0); // No events yet
    expect(analytics.mostViewed).toHaveLength(0);
    expect(analytics.zeroViews).toHaveLength(0);

    service!.close();
    rmSync(emptyDir, { recursive: true, force: true });
    cleanupTestDirectory();
  });

  test("should get database statistics", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Record some events
    service!.recordEvent("view", join(TEST_DIR, "README.md"), "file");
    service!.recordEvent("view", join(TEST_DIR, "docs", "guide.md"), "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const stats = await service!.getDatabaseStats();

    expect(stats.totalResources).toBeGreaterThan(0);
    expect(stats.totalEvents).toBe(2);
    expect(stats.fileSizeBytes).toBe(0); // In-memory database has no file size
    expect(stats.fileSizeMB).toBe("0.00");
    expect(stats.databasePath).toBe(":memory:");
    expect(stats.oldestEventTimestamp).toBeTypeOf("number");
    expect(stats.newestEventTimestamp).toBeTypeOf("number");

    service!.close();
    cleanupTestDirectory();
  });

  test("should cleanup old events", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Record some events
    service!.recordEvent("view", join(TEST_DIR, "README.md"), "file");
    service!.recordEvent("view", join(TEST_DIR, "docs", "guide.md"), "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const statsBefore = await service!.getDatabaseStats();
    expect(statsBefore.totalEvents).toBe(2);

    // Clean up events older than 0 days (should delete all)
    const result = await service!.cleanupOldEvents(0);

    expect(result.deletedEvents).toBe(2);
    expect(result.deletedResources).toBeGreaterThan(0); // Orphaned resources should be deleted

    const statsAfter = await service!.getDatabaseStats();
    expect(statsAfter.totalEvents).toBe(0);

    service!.close();
    cleanupTestDirectory();
  });

  test("should clear database", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await new Promise((resolve) => setTimeout(resolve, 1000));

    // Record some events
    service!.recordEvent("view", join(TEST_DIR, "README.md"), "file");
    service!.recordEvent("view", join(TEST_DIR, "docs", "guide.md"), "file");

    await new Promise((resolve) => setTimeout(resolve, 100));

    const statsBefore = await service!.getDatabaseStats();
    expect(statsBefore.totalEvents).toBe(2);
    expect(statsBefore.totalResources).toBeGreaterThan(0);

    // Clear database
    await service!.clearDatabase();

    const statsAfter = await service!.getDatabaseStats();
    expect(statsAfter.totalEvents).toBe(0);
    expect(statsAfter.totalResources).toBe(0);

    service!.close();
    cleanupTestDirectory();
  });

  test("cleanupOldEvents preserves resources with highlights", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await service!.getAnalytics();
    const readmePath = join(TEST_DIR, "README.md");
    const db = service!.getDatabase();
    const resource = getResourceByPath(db, readmePath);
    expect(resource).not.toBeNull();

    createHighlight({
      db,
      resourceId: resource!.id,
      exact: "Test",
      prefix: "",
      suffix: "",
    });

    await service!.cleanupOldEvents(0);

    const remaining = getHighlightsByDirectory(db, TEST_DIR);
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.exact).toBe("Test");

    service!.close();
    cleanupTestDirectory();
  });

  test("getAnalytics(null) returns all history and directory filter avoids sibling collisions", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const siblingDir = join(TEST_DIR, "docs2");
    mkdirSync(siblingDir, { recursive: true });
    writeFileSync(join(siblingDir, "other.md"), "# Other");

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await service!.getAnalytics();
    service!.recordEvent("view", join(TEST_DIR, "docs", "guide.md"), "file");
    service!.recordEvent("view", join(siblingDir, "other.md"), "file");

    // Insert an event from an unrelated directory to verify All History (`null`).
    const externalPath = "/tmp/other-project/notes.md";
    service!.recordEvent("view", externalPath, "file");

    const docsAnalytics = await service!.getAnalytics(join(TEST_DIR, "docs"));
    expect(docsAnalytics.mostViewed.map((d) => d.name)).toEqual(["guide.md"]);

    const allHistory = await service!.getAnalytics(null);
    expect(allHistory.mostViewed.map((d) => d.path)).toContain(externalPath);
    expect(allHistory.mostViewed.map((d) => d.name)).toContain("guide.md");
    expect(allHistory.totalViewedDocuments).toBe(3);

    service!.close();
    cleanupTestDirectory();
  });

  test("cleanupOldEvents rejects negative days", async () => {
    process.env.LLMD_ENABLE_EVENTS = "true";
    setupTestDirectory();

    const config = createTestConfig(TEST_DIR);
    const service = initEventService(config, ":memory:");

    await expect(service!.cleanupOldEvents(-5)).rejects.toThrow("non-negative");

    service!.close();
    cleanupTestDirectory();
  });
});
