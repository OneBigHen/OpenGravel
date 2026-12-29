#!/usr/bin/env node
/**
 * Puts MapLibre's worker module and the shared chunk it imports into one file
 * in `public/vendor/maplibre`.
 *
 * Why this exists: MapLibre GL v6 computes its worker URL from a *dynamic*
 * expression (`new URL(\`./${dev ? "maplibre-gl-worker-dev.mjs" : "maplibre-gl-worker.mjs"}\`,
 * import.meta.url)`), which no bundler can resolve statically. Turbopack emits
 * the worker as a hashed asset and leaves its `import "./maplibre-gl-shared.mjs"`
 * untouched, so the worker 404s; webpack resolves the URL to the page itself. In
 * both cases the map renders its background and every GeoJSON source silently
 * never finishes parsing — a blank-but-not-erroring map.
 *
 * Serving the worker from `public/` and registering it with
 * `maplibregl.setWorkerUrl` is bundler-independent.
 *
 * One file, because Safari does not ask the service worker for what a module
 * worker imports: with no signal the shared chunk was not found and a kept ride
 * opened on a blank map (2026-12-25).
 *
 * The file is committed and starts with the hashes of what it was made from;
 * `tests/unit/infrastructure/maplibre/vendored-worker.test.ts` fails if those
 * drift from the installed `maplibre-gl`, so an upgrade cannot leave a stale
 * worker behind.
 *
 * Usage: `npm run vendor:maplibre` (after changing the maplibre-gl version).
 */

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "node_modules", "maplibre-gl", "dist");
const target = path.join(root, "public", "vendor", "maplibre", "maplibre-gl-worker.mjs");
const SOURCES = ["maplibre-gl-worker.mjs", "maplibre-gl-shared.mjs"];

const { version } = JSON.parse(readFileSync(path.join(dist, "..", "package.json"), "utf8"));

/**
 * MapLibre reads a height tile from a picture (1 MB) and leaves the picture for the
 * browser to find, which Safari does late: a ride's memory grew past what iOS
 * allows (2026-12-28). The worker draws a picture only to read it, once.
 */
const RELEASE_PICTURES = `{const p=self.OffscreenCanvasRenderingContext2D?.prototype;if(p&&self.ImageBitmap){const draw=p.drawImage;p.drawImage=function(picture,...at){draw.call(this,picture,...at);if(picture instanceof ImageBitmap)picture.close()}}}`;

/** The one file, as it should be for the installed version. */
export async function workerInOneFile() {
  const made = SOURCES.map((name) => ` * ${name} sha256=${createHash("sha256").update(readFileSync(path.join(dist, name))).digest("hex")}`);
  const { outputFiles } = await build({
    entryPoints: [path.join(dist, SOURCES[0])],
    outfile: target,
    write: false,
    bundle: true,
    format: "esm",
    minify: true,
    target: "esnext",
    legalComments: "inline",
    // MapLibre's own files carry source map links to files that are not served.
    sourcemap: false,
    banner: { js: [`/* maplibre-gl ${version}, one file made by scripts/vendor-maplibre-worker.mjs from`, ...made, " */", RELEASE_PICTURES].join("\n") },
  });
  return outputFiles[0].text;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, await workerInOneFile());
  console.log(`[vendor] maplibre-gl ${version} -> ${path.relative(root, target)}`);
}
