import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Every `/api/...` path the app asks for has a route in `src/app/api`.
 *
 * A route file once stayed out of a commit (a local ignore rule swallowed it),
 * so the app shipped calling a 404 while every test passed on the machine that
 * had the file. CI checks out only what was committed, so this fails there.
 */

const ROOT = join(__dirname, "..", "..", "..");
const SRC = join(ROOT, "src");
const API = join(SRC, "app", "api");
const PATH = /["'`](\/api\/[A-Za-z0-9_\-/]+)/g;
/** Paths on other services, not this app: the places feed's own `/api/v1`. */
const ELSEWHERE = new Set(["/api/v1"]);

/** Whether `src/app` has a folder for `path`, a `[param]` folder standing in for any one segment. */
function served(path: string): boolean {
  let dir = join(SRC, "app");
  for (const segment of path.split("/").filter(Boolean)) {
    if (existsSync(join(dir, segment))) dir = join(dir, segment);
    else {
      const param = existsSync(dir) ? readdirSync(dir).find((name) => /^\[.+\]$/.test(name)) : undefined;
      if (param === undefined) return false;
      dir = join(dir, param);
    }
  }
  return true;
}

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });
}

function asked(): Map<string, string> {
  const paths = new Map<string, string>();
  for (const file of files(SRC)) {
    if (file.startsWith(API)) continue;
    for (const match of readFileSync(file, "utf8").matchAll(PATH)) {
      const path = match[1]!.replace(/\/+$/, "");
      if (!paths.has(path)) paths.set(path, relative(ROOT, file));
    }
  }
  return paths;
}

describe("API routes", () => {
  it("serves every /api path the app asks for", () => {
    const missing = [...asked()].filter(([path]) => !ELSEWHERE.has(path) && !served(path)).map(([path, file]) => `${path} (asked by ${file})`);
    expect(missing).toEqual([]);
  });

  it("serves food runs", () => {
    expect(existsSync(join(API, "places", "runs", "route.ts"))).toBe(true);
  });
});
