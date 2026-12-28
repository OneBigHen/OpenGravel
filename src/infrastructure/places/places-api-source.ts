/**
 * Server-side `PlacesSource` for sample places provider.
 *
 * Holds the provider key, so it must only ever be constructed on the server
 * (`src/server/places/handler.ts`); the browser reaches it through our own
 * `/api/places` route. Upstream text never reaches the rider: failures become a
 * fixed reason plus a retryable flag.
 */

import {
  MAX_ALONG_POINTS,
  type PlacesAlongRequest,
  type PlacesResult,
  type PlacesSource,
  type RideAheadRequest,
  type RideAheadResult,
} from "@/application/places";
import type { PlaceExtent, PlaceQuery } from "@/application/places";
import { DEFAULT_ASK_AGAIN } from "@/application/ride-session/stops-ahead";
import type { Coordinate } from "@/domain/ride/types";

import { parsePlacesCollection, PlacesContractError } from "./places-geojson";

export interface PlacesApiConfig {
  /** Base URL without a trailing `/api/v1`. */
  readonly baseUrl: string;
  readonly apiKey?: string;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

const UNAVAILABLE = "Places are unavailable right now.";

/** Keeps the first and last point and an even stride between; never reorders. */
export function thinLine(line: readonly Coordinate[], max = MAX_ALONG_POINTS): readonly Coordinate[] {
  if (line.length <= max) return line;
  const out: Coordinate[] = [];
  const step = (line.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) {
    const point = line[Math.round(i * step)];
    if (point !== undefined) out.push(point);
  }
  return out;
}

function unavailable(reason: string, retryable: boolean): PlacesResult & { readonly availability: "unavailable" } {
  return { availability: "unavailable", places: [], reason, retryable };
}

export function createPlacesApiSource(config: PlacesApiConfig): PlacesSource {
  const base = config.baseUrl.replace(/\/+$/, "");
  const doFetch = config.fetch ?? fetch;
  const timeoutMs = config.timeoutMs ?? 8000;

  async function send(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<{ readonly response: Response } | ReturnType<typeof unavailable>> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const combined = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
    let response: Response;
    try {
      response = await doFetch(`${base}/api/v1${path}`, {
        ...init,
        headers: {
          ...init.headers,
          ...(config.apiKey === undefined || config.apiKey.trim() === "" ? {} : { authorization: `Bearer ${config.apiKey}` }),
          accept: "application/json",
        },
        signal: combined,
        cache: "no-store",
      });
    } catch (error) {
      if (signal?.aborted === true) throw error;
      return unavailable(UNAVAILABLE, true);
    }
    if (response.status === 401 || response.status === 403) return unavailable(UNAVAILABLE, false);
    if (response.status === 429 || response.status >= 500) return unavailable(UNAVAILABLE, true);
    if (!response.ok) return unavailable("Places could not answer this area.", false);
    return { response };
  }

  async function call(path: string, init: RequestInit, signal?: AbortSignal): Promise<PlacesResult> {
    const sent = await send(path, init, signal);
    if (!("response" in sent)) return sent;
    const { response } = sent;
    try {
      const parsed = parsePlacesCollection(await response.json());
      return {
        availability: "available",
        places: parsed.places,
        fetchedAt: parsed.fetchedAt,
        attribution: parsed.attribution,
        ...(parsed.datesFrom === undefined ? {} : { datesFrom: parsed.datesFrom }),
      };
    } catch (error) {
      return unavailable(UNAVAILABLE, !(error instanceof PlacesContractError));
    }
  }

  return {
    id: "places-api",
    inExtent(extent: PlaceExtent, query: PlaceQuery, signal?: AbortSignal) {
      const params = new URLSearchParams({
        bbox: [extent.west, extent.south, extent.east, extent.north].map((v) => v.toFixed(4)).join(","),
        ...(query.kinds.length === 0 ? {} : { kinds: query.kinds.join(","), when: query.window }),
        ...(query.categories === undefined ? {} : { categories: query.categories.join(",") }),
        ...(query.vicinity === undefined || query.vicinity === null ? {} : { vicinity: query.vicinity }),
        // A few local days of a whole metro area can pass the provider's default of 300.
        ...(query.dates === undefined ? {} : { from: query.dates.from, days: String(query.dates.days), limit: "1000" }),
      });
      return call(`/places?${params.toString()}`, { method: "GET" }, signal);
    },
    alongRoute(request: PlacesAlongRequest, query: PlaceQuery, signal?: AbortSignal) {
      const body = {
        coordinates: thinLine(request.line).map((c) => [Number(c.lon.toFixed(5)), Number(c.lat.toFixed(5))]),
        buffer_mi: request.bufferMiles,
        ...(query.kinds.length === 0 ? {} : { kinds: query.kinds, when: query.window }),
        ...(query.categories === undefined ? {} : { categories: query.categories }),
        ...(query.vicinity === undefined || query.vicinity === null ? {} : { vicinity: query.vicinity }),
        ...(request.departAt === undefined ? {} : { depart_at: request.departAt }),
        ...(request.durationMinutes === undefined ? {} : { duration_min: request.durationMinutes }),
        // Sorted by route mile before the cut, so ask for all the provider will give.
        ...(request.picks === true ? { picks: true, limit: 500 } : {}),
      };
      return call(
        "/places/along",
        { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
        signal,
      );
    },
    async rideAhead(request: RideAheadRequest, signal?: AbortSignal): Promise<RideAheadResult> {
      const pair = (c: Coordinate): [number, number] => [c.lon, c.lat];
      const sent = await send(
        "/ride/ahead",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            position: pair(request.position),
            ...(request.headingDegrees === undefined ? {} : { heading: request.headingDegrees }),
            ...(request.line === undefined ? {} : { route: request.line.map(pair) }),
            ...(request.speedMph === undefined ? {} : { speed_mph: request.speedMph }),
          }),
        },
        signal,
      );
      if (!("response" in sent)) return sent;
      try {
        const body = (await sent.response.json()) as { meta?: { ask_again?: { after_mi?: unknown; after_s?: unknown } } };
        const parsed = parsePlacesCollection(body);
        const again = body.meta?.ask_again;
        const positive = (value: unknown, fallback: number): number =>
          typeof value === "number" && Number.isFinite(value) && value > 0 ? value : fallback;
        return {
          availability: "available",
          places: parsed.places,
          askAgain: {
            afterMiles: positive(again?.after_mi, DEFAULT_ASK_AGAIN.afterMiles),
            afterSeconds: positive(again?.after_s, DEFAULT_ASK_AGAIN.afterSeconds),
          },
        };
      } catch (error) {
        return unavailable(UNAVAILABLE, !(error instanceof PlacesContractError));
      }
    },
  };
}
