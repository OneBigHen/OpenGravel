"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { RiderOpportunity } from "@/application/discover/rider-opportunities";
import type { RiderOpportunitiesBody } from "@/application/discover/rider-opportunities-contract";
import type { ThingsSpot } from "@/application/explore/ride-there";
import { rideTimeWindow, localDateValue } from "@/application/explore/time-lens";
import { THINGS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

export type ThingsDay = "today" | "weekend" | "next-weekend";
export const THINGS_DAYS: readonly ThingsDay[] = ["today", "weekend", "next-weekend"];

export interface ThingsPart {
  readonly items: readonly RiderOpportunity[];
  readonly sources: RiderOpportunitiesBody["sources"];
  /** When this phone got it. */
  readonly at: number;
  readonly savedAt?: string;
}

export interface Lookup {
  readonly part: ThingsPart | null;
  /** The list on screen belongs to an earlier choice while this one loads. */
  readonly previousKey: string | null;
  readonly loading: boolean;
  readonly failed: boolean;
}

/** Fetched again after this long, or when the rider asks. */
const FRESH_MS = 5 * 60_000;
/** A saved list older than this is not worth showing. */
const KEEP_MS = 12 * 60 * 60_000;
const PENDING_RETRY_MS = 4_000;
/** A new fix this close to the old one is the same place. */
const SAME_SPOT_METERS = 3_000;

export function dayWindow(day: ThingsDay, now: Date): { readonly from: Date; readonly to: Date } {
  const window = day === "today" ? rideTimeWindow("date", localDateValue(now), now) : rideTimeWindow(day, "", now);
  return { from: window.start.getTime() > now.getTime() ? window.start : now, to: window.end };
}

interface Saved {
  readonly spot: ThingsSpot | null;
  readonly radius: string;
  readonly parts: Readonly<Record<string, ThingsPart>>;
}

function readSaved(now: number): Saved {
  const empty: Saved = { spot: null, radius: "50", parts: {} };
  try {
    const saved = JSON.parse(window.localStorage.getItem(THINGS_STORAGE_KEY) ?? "null") as Saved | null;
    if (saved === null || typeof saved !== "object" || typeof saved.parts !== "object") return empty;
    return {
      spot: typeof saved.spot?.coordinate?.lat === "number" ? saved.spot : null,
      radius: ["50", "100", "125"].includes(saved.radius) ? saved.radius : "50",
      parts: Object.fromEntries(Object.entries(saved.parts).filter(([, part]) => now - part.at < KEEP_MS && Array.isArray(part.items))),
    };
  } catch {
    return empty;
  }
}

function writeSaved(saved: Saved): void {
  try {
    window.localStorage.setItem(THINGS_STORAGE_KEY, JSON.stringify(saved));
  } catch {
    // No storage only means the next visit starts from the network.
  }
}

function partKey(kind: "events" | "places", spot: ThingsSpot, radius: string, day: ThingsDay, now: Date): string {
  const at = `${spot.coordinate.lat.toFixed(3)},${spot.coordinate.lon.toFixed(3)}|${radius}`;
  // Places are the same every day; events belong to the days asked.
  return kind === "places" ? `places|${at}` : `events|${at}|${day}|${localDateValue(dayWindow(day, now).to)}`;
}

function position(): Promise<Coordinate | GeolocationPositionError | null> {
  return new Promise((resolve) => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      (fix) => resolve({ lat: fix.coords.latitude, lon: fix.coords.longitude }),
      (error) => resolve(error),
      { enableHighAccuracy: false, maximumAge: 600_000, timeout: 10_000 },
    );
  });
}

/** Whether location can be read without asking the rider anything. */
async function alreadyAllowed(): Promise<boolean> {
  try {
    return (await navigator.permissions?.query({ name: "geolocation" }))?.state === "granted";
  } catch {
    return false;
  }
}

