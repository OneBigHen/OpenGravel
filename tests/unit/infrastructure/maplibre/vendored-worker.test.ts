/**
 * The vendored MapLibre worker (05 §2; see `scripts/vendor-maplibre-worker.mjs`).
 *
 * MapLibre's worker URL is built from a dynamic expression, so no bundler emits a
 * loadable worker chunk. The host therefore serves one file from
 * `public/vendor/maplibre` and registers it with `setWorkerUrl`.
 *
 * Two things are worth asserting, because both fail *silently* in the browser —
 * the map draws its background and no source ever finishes loading:
 *
 * - the file was made from the installed `maplibre-gl`, so a version bump cannot
 *   leave a stale worker behind, and
 * - it imports nothing. Safari does not ask the service worker for what a module
 *   worker imports, so a second file is a blank map on a kept ride with no signal.
 */

import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import ts from "typescript";
import { describe, expect, it } from "vitest";

import { DEFAULT_WORKER_PATH } from "@/infrastructure/map/maplibre/host";

const ROOT = process.cwd();
const DIST = path.join(ROOT, "node_modules", "maplibre-gl", "dist");
const VENDOR = path.join(ROOT, "public", "vendor", "maplibre");

const WORKER = path.join(VENDOR, "maplibre-gl-worker.mjs");

const installed = existsSync(path.join(DIST, "maplibre-gl-worker.mjs"));
const vendored = existsSync(WORKER);

describe.skipIf(!installed || !vendored)("the vendored MapLibre worker", () => {
  // The bundler runs in its own process: it does not work inside a pretend browser.
  it("is exactly what the installed maplibre-gl gives, so neither an upgrade nor an edit goes unseen", () => {
    const fresh = execFileSync(process.execPath, ["--input-type=module", "-e",
      `import { workerInOneFile } from ${JSON.stringify(pathToFileURL(path.resolve("scripts/vendor-maplibre-worker.mjs")).href)}; process.stdout.write(await workerInOneFile());`],
    { encoding: "utf8", maxBuffer: 16_000_000 });
    expect(readFileSync(WORKER, "utf8") === fresh, "run `npm run vendor:maplibre`").toBe(true);
  });

  it("is whole: it imports no other file", () => {
    const source = ts.createSourceFile("worker.mjs", readFileSync(WORKER, "utf8"), ts.ScriptTarget.ESNext, false, ts.ScriptKind.JS);
    const imports = source.statements.filter((statement) => ts.isImportDeclaration(statement) || (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined));
    expect(source.statements.length).toBeGreaterThan(0);
    expect(imports).toHaveLength(0);
    expect(readdirSync(VENDOR).sort()).toEqual(["README.md", "maplibre-gl-worker.mjs"]);
  });

  it("is served from the path the host registers", () => {
    expect(DEFAULT_WORKER_PATH).toBe("/vendor/maplibre/maplibre-gl-worker.mjs");
  });
});

describe.skipIf(installed && vendored)("the vendored MapLibre worker", () => {
  it("is missing", () => {
    throw new Error(
      "public/vendor/maplibre is not populated — run `npm run vendor:maplibre`",
    );
  });
});
