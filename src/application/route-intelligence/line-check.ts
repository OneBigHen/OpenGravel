/**
 * What the road authorities say about a line nobody planned: a ready-made ride
 * is followed as it is, so it is held against the same closures, road work and
 * access rules as a planned route. It reports; it never changes the ride.
 */

import type { LngLat } from "@/application/map-layers";
import { projectAlong } from "@/application/map-layers/along";
import { thinLine } from "@/application/discover/search-area";
import { haversine } from "@/domain/geometry/analysis";
import { boundingBoxOf, indexRoute, padBox } from "@/domain/geometry/line-index";
import type { EvidenceValue } from "@/domain/evidence/types";
import type { RoadAuthorityFailureCode, RoadAuthorityVerdict, RoadAuthorityWarningCode } from "./coordinator";
import { NEAR_POINT_METERS, ON_ROAD_METERS } from "./match";
import type { RoadAuthorityGeometry } from "./types";
import type { Coordinate } from "@/domain/ride/types";

export interface LineNotice {
  readonly code: RoadAuthorityFailureCode | RoadAuthorityWarningCode;
  readonly message: string;
  /** Miles from the start to where the ride first meets it. */
  readonly mile?: number;
}

export interface LineCheck {
  readonly closures: EvidenceValue<number>;
  readonly access: EvidenceValue<number>;
  /** Worst first: what shuts the road, then what may, then the caveats. */
  readonly notices: readonly LineNotice[];
  /** Where the ride runs over what can stop it, first to last. */
  readonly blocks?: readonly LineBlock[];
  /** Where the ride runs through reported road work, first to last. */
  readonly work?: readonly LineStretch[];
}

/** A part of the ride, in meters from its start. */
export interface LineStretch { readonly fromMeters: number; readonly toMeters: number }

/** A stretch of the ride that is shut or off-limits, and the spots a way around must stay off. */
export interface LineBlock extends LineStretch {
  readonly avoid: readonly (readonly Coordinate[])[];
}

const ORDER: Readonly<Record<LineNotice["code"], number>> = {
  "road-closed": 0,
  "road-closure-reported": 1,
  "access-prohibited": 2,
  "road-restriction-on-route": 3,
  "road-work-on-route": 4,
  "seasonal-access-unverified": 5,
  "road-authority-unavailable": 6,
};
const MAX_NOTICES = 12;

const METERS_PER_MILE = 1609.344;
/** As near as the check itself asks: a point farther off is not the ride's. */
const MET_METERS = 40;

function mileOf(geometry: RoadAuthorityGeometry, line: readonly LngLat[]): number | null {
  const points = geometry.type === "point" ? [geometry.coordinate] : thinLine(geometry.coordinates, 60);
  const met = points.map((point) => projectAlong(line, [point.lon, point.lat])).filter(({ offMeters }) => offMeters <= MET_METERS);
  return met.length === 0 ? null : Math.min(...met.map(({ alongMeters }) => alongMeters)) / METERS_PER_MILE;
}

/** The ride is looked at this often along its length. */
const SAMPLE_METERS = 15;
/** A closed road is only crossed, not ridden, when the ride is on it for less. */
const RIDDEN_METERS = 30;
/** Road work under a bridge or across a junction is within reach for about 40 m of the ride, at most angles: that is not work on its road. */
const WORKED_METERS = 60;
/** Pieces of one closure this close together are one. */
const JOIN_METERS = 60;
/** Kept off the ends of a closed road, where it meets roads that are open. */
const END_METERS = 40;
const AVOID_EVERY_METERS = 200;
const AVOID_BOX_METERS = 12;
const MAX_AVOID_PER_BLOCK = 12;

function squareAround(point: Coordinate, meters: number): readonly Coordinate[] {
  const { west, south, east, north } = padBox(boundingBoxOf([point]), meters);
  return [{ lon: west, lat: south }, { lon: east, lat: south }, { lon: east, lat: north }, { lon: west, lat: north }, { lon: west, lat: south }];
}

function sampled(route: readonly Coordinate[]): readonly Sample[] {
  const out: { meters: number; point: Coordinate }[] = [];
  let travelled = 0;
  for (let index = 1; index < route.length; index += 1) {
    const [start, end] = [route[index - 1]!, route[index]!];
    const meters = haversine(start, end);
    const steps = Math.max(1, Math.ceil(meters / SAMPLE_METERS));
    for (let step = index === 1 ? 0 : 1; step <= steps; step += 1) {
      const t = step / steps;
      out.push({ meters: travelled + meters * t, point: { lon: start.lon + (end.lon - start.lon) * t, lat: start.lat + (end.lat - start.lat) * t } });
    }
    travelled += meters;
  }
  return out;
}

type Sample = { readonly meters: number; readonly point: Coordinate };

/** Where the ride is on this road or at this spot, first to last. A road only crossed is not ridden. */
function riddenOf(geometry: RoadAuthorityGeometry, samples: readonly Sample[], ridden = RIDDEN_METERS): readonly (readonly Sample[])[] {
  const road = indexRoute(geometry.type === "point" ? [geometry.coordinate] : geometry.coordinates);
  const within = geometry.type === "point" ? geometry.withinMeters ?? NEAR_POINT_METERS : ON_ROAD_METERS;
  const runs: Sample[][] = [];
  for (const sample of samples) {
    if (!road.passesWithin(sample.point, within)) continue;
    const run = runs.at(-1);
    if (run === undefined || sample.meters - run.at(-1)!.meters > JOIN_METERS) runs.push([sample]);
    else run.push(sample);
  }
  return geometry.type === "point" ? runs : runs.filter((run) => run.at(-1)!.meters - run[0]!.meters >= ridden);
}

