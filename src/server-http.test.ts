// Integration tests for the HTTP server (routing + security).

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scanMarkdownFiles } from "./scanner";
import { getServerUrl, type ServerHandle, startServer } from "./server";
import type { Config } from "./types";

let server: ServerHandle;
let baseUrl: string;
let docsDir: string;
let dataDir: string;
const previousXdg = process.env.XDG_DATA_HOME;
const previousCache = process.env.XDG_CACHE_HOME;
const previousEvents = process.env.LLMD_ENABLE_EVENTS;

beforeAll(async () => {
  const root = mkdtempSync(join(tmpdir(), "llmd-http-"));
  docsDir = join(root, "docs");
  dataDir = join(root, "data");
  mkdirSync(docsDir, { recursive: true });

  // Isolate the analytics/highlights DB and the file-backup archive from the
  // real user data.
  process.env.XDG_DATA_HOME = dataDir;
  process.env.XDG_CACHE_HOME = join(root, "cache");
  process.env.LLMD_ENABLE_EVENTS = "true";

  writeFileSync(join(docsDir, "readme.md"), "# Hello\n\nThe quick brown fox.\n");
  writeFileSync(join(docsDir, "my file.md"), "# Spaced\n\ncontent\n");

  const config: Config = {
    directory: docsDir,
    port: 0,
    theme: "dark",
    open: false,
    watch: false,
    treeDepth: 5,
  };

  const files = await scanMarkdownFiles(docsDir, config.treeDepth);
  server = await startServer(config, files);
  baseUrl = getServerUrl(server);
});

afterAll(async () => {
  await server.stop();
  if (previousXdg === undefined) {
    Reflect.deleteProperty(process.env, "XDG_DATA_HOME");
  } else {
    process.env.XDG_DATA_HOME = previousXdg;
  }
  if (previousCache === undefined) {
    Reflect.deleteProperty(process.env, "XDG_CACHE_HOME");
  } else {
    process.env.XDG_CACHE_HOME = previousCache;
  }
  if (previousEvents === undefined) {
    Reflect.deleteProperty(process.env, "LLMD_ENABLE_EVENTS");
  } else {
    process.env.LLMD_ENABLE_EVENTS = previousEvents;
  }
  rmSync(join(docsDir, ".."), { recursive: true, force: true });
});

describe("Server routing", () => {
  test("serves the index page", async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  test("serves a markdown view", async () => {
    const res = await fetch(`${baseUrl}/view/readme.md`);
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain("Hello");
  });

  test("decodes percent-encoded view paths (spaces)", async () => {
    const res = await fetch(`${baseUrl}/view/my%20file.md`);
    expect(res.status).toBe(200);
  });

  test("serves the inlined favicon", async () => {
    const res = await fetch(`${baseUrl}/_favicon`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/svg+xml");
  });

  test("returns 404 for unknown routes", async () => {
    const res = await fetch(`${baseUrl}/nope`);
    expect(res.status).toBe(404);
  });
});

describe("Server security", () => {
  test("rejects path traversal on /api/markdown/raw", async () => {
    const res = await fetch(`${baseUrl}/api/markdown/raw?path=../../../../etc/passwd`);
    expect(res.status).toBe(403);
  });

  test("rejects cross-origin API requests", async () => {
    const res = await fetch(`${baseUrl}/api/events`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "http://evil.example.com" },
      body: JSON.stringify({ type: "view", path: "readme.md", resourceType: "file" }),
    });
    expect(res.status).toBe(403);
  });
});

