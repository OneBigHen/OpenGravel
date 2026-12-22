/**
 * Measures surface and curves on each ready-made ride's own line and writes them
 * into the catalog (`data/catalog/routes.json.gz`).
 *
 * The figures the catalog came with were measured on a reroute through at most six
 * points of each ride: a smoother, more paved road than the one the rider gets.
 *
 *   GRAPHHOPPER_URL=http://127.0.0.1:18989 npx tsx scripts/measure-catalog-rides.mts [--write]
 */

import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync, gzipSync } from "node:zlib";

import { decodeCatalogPolyline } from "@/application/explore/catalog-build";
import type { RoadsAlong } from "@/application/planner/line-turns";
import { curvatureLabel, surfaceMixLabel, surfaceShares } from "@/application/roads/engine-road-evidence";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { matchLine, roadEvidence, roadsAlong } from "@/server/line-turns/line-turns";

const FILE = "data/catalog/routes.json.gz";
/** A piece the router cannot follow is cut in two until it is this short. */
const SHORTEST_PIECE_METERS = 1_500;
const MEASURED = "Surface and curvature are measured along the ride's own line, from OpenStreetMap roads.";
const UNKNOWN = "Surface and curvature are unknown because the ride mostly follows roads the route service does not know.";

interface CatalogRide {
  name: string;
  geometryPolyline: string;
  surfaceSummary?: string;
  curvatureSummary?: string;
  evidenceNote: string;
  provenanceDetail: string;
}

const lengthOf = (line: readonly Coordinate[]): number => line.slice(1).reduce((sum, point, index) => sum + haversine(line[index]!, point), 0);

/** The line with road facts; whatever the router cannot follow carries none. */
async function roadsOf(line: readonly Coordinate[]): Promise<RoadsAlong> {
  // Too slow is too long a piece; a router that is down fails again below and stops the run.
  const { status, path } = await matchLine(line).catch((error: Error) => {
    if (error.name === "TimeoutError") return { status: 408, path: undefined };
    throw error;
  });
  if (status >= 500) throw new Error(`The router answered ${status}.`);
  const roads = path === undefined ? null : roadsAlong(line, path);
  if (roads !== null) return roads;
  if (line.length < 4 || lengthOf(line) < SHORTEST_PIECE_METERS) return { geometry: line, details: {}, road: line };
  const middle = Math.floor(line.length / 2);
  const first = await roadsOf(line.slice(0, middle + 1));
  const second = await roadsOf(line.slice(middle));
  const offset = first.geometry.length - 1;
  const names = new Set([...Object.keys(first.details), ...Object.keys(second.details)]);
  return {
    geometry: [...first.geometry, ...second.geometry.slice(1)],
    road: [...first.road, ...second.road],
    details: Object.fromEntries([...names].map((name) => [name, [
      ...(first.details[name] ?? []), ...(second.details[name] ?? []).map(([from, to, value]) => [from + offset, to + offset, value] as const),
    ]])),
  };
}

const rides = JSON.parse(gunzipSync(readFileSync(FILE)).toString()) as CatalogRide[];
for (const ride of rides) {
  const roads = await roadsOf(decodeCatalogPolyline(ride.geometryPolyline));
  const evidence = roadEvidence(roads);
  const surface = surfaceMixLabel(evidence["surfaceMix"]);
  const known = surface !== null && surface !== "Surface mostly unknown";
  const unknown = surfaceShares(evidence["surfaceMix"])?.unknown ?? 1;
  const curves = curvatureLabel(evidence["curvature"]);
  console.log([ride.name, ride.surfaceSummary, surface, `${Math.round(unknown * 100)}% unknown`, ride.curvatureSummary, curves].join(" | "));
  // Neither figure describes a ride whose roads are mostly not known.
  if (known) ride.surfaceSummary = surface;
  else delete ride.surfaceSummary;
  if (known && curves !== null) ride.curvatureSummary = curves;
  else delete ride.curvatureSummary;
  const note = known ? MEASURED : UNKNOWN;
  ride.provenanceDetail = ride.provenanceDetail.replace(ride.evidenceNote, note);
  ride.evidenceNote = note;
}
if (process.argv.includes("--write")) writeFileSync(FILE, gzipSync(JSON.stringify(rides), { level: 9 }));