/** The stretches of the ride on roads that can stop it. A ride that passes one twice has two. */
function blocksOf(verdict: RoadAuthorityVerdict, samples: readonly Sample[]): readonly LineBlock[] {
  return (verdict.places ?? []).filter(({ code }) => isStopping(code)).flatMap(({ geometry }) => riddenOf(geometry, samples).map((ridden): LineBlock => {
    const [fromMeters, toMeters] = [ridden[0]!.meters, ridden.at(-1)!.meters];
    if (geometry.type === "point") return { fromMeters, toMeters, avoid: [squareAround(geometry.coordinate, AVOID_BOX_METERS)] };
    const inner = ridden.filter(({ meters }) => meters >= fromMeters + END_METERS && meters <= toMeters - END_METERS);
    const from = inner.length === 0 ? [ridden[Math.floor(ridden.length / 2)]!] : inner;
    const every = Math.max(1, Math.ceil(Math.max(AVOID_EVERY_METERS / SAMPLE_METERS, from.length / MAX_AVOID_PER_BLOCK)));
    return { fromMeters, toMeters, avoid: from.filter((_, index) => index % every === 0).map(({ point }) => squareAround(point, AVOID_BOX_METERS)) };
  })).sort((left, right) => left.fromMeters - right.fromMeters);
}

/** Feeds tell one job many times, a record for each lane, side and mile of it: this close together it is one. */
const SAME_WORK_METERS = 2_000;
const MAX_WORK = 60;

function workOf(verdict: RoadAuthorityVerdict, samples: readonly Sample[]): readonly LineStretch[] {
  const all = (verdict.places ?? []).filter(({ code }) => code === "road-work-on-route")
    .flatMap(({ geometry }) => riddenOf(geometry, samples, WORKED_METERS).map((ridden): LineStretch => ({ fromMeters: Math.round(ridden[0]!.meters), toMeters: Math.round(ridden.at(-1)!.meters) })))
    .sort((left, right) => left.fromMeters - right.fromMeters);
  const jobs: LineStretch[] = [];
  for (const stretch of all) {
    const last = jobs.at(-1);
    if (last !== undefined && stretch.fromMeters - last.toMeters <= SAME_WORK_METERS) jobs[jobs.length - 1] = { fromMeters: last.fromMeters, toMeters: Math.max(last.toMeters, stretch.toMeters) };
    else jobs.push(stretch);
  }
  return jobs.slice(0, MAX_WORK);
}

export function lineCheckOf(verdict: RoadAuthorityVerdict, route: readonly Coordinate[]): LineCheck {
  const line = route.map((point): LngLat => [point.lon, point.lat]);
  const samples = (verdict.places ?? []).length === 0 ? [] : sampled(route);
  const blocks = blocksOf(verdict, samples);
  const work = workOf(verdict, samples);
  return {
    ...(blocks.length === 0 ? {} : { blocks }),
    ...(work.length === 0 ? {} : { work }),
    closures: verdict.evidence.closures,
    access: verdict.evidence.access,
    notices: [...verdict.failures, ...verdict.warnings]
      // A feed that did not answer is told by the evidence, not as news about a road.
      .filter((notice) => notice.code !== "road-authority-unavailable")
      .sort((left, right) => ORDER[left.code] - ORDER[right.code])
      .slice(0, MAX_NOTICES)
      .map((notice) => {
        const place = verdict.places?.find(({ message }) => notice.message.startsWith(message));
        const mile = place === undefined ? null : mileOf(place.geometry, line);
        return mile === null ? notice : { ...notice, mile: Math.round(mile * 10) / 10 };
      }),
  };
}

/** What can stop the ride, against what only slows it or is not known. */
export function isStopping(code: LineNotice["code"]): boolean {
  return code === "road-closed" || code === "road-closure-reported" || code === "access-prohibited";
}

/** Notices that can stop the ride, said where the rider presses Start. */
export function stoppingNotices(check: LineCheck): readonly LineNotice[] {
  return check.notices.filter(({ code }) => isStopping(code));
}

/** "Mile 31: Gun Club Road reported closed: …" */
export function noticeText({ message, mile }: LineNotice): string {
  return mile === undefined ? message : `Mile ${mile < 10 ? mile : Math.round(mile)}: ${message}`;
}

/** "Closed at mile 49, motorcycles not allowed at mile 66": every stop in one line. `null` when one has no known place. */
export function stopsInShort(notices: readonly LineNotice[]): string | null {
  if (notices.length === 0 || notices.some(({ mile }) => mile === undefined)) return null;
  const milesOf = (banned: boolean): readonly string[] =>
    [...new Set(notices.filter(({ code }) => (code === "access-prohibited") === banned).map(({ mile }) => mile!).sort((left, right) => left - right)
      .map((mile) => String(mile < 10 ? mile : Math.round(mile))))];
  const said = (miles: readonly string[]): string => {
    const shown = miles.slice(0, 3);
    const more = miles.length - shown.length;
    return more > 0 ? `mile ${shown.join(", ")} and ${more} more` : `mile ${shown.length < 2 ? shown.join("") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)!}`}`;
  };
  const [closed, banned] = [milesOf(false), milesOf(true)];
  const parts = [closed.length === 0 ? null : `closed at ${said(closed)}`, banned.length === 0 ? null : `motorcycles not allowed at ${said(banned)}`].filter((part) => part !== null).join(", ");
  return `${parts.charAt(0).toUpperCase()}${parts.slice(1)}.`;
}