export function useThings(day: ThingsDay, readPlanStart: (() => Promise<Coordinate | null>) | undefined) {
  const [spot, setSpot] = useState<ThingsSpot | null>(null);
  const [radius, setRadius] = useState("50");
  const [parts, setParts] = useState<Readonly<Record<string, ThingsPart>>>({});
  const [failed, setFailed] = useState<Readonly<Record<string, boolean>>>({});
  const [loading, setLoading] = useState<Readonly<Record<string, boolean>>>({});
  /** Opening: restoring the saved list and looking for a spot without asking. */
  const [starting, setStarting] = useState(true);
  const [locating, setLocating] = useState(false);
  const [locationProblem, setLocationProblem] = useState<"refused" | "unavailable" | null>(null);
  const partsRef = useRef(parts);
  const inFlight = useRef(new Map<string, AbortController>());
  const retries = useRef(new Set<number>());
  /** The last choice that had a list, shown while the next one loads. */
  const [shown, setShown] = useState<{ readonly events: string | null; readonly places: string | null }>({ events: null, places: null });
  const readStart = useRef(readPlanStart);

  const adopt = useCallback((next: ThingsSpot) => {
    setSpot((current) =>
      current !== null && current.kind === next.kind && current.label === next.label &&
      haversine(current.coordinate, next.coordinate) < SAME_SPOT_METERS ? current : next);
  }, []);

  useEffect(() => {
    let active = true;
    void (async () => {
      const saved = readSaved(Date.now());
      partsRef.current = saved.parts;
      setParts(saved.parts);
      setRadius(saved.radius);
      if (saved.spot !== null) setSpot(saved.spot);
      // Never prompts: a town the rider typed stands until they change it.
      if (saved.spot?.kind !== "town") {
        const fix = (await alreadyAllowed()) ? await position() : null;
        if (!active) return;
        if (fix !== null && "lat" in fix) adopt({ coordinate: fix, kind: "here", label: "" });
        else {
          const start = await readStart.current?.().catch(() => null);
          if (active && start != null) adopt({ coordinate: start, kind: "plan", label: "" });
        }
      }
      if (active) setStarting(false);
    })();
    const controllers = inFlight.current;
    const timers = retries.current;
    return () => {
      active = false;
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [adopt]);

  const load = useCallback((kind: "events" | "places", at: ThingsSpot, miles: string, forDay: ThingsDay, again = false) => {
    const now = new Date();
    const key = partKey(kind, at, miles, forDay, now);
    const have = partsRef.current[key];
    if (inFlight.current.has(key) || (!again && have !== undefined && now.getTime() - have.at < FRESH_MS)) return;
    const controller = new AbortController();
    inFlight.current.set(key, controller);
    setLoading((value) => ({ ...value, [key]: true }));
    setFailed((value) => ({ ...value, [key]: false }));
    const params = new URLSearchParams({
      lat: at.coordinate.lat.toFixed(4),
      lon: at.coordinate.lon.toFixed(4),
      radiusMiles: miles,
      part: kind,
    });
    if (kind === "events") {
      const window_ = dayWindow(forDay, now);
      params.set("from", window_.from.toISOString());
      params.set("to", window_.to.toISOString());
    }
    const request = (retrying: boolean): Promise<void> =>
      fetch(`/api/rider-opportunities?${params}`, { signal: controller.signal, cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error("failed");
          const body = (await response.json()) as RiderOpportunitiesBody;
          if (controller.signal.aborted) return;
          // A source that is down must not wipe a list the rider can still use.
          const down = body.opportunities.length === 0 && body.sources.length > 0 && body.sources.every((source) => source.status === "unavailable");
          if (down && partsRef.current[key] !== undefined) throw new Error("down");
          const part: ThingsPart = {
            items: body.opportunities,
            sources: body.sources,
            at: down ? 0 : Date.now(),
            ...(body.savedAt === undefined ? {} : { savedAt: body.savedAt }),
          };
          partsRef.current = { ...partsRef.current, [key]: part };
          setParts(partsRef.current);
          if (body.pending === true && !retrying) {
            const timer = window.setTimeout(() => {
              retries.current.delete(timer);
              void request(true);
            }, PENDING_RETRY_MS);
            retries.current.add(timer);
          }
        })
        .catch(() => {
          if (!controller.signal.aborted && !retrying) setFailed((value) => ({ ...value, [key]: true }));
        });
    void request(false).finally(() => {
      inFlight.current.delete(key);
      setLoading((value) => ({ ...value, [key]: false }));
    });
  }, []);

  useEffect(() => {
    if (spot === null) return;
    load("places", spot, radius, day);
    load("events", spot, radius, day);
  }, [spot, radius, day, load]);

  // The other days are asked for quietly, so switching to them is instant.
  const now = new Date();
  const keys = spot === null ? null : { events: partKey("events", spot, radius, day, now), places: partKey("places", spot, radius, day, now) };
  const currentReady = keys !== null && parts[keys.events] !== undefined;
  useEffect(() => {
    if (spot === null || !currentReady) return;
    for (const other of THINGS_DAYS) if (other !== day) load("events", spot, radius, other);
  }, [spot, radius, day, currentReady, load]);

  useEffect(() => {
    if (spot === null || Object.keys(parts).length === 0) return;
    const recent = Object.entries(parts).filter(([, part]) => part.at > 0).sort(([, a], [, b]) => b.at - a.at).slice(0, 8);
    // About 100 m: enough to reuse the list, no more precise than it needs to be.
    const coordinate = { lat: Number(spot.coordinate.lat.toFixed(3)), lon: Number(spot.coordinate.lon.toFixed(3)) };
    writeSaved({ spot: { ...spot, coordinate }, radius, parts: Object.fromEntries(recent) });
  }, [spot, radius, parts]);

  if (keys !== null) {
    const events = parts[keys.events] === undefined ? shown.events : keys.events;
    const places = parts[keys.places] === undefined ? shown.places : keys.places;
    // Adjusting state while rendering: React re-runs this render before painting.
    if (events !== shown.events || places !== shown.places) setShown({ events, places });
  }

  const lookup = (kind: "events" | "places"): Lookup => {
    const key = keys?.[kind] ?? null;
    if (key === null) return { part: null, previousKey: null, loading: false, failed: false };
    const part = parts[key];
    const previousKey = part === undefined && failed[key] !== true ? shown[kind] : null;
    return {
      part: part ?? (previousKey === null ? null : parts[previousKey] ?? null),
      previousKey,
      loading: loading[key] === true || (part === undefined && failed[key] !== true),
      failed: failed[key] === true,
    };
  };

  const locate = useCallback(async () => {
    setLocating(true);
    setLocationProblem(null);
    const fix = await position();
    setLocating(false);
    if (fix !== null && "lat" in fix) adopt({ coordinate: fix, kind: "here", label: "" });
    else setLocationProblem(fix !== null && fix.code === 1 ? "refused" : "unavailable");
  }, [adopt]);

  const retry = useCallback(() => {
    if (spot === null) return;
    load("places", spot, radius, day, true);
    load("events", spot, radius, day, true);
  }, [spot, radius, day, load]);

  return {
    spot,
    radius,
    setRadius,
    starting,
    locating,
    locationProblem,
    locate,
    chooseTown: (coordinate: Coordinate, label: string) => {
      setLocationProblem(null);
      setSpot({ coordinate, label, kind: "town" });
    },
    events: lookup("events"),
    places: lookup("places"),
    retry,
  };
}
