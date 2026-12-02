// Shared HTTP helpers used by the server and its route handlers.

import { realpathSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { basename, dirname, isAbsolute, resolve, sep } from "node:path";

// Maximum accepted request body size (1 MB) to bound memory usage.
const MAX_BODY_BYTES = 1024 * 1024;

// Loopback host names that identify a local request.
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

// Regex to strip a trailing ":port" from a Host header value.
const PORT_SUFFIX_REGEX = /:\d+$/;

// Helper: send a JSON response. A 204 response is sent without a body per RFC 9110.
export const sendJson = (res: ServerResponse, statusCode: number, data: unknown): void => {
  if (statusCode === 204) {
    res.writeHead(204);
    res.end();
    return;
  }
  res.writeHead(statusCode, { "Content-Type": "application/json" });
  res.end(JSON.stringify(data));
};

// Helper: send a raw response with explicit headers.
export const sendResponse = (
  res: ServerResponse,
  statusCode: number,
  headers: Record<string, string>,
  body: string
): void => {
  res.writeHead(statusCode, headers);
  res.end(body);
};

// Helper: send a plain-text response.
export const sendText = (res: ServerResponse, statusCode: number, message: string): void => {
  sendResponse(res, statusCode, { "Content-Type": "text/plain" }, message);
};

// Pure function: safely parse a request URL, returning null when the URL or
// Host header is malformed.
export const parseRequestUrl = (req: IncomingMessage): URL | null => {
  const host = req.headers.host || "localhost";
  try {
    return new URL(req.url ?? "/", `http://${host}`);
  } catch {
    return null;
  }
};

// Helper: parse a JSON request body, rejecting bodies that exceed the size cap.
export const parseJsonBody = async (req: IncomingMessage): Promise<unknown> =>
  new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;

    const onData = (chunk: Buffer): void => {
      if (settled) {
        return;
      }
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        settled = true;
        req.off("data", onData);
        req.resume();
        reject(new Error("Request body too large"));
        return;
      }
      chunks.push(chunk);
    };

    req.on("data", onData);
    req.on("end", () => {
      if (settled) {
        return;
      }
      settled = true;
      try {
        const body = Buffer.concat(chunks).toString("utf-8");
        resolvePromise(body ? JSON.parse(body) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", (err) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(err);
    });
  });

// Pure function: extract the hostname (without port) from a Host header value.
const hostnameFromHeader = (host: string): string =>
  host.replace(PORT_SUFFIX_REGEX, "").toLowerCase();

// Pure function: determine whether a request originates from localhost.
// Guards against DNS rebinding (the Host header must be a loopback address)
// and cross-origin browser requests (the Origin header, when present, must
// also be a loopback address).
export const isLocalRequest = (req: IncomingMessage): boolean => {
  const host = req.headers.host;
  if (!(host && LOOPBACK_HOSTS.has(hostnameFromHeader(host)))) {
    return false;
  }

  const origin = req.headers.origin;
  if (!origin) {
    return true;
  }

  try {
    return LOOPBACK_HOSTS.has(new URL(origin).hostname.toLowerCase());
  } catch {
    return false;
  }
};

// Pure function: check whether `candidate` equals `root` or lies beneath it.
const isWithinRoot = (root: string, candidate: string): boolean => {
  if (candidate === root) {
    return true;
  }
  const prefix = root.endsWith(sep) ? root : root + sep;
  return candidate.startsWith(prefix);
};

// Side effect: resolve symlinks for `target` (or its nearest existing ancestor).
const resolveRealTarget = (target: string): string | null => {
  const trailing: string[] = [];
  let current = target;

  while (true) {
    try {
      const realAncestor = realpathSync(current);
      return trailing.length > 0 ? resolve(realAncestor, ...trailing) : realAncestor;
    } catch {
      const parent = dirname(current);
      if (parent === current) {
        return null;
      }
      trailing.unshift(basename(current));
      current = parent;
    }
  }
};

// Side effect: resolve a user-supplied path against a root directory,
// returning the absolute path only if it stays within the root (both lexically
// and after resolving symlinks on disk). Returns null for any path that escapes
// the root.
export const resolveSafePath = (root: string, input: string): string | null => {
  const rootResolved = resolve(root);
  const resolved = isAbsolute(input) ? resolve(input) : resolve(rootResolved, input);
  if (!isWithinRoot(rootResolved, resolved)) {
    return null;
  }

  let realRoot: string;
  try {
    realRoot = realpathSync(rootResolved);
  } catch {
    // Root does not exist on disk (e.g. virtual paths in unit tests).
    return resolved;
  }

  const realTarget = resolveRealTarget(resolved);
  if (!(realTarget && isWithinRoot(realRoot, realTarget))) {
    return null;
  }

  return resolved;
};