describe("Highlights API", () => {
  test("full create -> read -> delete lifecycle", async () => {
    const create = await fetch(`${baseUrl}/api/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        resourcePath: "readme.md",
        exact: "brown fox",
        prefix: "quick ",
        suffix: ".",
      }),
    });
    expect(create.status).toBe(201);
    const { id } = (await create.json()) as { id: string };
    expect(id).toBeTruthy();

    const list = await fetch(
      `${baseUrl}/api/highlights/resource?path=${encodeURIComponent("readme.md")}`
    );
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { highlights: Array<{ id: string }> };
    expect(listed.highlights.some((h) => h.id === id)).toBe(true);

    // Deleting a non-existent id returns 404 (off-by-one regression guard).
    const missing = await fetch(`${baseUrl}/api/highlights/does-not-exist`, { method: "DELETE" });
    expect(missing.status).toBe(404);

    // Deleting the real id succeeds and actually removes it.
    const del = await fetch(`${baseUrl}/api/highlights/${id}`, { method: "DELETE" });
    expect(del.status).toBe(204);

    const after = await fetch(
      `${baseUrl}/api/highlights/resource?path=${encodeURIComponent("readme.md")}`
    );
    const remaining = (await after.json()) as { highlights: unknown[] };
    expect(remaining.highlights).toHaveLength(0);
  });

  const createHighlight = (body: unknown): Promise<Response> =>
    fetch(`${baseUrl}/api/highlights`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  test("highlights a file whose name needs percent-encoding", async () => {
    const create = await createHighlight({ resourcePath: "my file.md", exact: "content" });
    expect(create.status).toBe(201);

    const list = await fetch(
      `${baseUrl}/api/highlights/resource?path=${encodeURIComponent("my file.md")}`
    );
    const listed = (await list.json()) as { highlights: Array<{ exact: string }> };
    expect(listed.highlights.map((h) => h.exact)).toEqual(["content"]);
  });

  test("highlights a file added after the server started", async () => {
    writeFileSync(join(docsDir, "late.md"), "# Late\n\nAdded later.\n");

    const create = await createHighlight({ resourcePath: "late.md", exact: "Added later." });
    expect(create.status).toBe(201);
  });

  test("rejects invalid create requests with a descriptive error", async () => {
    const blank = await createHighlight({ resourcePath: "readme.md", exact: "  " });
    expect(blank.status).toBe(400);
    expect(((await blank.json()) as { error: string }).error).toContain("exact");

    const missingFile = await createHighlight({ resourcePath: "missing.md", exact: "x" });
    expect(missingFile.status).toBe(404);

    const outside = await createHighlight({ resourcePath: "../outside.md", exact: "x" });
    expect(outside.status).toBe(403);
  });

  test("edits and clears a highlight's note", async () => {
    const create = await createHighlight({ resourcePath: "readme.md", exact: "Hello", notes: "a" });
    const { id } = (await create.json()) as { id: string };

    const patchNote = (target: string, body: unknown): Promise<Response> =>
      fetch(`${baseUrl}/api/highlights/${target}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const readNote = async (): Promise<string | null | undefined> => {
      const list = await fetch(`${baseUrl}/api/highlights/resource?path=readme.md`);
      const { highlights } = (await list.json()) as {
        highlights: Array<{ id: string; notes: string | null }>;
      };
      return highlights.find((h) => h.id === id)?.notes;
    };

    expect((await patchNote(id, { notes: " edited " })).status).toBe(204);
    expect(await readNote()).toBe("edited");

    expect((await patchNote(id, { notes: null })).status).toBe(204);
    expect(await readNote()).toBeNull();

    expect((await patchNote(id, {})).status).toBe(400);
    expect((await patchNote(id, { notes: 5 })).status).toBe(400);
    expect((await patchNote("does-not-exist", { notes: "x" })).status).toBe(404);

    await fetch(`${baseUrl}/api/highlights/${id}`, { method: "DELETE" });
  });

  test("highlights page deep-links to each highlight and flags stale ones", async () => {
    const found = await createHighlight({ resourcePath: "readme.md", exact: "quick brown" });
    const gone = await createHighlight({ resourcePath: "readme.md", exact: "slow green turtle" });
    const { id: foundId } = (await found.json()) as { id: string };
    const { id: goneId } = (await gone.json()) as { id: string };

    const page = await (await fetch(`${baseUrl}/highlights`)).text();
    expect(page).toContain(`href="/view/readme.md#highlight-${foundId}"`);
    expect(page).not.toContain(`#highlight-${goneId}`);
    expect(page).toContain("highlight-card-stale");

    for (const id of [foundId, goneId]) {
      await fetch(`${baseUrl}/api/highlights/${id}`, { method: "DELETE" });
    }
  });
});

describe("Server shutdown", () => {
  test("closes connections with incomplete request bodies", async () => {
    const config: Config = {
      directory: docsDir,
      port: 0,
      theme: "dark",
      open: false,
      watch: false,
      treeDepth: 5,
    };
    const files = await scanMarkdownFiles(docsDir, config.treeDepth);
    const shutdownServer = await (async (): Promise<ServerHandle> => {
      const eventsSetting = process.env.LLMD_ENABLE_EVENTS;
      process.env.LLMD_ENABLE_EVENTS = "false";
      try {
        return await startServer(config, files);
      } finally {
        if (eventsSetting === undefined) {
          Reflect.deleteProperty(process.env, "LLMD_ENABLE_EVENTS");
        } else {
          process.env.LLMD_ENABLE_EVENTS = eventsSetting;
        }
      }
    })();
    let socket: Socket | undefined;
    let stopPromise: Promise<void> | undefined;

    try {
      socket = createConnection({ host: shutdownServer.hostname, port: shutdownServer.port });
      await once(socket, "connect");

      socket.write(
        [
          "POST /shutdown-test HTTP/1.1",
          `Host: ${shutdownServer.hostname}:${shutdownServer.port}`,
          "Content-Type: application/json",
          "Content-Length: 100",
          "Connection: keep-alive",
          "",
          "{",
        ].join("\r\n")
      );
      await once(socket, "data");

      stopPromise = shutdownServer.stop();
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const boundedStop = Promise.race([
        stopPromise,
        new Promise<never>((_, reject) => {
          timeout = setTimeout(
            () => reject(new Error("Server shutdown timed out with an active request")),
            1000
          );
        }),
      ]);

      try {
        await boundedStop;
      } finally {
        if (timeout) {
          clearTimeout(timeout);
        }
      }
    } finally {
      socket?.destroy();
      await (stopPromise ?? shutdownServer.stop());
    }
  });
});
