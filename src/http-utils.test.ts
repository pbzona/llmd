import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isLocalRequest, parseJsonBody, parseRequestUrl, resolveSafePath } from "./http-utils";

const ROOT = "/srv/docs";

describe("resolveSafePath", () => {
  test("resolves a relative path within the root", () => {
    expect(resolveSafePath(ROOT, "guide.md")).toBe("/srv/docs/guide.md");
  });

  test("resolves nested relative paths", () => {
    expect(resolveSafePath(ROOT, "a/b/c.md")).toBe("/srv/docs/a/b/c.md");
  });

  test("allows absolute paths that stay within the root", () => {
    expect(resolveSafePath(ROOT, "/srv/docs/guide.md")).toBe("/srv/docs/guide.md");
  });

  test("rejects traversal escaping the root", () => {
    expect(resolveSafePath(ROOT, "../../etc/passwd")).toBeNull();
  });

  test("rejects absolute paths outside the root", () => {
    expect(resolveSafePath(ROOT, "/etc/passwd")).toBeNull();
  });

  test("rejects sibling-prefix collisions", () => {
    expect(resolveSafePath(ROOT, "/srv/docs-secret/x.md")).toBeNull();
  });

  test("resolves the root itself", () => {
    expect(resolveSafePath(ROOT, ".")).toBe("/srv/docs");
  });

  test("rejects symlinks escaping the served root", () => {
    const base = mkdtempSync(join(tmpdir(), "llmd-safe-path-"));
    const rootDir = join(base, "docs");
    const secretFile = join(base, "secret.md");
    mkdirSync(rootDir, { recursive: true });
    writeFileSync(secretFile, "top secret");
    symlinkSync(secretFile, join(rootDir, "escape.md"));

    try {
      expect(resolveSafePath(rootDir, "escape.md")).toBeNull();
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("parseRequestUrl", () => {
  test("parses a normal request URL", () => {
    const req = {
      url: "/view/readme.md?x=1",
      headers: { host: "localhost:3000" },
    } as IncomingMessage;
    const parsed = parseRequestUrl(req);
    expect(parsed?.pathname).toBe("/view/readme.md");
    expect(parsed?.searchParams.get("x")).toBe("1");
  });

  test("returns null for a malformed Host header", () => {
    const req = { url: "/", headers: { host: "bad host name" } } as IncomingMessage;
    expect(parseRequestUrl(req)).toBeNull();
  });
});

describe("parseJsonBody", () => {
  test("preserves multi-byte UTF-8 characters split across chunks", async () => {
    const emitter = new EventEmitter();
    const fakeReq = Object.assign(emitter, {
      off: emitter.off.bind(emitter),
      resume: () => {
        // No-op stub for IncomingMessage.resume
      },
    }) as unknown as IncomingMessage;

    const payload = Buffer.from(JSON.stringify({ text: "hello 🎉 世界 — café" }), "utf-8");
    const splitAt = payload.indexOf(Buffer.from("🎉")) + 2;

    const promise = parseJsonBody(fakeReq);
    emitter.emit("data", payload.subarray(0, splitAt));
    emitter.emit("data", payload.subarray(splitAt));
    emitter.emit("end");

    const parsed = (await promise) as { text: string };
    expect(parsed.text).toBe("hello 🎉 世界 — café");
  });
});

// Minimal IncomingMessage stub for header-based checks.
const reqWith = (headers: Record<string, string | undefined>): IncomingMessage =>
  ({ headers }) as unknown as IncomingMessage;

describe("isLocalRequest", () => {
  test("accepts a loopback host with no origin", () => {
    expect(isLocalRequest(reqWith({ host: "localhost:8080" }))).toBe(true);
    expect(isLocalRequest(reqWith({ host: "127.0.0.1:8080" }))).toBe(true);
  });

  test("rejects a non-loopback host (DNS rebinding)", () => {
    expect(isLocalRequest(reqWith({ host: "evil.example.com" }))).toBe(false);
  });

  test("rejects a cross-origin request", () => {
    expect(
      isLocalRequest(reqWith({ host: "localhost:8080", origin: "http://evil.example.com" }))
    ).toBe(false);
  });

  test("accepts a same-origin loopback request", () => {
    expect(
      isLocalRequest(reqWith({ host: "localhost:8080", origin: "http://localhost:8080" }))
    ).toBe(true);
  });

  test("rejects a request with no host header", () => {
    expect(isLocalRequest(reqWith({}))).toBe(false);
  });
});
