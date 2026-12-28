/** River levels (USGS) and today's severe storm risk (NOAA Storm Prediction Center) as map layers. Both free, no key. */

import type { InfoFeature, LngLat } from "@/application/map-layers";
import type { LayerProvider } from "@/server/map-layers/providers";
import { LEVEL_WORDS, riverGauges, type RiverLevel } from "@/server/rivers/gauges";

const LEVEL_COLORS: Readonly<Record<RiverLevel, string>> = { "very-high": "#8e2f8a", high: "#2b77b0", normal: "#4f8a5b", low: "#c39a4e", "very-low": "#a34d38" };
const MOST_GAUGES = 150;

const withDeadline = (signal: AbortSignal | undefined): AbortSignal => (signal === undefined ? AbortSignal.timeout(9_000) : AbortSignal.any([signal, AbortSignal.timeout(9_000)]));

export const riversProvider: LayerProvider = {
  id: "rivers", layers: ["river-levels"], ttlMs: 20 * 60_000,
  async load(bounds, _layers, context) {
    const near = { lat: (bounds.south + bounds.north) / 2, lon: (bounds.west + bounds.east) / 2 };
    const gauges = await riverGauges(bounds, { near, most: MOST_GAUGES }, { fetch: context.fetch, now: context.now ?? Date.now }, withDeadline(context.signal));
    return gauges.map(({ id, name, level, coordinate }): InfoFeature => ({
      id: `usgs:${id}`, layerId: "river-levels", name, detail: LEVEL_WORDS[level], weight: null, color: LEVEL_COLORS[level],
      geometry: { type: "Point", coordinates: [coordinate.lon, coordinate.lat] },
    }));
  },
};

const OUTLOOK = "https://www.spc.noaa.gov/products/outlook/day1otlk_cat.nolyr.geojson";
/** NOAA's own steps, least first, in its words and ours. */
const RISKS: Readonly<Record<string, { readonly name: string; readonly detail: string; readonly color: string }>> = {
  TSTM: { name: "Thunderstorms possible", detail: "Ordinary storms: lightning and heavy rain, little sign of worse.", color: "#7da67d" },
  MRGL: { name: "Severe storms: marginal risk", detail: "Step 1 of 5. A few severe storms, short and scattered.", color: "#3f7f3f" },
  SLGT: { name: "Severe storms: slight risk", detail: "Step 2 of 5. Scattered severe storms: strong wind and hail.", color: "#c9a400" },
  ENH: { name: "Severe storms: enhanced risk", detail: "Step 3 of 5. Many severe storms, some of them long-lived.", color: "#d9772b" },
  MDT: { name: "Severe storms: moderate risk", detail: "Step 4 of 5. Widespread severe storms. A day to leave the bike home.", color: "#c62f2f" },
  HIGH: { name: "Severe storms: high risk", detail: "Step 5 of 5. An outbreak is expected. Do not ride.", color: "#b02ab0" },
};

type Fields = Readonly<Record<string, unknown>>;
const fields = (value: unknown): Fields => (typeof value === "object" && value !== null ? value as Fields : {});
const isRing = (ring: unknown): ring is readonly LngLat[] => Array.isArray(ring) && ring.length >= 4 && ring.every((at: unknown) => Array.isArray(at) && Number.isFinite(at[0]) && Number.isFinite(at[1]));

export function parseStormOutlook(payload: unknown, now: number): readonly InfoFeature[] {
  const areas = fields(payload)["features"];
  if (!Array.isArray(areas)) throw new Error("Storm outlook in another shape");
  return areas.map(fields).flatMap((area): InfoFeature[] => {
    const said = fields(area["properties"]), geometry = fields(area["geometry"]);
    const label = String(said["LABEL"] ?? ""), risk = RISKS[label];
    const until = Date.parse(String(said["EXPIRE_ISO"] ?? ""));
    // Yesterday's outlook says nothing about today, and an unread one must not look like a quiet day.
    if (!(until > now)) throw new Error("Storm outlook has run out");
    if (risk === undefined) return [];
    const polygons: unknown[] = geometry["type"] === "Polygon" ? [geometry["coordinates"]] : geometry["type"] === "MultiPolygon" && Array.isArray(geometry["coordinates"]) ? geometry["coordinates"] : [];
    return polygons.flatMap((polygon, nth): InfoFeature[] => (Array.isArray(polygon) && polygon.length > 0 && polygon.every(isRing)
      ? [{ id: `spc:${label}:${nth}`, layerId: "storm-risk", ...risk, weight: null, geometry: { type: "Polygon", coordinates: polygon as readonly (readonly LngLat[])[] } }] : []));
  });
}

export const stormRiskProvider: LayerProvider = {
  id: "storm-risk", layers: ["storm-risk"], ttlMs: 15 * 60_000,
  async load(_bounds, _layers, context) {
    const response = await context.fetch(OUTLOOK, { signal: withDeadline(context.signal), headers: { accept: "application/json", "user-agent": "OpenGravel route planner (map layers)" } });
    if (!response.ok) throw new Error(`SPC ${response.status}`);
    return parseStormOutlook(await response.json(), (context.now ?? Date.now)());
  },
};
