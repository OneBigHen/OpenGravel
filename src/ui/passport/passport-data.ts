/**
 * What the passport knows, read from the places endpoint and this device's own
 * recordings and matched here. Shared by the Passport page, My rides and the
 * planner's one-line hook.
 */

import { passportTracesFrom } from "@/application/passport/device-traces";
import { placesAlongRoute, stampTraces } from "@/application/passport/matcher";
import type { PlacesAlongRoute } from "@/application/passport/matcher";
import type { PassportPlace, PassportStamp, PassportTrace } from "@/application/passport/types";
import type { LibraryServicePort } from "@/application/library/library-service";
import type { Coordinate } from "@/domain/ride/types";
import { loadPassportPlaces } from "@/application/passport/places-source";

export type DeviceStamps =
  | { readonly status: "ready"; readonly traces: readonly PassportTrace[] }
  | { readonly status: "unavailable" };

/** The rider's recordings, or `unavailable` when this device could not be read. */
export async function readDeviceTraces(library: Pick<LibraryServicePort, "listExploreRides">): Promise<DeviceStamps> {
  if (library.listExploreRides === undefined) return { status: "unavailable" };
  try {
    return { status: "ready", traces: passportTracesFrom(await library.listExploreRides()) };
  } catch {
    return { status: "unavailable" };
  }
}

export interface PassportSnapshot {
  readonly places: readonly PassportPlace[];
  readonly stamps: readonly PassportStamp[];
  readonly traces: readonly PassportTrace[];
}

export type PassportRead =
  | { readonly status: "ready"; readonly snapshot: PassportSnapshot }
  | { readonly status: "places-unavailable" }
  | { readonly status: "rides-unavailable" };

export async function readPassport(
  library: Pick<LibraryServicePort, "listExploreRides">,
  options: { readonly fresh?: boolean } = {},
): Promise<PassportRead> {
  const [placesAnswer, device] = await Promise.all([loadPassportPlaces(options), readDeviceTraces(library)]);
  if (placesAnswer.status !== "ok") return { status: "places-unavailable" };
  if (device.status !== "ready") return { status: "rides-unavailable" };
  return { status: "ready", snapshot: { places: placesAnswer.places, traces: device.traces, stamps: stampTraces(placesAnswer.places, device.traces) } };
}

/** Where the rider last was, as far as this device knows: the start of the most recent recording. */
export function lastKnownPlace(traces: readonly PassportTrace[]): Coordinate | null {
  let latest: PassportTrace | null = null;
  for (const trace of traces) {
    if (latest === null || Date.parse(trace.riddenAt) > Date.parse(latest.riddenAt)) latest = trace;
  }
  return latest?.geometry[0] ?? null;
}

const STAMPS_TTL_MS = 60_000;
const stampMemory = new WeakMap<object, { readonly at: number; readonly read: Promise<DeviceStamps> }>();

/** Device stamps for the planner's line: read at most once a minute per library. */
export function recentDeviceStamps(library: Pick<LibraryServicePort, "listExploreRides">, places: readonly PassportPlace[]): Promise<readonly PassportStamp[] | null> {
  const held = stampMemory.get(library);
  let entry = held;
  if (entry === undefined || Date.now() - entry.at > STAMPS_TTL_MS) {
    entry = { at: Date.now(), read: readDeviceTraces(library) };
    stampMemory.set(library, entry);
  }
  return entry.read.then((device) => (device.status === "ready" ? stampTraces(places, device.traces) : null));
}

/** The planned line's passport places, or null when the places could not be read. */
export async function passportAlongLine(
  library: Pick<LibraryServicePort, "listExploreRides"> | undefined,
  line: readonly Coordinate[],
): Promise<PlacesAlongRoute | null> {
  if (library === undefined || line.length < 2) return null;
  const answer = await loadPassportPlaces();
  if (answer.status !== "ok") return null;
  // Places first: most of a route passes nothing, and then the device is not read at all.
  const everything = placesAlongRoute(answer.places, line, []);
  if (everything.fresh.length === 0) return everything;
  const stamps = await recentDeviceStamps(library, answer.places);
  return stamps === null ? null : placesAlongRoute(answer.places, line, stamps);
}
