// File watching functionality (functional style)

import { type FSWatcher, watch } from "node:fs";
import type { WebSocket } from "ws";
import { resolveSafePath } from "./http-utils";

// Type for tracking watched files and their subscribers
export type WatchedFile = {
  path: string;
  relativePath: string;
  watcher: FSWatcher;
  subscribers: Set<WebSocket & { files?: Set<string> }>;
};

// Map of resolved absolute file paths to their watchers and subscribers
const watchedFiles = new Map<string, WatchedFile>();

// Debounce map to avoid rapid reload triggers
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
// Retry timers for re-arming watchers after atomic editor saves
const rearmTimers = new Map<string, ReturnType<typeof setTimeout>>();

const DEBOUNCE_DELAY = 300; // ms
const REARM_RETRY_DELAY = 50; // ms
const MAX_REARM_RETRIES = 5;

// Side effect: clear any pending timers for a watched key
const clearTimersForKey = (watchKey: string): void => {
  const debounceTimer = debounceTimers.get(watchKey);
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimers.delete(watchKey);
  }

  const rearmTimer = rearmTimers.get(watchKey);
  if (rearmTimer) {
    clearTimeout(rearmTimer);
    rearmTimers.delete(watchKey);
  }
};

// Pure function: create debounced callback
const createDebouncedCallback =
  (watchKey: string, callback: () => void): (() => void) =>
  () => {
    const existingTimer = debounceTimers.get(watchKey);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      callback();
      debounceTimers.delete(watchKey);
    }, DEBOUNCE_DELAY);

    debounceTimers.set(watchKey, timer);
  };

// Side effect: broadcast a reload message to all subscribers of a file
const broadcastReload = (watchKey: string): void => {
  const watched = watchedFiles.get(watchKey);
  if (!watched) {
    return;
  }

  console.log(
    `[watcher] File changed: ${watched.relativePath}, notifying ${watched.subscribers.size} subscriber(s)`
  );

  for (const ws of watched.subscribers) {
    try {
      ws.send(JSON.stringify({ type: "reload", file: watched.relativePath }));
    } catch (err) {
      console.error("[watcher] Failed to send reload message:", err);
    }
  }
};

// Forward declaration for re-arming after atomic saves
let reArmWatcher: (fullPath: string, relativePath: string, attempt?: number) => void;

// Side effect: create an fs watcher for a file
const createWatcher = (fullPath: string, relativePath: string): FSWatcher => {
  const debouncedBroadcast = createDebouncedCallback(fullPath, () => broadcastReload(fullPath));

  const watcher = watch(fullPath, (eventType) => {
    debouncedBroadcast();

    // Editors that save atomically emit "rename": the file is replaced, so the
    // existing watch is now bound to a stale inode and must be re-established.
    if (eventType === "rename") {
      reArmWatcher(fullPath, relativePath, 0);
    }
  });

  watcher.on("error", (error) => {
    console.error(`[watcher] Error watching ${relativePath}:`, error);
  });

  return watcher;
};

// Side effect: re-establish a watch on the same path (after an atomic save).
// Retries briefly so unlink+rename atomic saves do not leave a dead watcher.
reArmWatcher = (fullPath: string, relativePath: string, attempt = 0): void => {
  const watched = watchedFiles.get(fullPath);
  if (!watched) {
    return;
  }

  const existingRearm = rearmTimers.get(fullPath);
  if (existingRearm) {
    clearTimeout(existingRearm);
    rearmTimers.delete(fullPath);
  }

  if (attempt === 0) {
    watched.watcher.close();
  }

  try {
    watched.watcher = createWatcher(fullPath, relativePath);
  } catch (err) {
    if (attempt < MAX_REARM_RETRIES) {
      const timer = setTimeout(() => {
        rearmTimers.delete(fullPath);
        reArmWatcher(fullPath, relativePath, attempt + 1);
      }, REARM_RETRY_DELAY);
      rearmTimers.set(fullPath, timer);
      return;
    }

    // File was removed or remains inaccessible; evict the dead entry so future
    // subscriptions create a fresh watcher rather than attaching to a closed one.
    console.error(`[watcher] Failed to re-arm watch for ${relativePath}:`, err);
    watchedFiles.delete(fullPath);
    clearTimersForKey(fullPath);
  }
};

// Side effect: start watching a file constrained to rootDir.
// Returns the watch key (resolved full path) on success, or null if the path
// escapes rootDir or cannot be watched.
export const watchFile = (
  rootDir: string,
  relativePath: string,
  subscriber: WebSocket & { files?: Set<string> }
): string | null => {
  const fullPath = resolveSafePath(rootDir, relativePath);
  if (!fullPath) {
    return null;
  }

  const existing = watchedFiles.get(fullPath);
  if (existing) {
    existing.subscribers.add(subscriber);
    console.log(
      `[watcher] Added subscriber to ${relativePath} (${existing.subscribers.size} total)`
    );
    return fullPath;
  }

  try {
    console.log(`[watcher] Starting watch for ${relativePath}`);
    const watcher = createWatcher(fullPath, relativePath);
    watchedFiles.set(fullPath, {
      path: fullPath,
      relativePath,
      watcher,
      subscribers: new Set([subscriber]),
    });
    return fullPath;
  } catch (err) {
    console.error(`[watcher] Failed to start watch for ${relativePath}:`, err);
    return null;
  }
};

// Side effect: stop watching a file for a specific subscriber
export const unwatchFile = (
  watchKey: string,
  subscriber: WebSocket & { files?: Set<string> }
): void => {
  const watched = watchedFiles.get(watchKey);
  if (!watched) {
    return;
  }

  watched.subscribers.delete(subscriber);
  console.log(
    `[watcher] Removed subscriber from ${watched.relativePath} (${watched.subscribers.size} remaining)`
  );

  // If no more subscribers, stop watching
  if (watched.subscribers.size === 0) {
    console.log(`[watcher] Stopping watch for ${watched.relativePath}`);
    watched.watcher.close();
    watchedFiles.delete(watchKey);
    clearTimersForKey(watchKey);
  }
};

// Side effect: cleanup all watchers (on server shutdown)
export const cleanupAllWatchers = (): void => {
  console.log(`[watcher] Cleaning up ${watchedFiles.size} watcher(s)`);

  for (const watched of watchedFiles.values()) {
    watched.watcher.close();
  }
  watchedFiles.clear();

  for (const timer of debounceTimers.values()) {
    clearTimeout(timer);
  }
  debounceTimers.clear();

  for (const timer of rearmTimers.values()) {
    clearTimeout(timer);
  }
  rearmTimers.clear();
};
