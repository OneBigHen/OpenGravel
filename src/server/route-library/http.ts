import "server-only";

import { gunzipSync } from "node:zlib";

import { rideGpx } from "@/application/route-library/gpx-out";
import { decodeIndex, INDEX_FORMAT } from "@/application/route-library/index-codec";
import { decodeLine, encodeLine, simplifyLine, splitSegments } from "@/application/route-library/geometry";
import { mapName, pickOpening, pickOpeningGravel, type OpeningRide } from "@/application/route-library/opening";
import type { CatalogEntry } from "@/application/explore/catalog";
import type { Coordinate } from "@/domain/ride/types";

import { packAsset, packManifest, packRide, packTombstone, packVersion, type PackTombstone } from "./pack";

const IMMUTABLE = "public, max-age=31536000, immutable";
const FIVE_MINUTES = "public, max-age=300";
const ONE_HOUR = "public, max-age=3600";
const JSON_TYPE = "application/json; charset=utf-8";
const RIDE_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATE_CODE = /^(?:[A-Z]{2}|NATIONAL)$/;

function notFound(message = "Not found"): Response {
  return Response.json({ error: message }, { status: 404, headers: { "cache-control": "no-store" } });
}

/** 410: the id is known, and the library has removed it. Never cached as a live ride. */
export function removedRideResponse(tombstone: PackTombstone): Response {
  return Response.json(
    {
      error: "This ride was removed from the library.",
      id: tombstone.id,
      removedAt: tombstone.removedAt,
      reason: tombstone.reason,
    },
    { status: 410, headers: { "cache-control": "no-store" } },
  );
}

/** Next owns HTTP compression and strips Content-Encoding from route handler responses. */
function packedJson(body: Buffer, version: string): Response {
  return new Response(new Uint8Array(gunzipSync(body)), {
    headers: { "content-type": JSON_TYPE, "cache-control": IMMUTABLE, etag: `"${version}"` },
  });
}

function etagMatches(request: Request, etag: string): boolean {
  const header = request.headers.get("if-none-match");
  return header !== null && header.split(",").some((candidate) => candidate.trim().replace(/^W\//, "") === etag);
}

export function manifestResponse(): Response {
  const manifest = packManifest();
  // Off is an ordinary answer, not a 404: the planner asks on every phone, and a
  // 404 puts a red "Failed to load resource" in the browser console of every
  // deployment that has no pack. The client reads no version and stays off.
  if (manifest === null) return Response.json({ available: false }, { headers: { "cache-control": "no-store" } });
  return Response.json(manifest, { headers: { "cache-control": FIVE_MINUTES } });
}

export function indexResponse(version: string, compact = false): Response {
  if (packVersion() !== version) return notFound();
  const asset = packAsset("index");
  if (asset === null) return notFound();
  if (compact) return packedJson(asset.body, `${version}-${INDEX_FORMAT}`);
  // An older app can still be open when the current pack switches to columns.
  const index = decodeIndex(JSON.parse(gunzipSync(asset.body).toString("utf8")));
  if (index === null) return notFound();
  return Response.json(index, { headers: { "cache-control": IMMUTABLE, etag: `"${version}"` } });
}

export function linesResponse(version: string, stateFile: string): Response {
  const state = stateFile.replace(/\.json$/, "");
  if (!STATE_CODE.test(state) || packVersion() !== version) return notFound();
  const asset = packAsset(`lines/${state}`);
  if (asset === null) return notFound();
  return packedJson(asset.body, version);
}

/** On the opening map a pixel is about 700 m; this is finer than a rider can see and small to send. */
const OPENING_TOLERANCE_METERS = 120;
let roads: { readonly version: string; readonly rides: readonly OpeningRide[] } | null = null;

const openingLine = (points: readonly Coordinate[]): string => encodeLine(simplifyLine(points, OPENING_TOLERANCE_METERS));

/** The library's half is worked out once per pack. */
function openingRoads(): readonly OpeningRide[] {
  const version = packVersion();
  const index = version === null ? null : packAsset("index");
  if (version === null || index === null) return [];
  if (roads?.version !== version) {
    const rows = decodeIndex(JSON.parse(gunzipSync(index.body).toString("utf8")))?.rows ?? [];
    roads = { version, rides: pickOpening(rows).flatMap((row) => {
      const longest = splitSegments(packRide(row.id)?.line ?? "").sort((a, b) => b.length - a.length)[0];
      return longest === undefined ? [] : [{ id: row.id, gravel: row.sf === "u" || row.sf === "m", name: mapName(row.n), miles: row.mi, kind: row.sf === "u" || row.sf === "m" ? "gravel" : row.t, line: openingLine(decodeLine(longest)) }];
    }) };
  }
  return roads.rides;
}

/** The rides on the map before we know where the rider is: few, real, and only their lines. A shared ride taken down is gone at once. */
export function openingResponse(shared: readonly CatalogEntry[]): Response {
  const rides = [...openingRoads(), ...pickOpeningGravel(shared).map((entry) => ({ id: entry.id, gravel: true, name: mapName(entry.name), miles: entry.distanceKm === null ? null : entry.distanceKm / 1.609344, kind: "gravel", line: openingLine(entry.geometry) }))];
  return Response.json({ rides }, { headers: { "cache-control": FIVE_MINUTES } });
}

export function rideResponse(request: Request, id: string): Response {
  const version = packVersion();
  if (version === null || !RIDE_ID.test(id)) return notFound();
  const ride = packRide(id);
  if (ride === null) {
    const tombstone = packTombstone(id);
    return tombstone === null ? notFound("That ride is not in the library.") : removedRideResponse(tombstone);
  }
  const etag = `"${version}"`;
  if (etagMatches(request, etag)) return new Response(null, { status: 304, headers: { etag, "cache-control": ONE_HOUR } });
  const segments = splitSegments(ride.line);
  const body = {
    ...ride.detail,
    precision: 5,
    ...(segments.length <= 1 ? { line: segments[0] ?? "" } : { segments }),
  };
  return Response.json(body, { headers: { "cache-control": ONE_HOUR, etag } });
}

export function gpxResponse(id: string): Response {
  if (packVersion() === null || !RIDE_ID.test(id)) return notFound();
  const ride = packRide(id);
  if (ride === null) {
    const tombstone = packTombstone(id);
    return tombstone === null ? notFound("That ride is not in the library.") : removedRideResponse(tombstone);
  }
  if (!ride.detail.track.gpxAllowed || ride.line === "") {
    return Response.json(
      {
        error: "This ride's file is not hosted here. Get the track from its source.",
        sourceName: ride.detail.credit.sourceName,
        sourceUrl: ride.detail.credit.sourceUrl,
        downloadUrl: ride.detail.track.sourceDownloadUrl,
      },
      { status: 403, headers: { "cache-control": ONE_HOUR, link: `<${ride.detail.credit.sourceUrl}>; rel="alternate"` } },
    );
  }
  return new Response(rideGpx(ride.detail, ride.line), {
    headers: {
      "content-type": "application/gpx+xml; charset=utf-8",
      "content-disposition": `attachment; filename="${ride.id}.gpx"`,
      "cache-control": ONE_HOUR,
    },
  });
}
