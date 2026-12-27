"use client";

/**
 * "What the road looks like": one street photo at each of the planned ride's
 * telling spots (road-looks.ts — the gravel, the stretch nobody recorded, the
 * tightest bend, halfway), so a rider sees the surface and the corner before
 * choosing the ride. Where those have no photo, a few spots between are asked
 * until there are {@link ROAD_LOOK_ENOUGH}. Only a photo taken on the road
 * counts (within {@link ROAD_LOOK_ON_ROAD_METERS}); with no such photo, or
 * street photos switched off, nothing is drawn. Nothing is asked until the
 * strip's place comes near the screen.
 */

import { useEffect, useMemo, useRef, useState } from "react";

import { roadLookSpares, roadLookSpots, type RoadLookInput, type RoadLookSpot } from "@/application/planner/road-looks";
import type { StreetPhoto, StreetPhotosAnswer } from "@/application/street-photos/types";
import "@/ui/place/street-photos.css";

/** A photo farther from the spot shows some other road. */
export const ROAD_LOOK_ON_ROAD_METERS = 40;

/** With this many photos the ride has been shown: the spare spots are not asked. */
export const ROAD_LOOK_ENOUGH = 3;

interface Look {
  readonly spot: RoadLookSpot;
  readonly photo: StreetPhoto;
}

/** The browser waits no longer than this for one spot: a slow one never holds the others. */
const SPOT_TIMEOUT_MS = 7_000;

/** `"off"` when street photos are switched off: the other spots need not ask. */
async function photoAt(spot: RoadLookSpot, signal: AbortSignal): Promise<StreetPhoto | null | "off"> {
  // Older iPhones (before iOS 17.4) lack AbortSignal.any: cancel-only there.
  const both = typeof AbortSignal.any === "function" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.any([signal, AbortSignal.timeout(SPOT_TIMEOUT_MS)])
    : signal;
  const response = await fetch(`/api/street-photos?lat=${spot.coordinate.lat.toFixed(5)}&lon=${spot.coordinate.lon.toFixed(5)}`, { signal: both });
  if (!response.ok) return null;
  const body = (await response.json()) as StreetPhotosAnswer;
  if (!body.available) return "off";
  const photo = Array.isArray(body.photos) ? body.photos[0] : undefined;
  return photo !== undefined && photo.distanceMeters <= ROAD_LOOK_ON_ROAD_METERS ? photo : null;
}

export function RoadLooks({ routeId, line, surfaceRuns, distanceMeters, turnIndexes }: RoadLookInput & { readonly routeId: string | null }) {
  const turnKey = turnIndexes?.join(",") ?? "none";
  const spots = useMemo(() => roadLookSpots({ line, surfaceRuns, distanceMeters, turnIndexes }),
    // `turnKey` stands for the indexes, rebuilt as a new array every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [line, surfaceRuns, distanceMeters, turnKey]);
  const key = `${routeId ?? ""}:${spots.map((spot) => `${spot.coordinate.lat.toFixed(5)},${spot.coordinate.lon.toFixed(5)}`).join(";")}`;
  const [answer, setAnswer] = useState<{ readonly key: string; readonly looks: readonly Look[] } | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const place = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (near || place.current === null) return;
    if (typeof IntersectionObserver !== "function") {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- An old browser cannot say: ask at once.
      setNear(true);
      return;
    }
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) setNear(true); }, { rootMargin: "300px 0px" });
    observer.observe(place.current);
    return () => observer.disconnect();
  }, [near]);
  useEffect(() => {
    if (!near || spots.length === 0 || typeof fetch !== "function") return;
    const controller = new AbortController();
    const found: Look[] = [];
    const ask = async (spot: RoadLookSpot): Promise<"off" | void> => {
      const photo = await photoAt(spot, controller.signal).catch(() => null);
      if (photo === "off") return "off";
      if (photo === null || controller.signal.aborted || found.some((look) => look.photo.id === photo.id)) return;
      found.push({ spot, photo });
      // Photos show as each spot answers, in ride order, one per photo.
      setAnswer({ key, looks: [...found].sort((a, b) => a.spot.alongMeters - b.spot.alongMeters) });
    };
    void (async () => {
      // One question first: when street photos are off, the rest are never sent.
      if ((await ask(spots[0]!)) === "off") return;
      await Promise.all(spots.slice(1).map(ask));
      // Two at a time, and no more than are needed.
      const spares = roadLookSpares(line, spots);
      for (let index = 0; index < spares.length && found.length < ROAD_LOOK_ENOUGH && !controller.signal.aborted; index += 2) {
        await Promise.all(spares.slice(index, index + 2).map(ask));
      }
    })();
    return () => controller.abort();
    // `key` names the spots; the arrays are rebuilt with the line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, near]);
  const looks = answer?.key === key ? answer.looks.filter((look) => !broken.has(look.photo.id)) : [];
  if (looks.length === 0) return near ? null : <span ref={place} aria-hidden="true" />;
  return (
    <figure className="og-street-photos og-road-looks" data-testid="road-looks" aria-labelledby="road-looks-title">
      <h3 id="road-looks-title" className="og-road-looks__title">What the road looks like</h3>
      <ul className="og-street-photos__strip">
        {looks.map(({ spot, photo }) => (
          <li key={photo.id}>
            <a href={photo.viewerUrl} target="_blank" rel="noopener noreferrer" data-testid="road-look" data-kind={spot.kind}>
              {/* eslint-disable-next-line @next/next/no-img-element -- Mapillary's signed CDN thumbnail, not a Next.js image. */}
              <img src={photo.thumbUrl} alt={`Street photo${photo.capturedAt === null ? "" : ` from ${photo.capturedAt.slice(0, 4)}`}: ${spot.label}`} loading="lazy" decoding="async" referrerPolicy="no-referrer"
                onError={() => setBroken((current) => new Set([...current, photo.id]))} />
              <span aria-hidden="true">{[spot.label, photo.capturedAt?.slice(0, 4)].filter(Boolean).join(" · ")}</span>
            </a>
          </li>
        ))}
      </ul>
      <figcaption>Street photos · © Mapillary contributors</figcaption>
    </figure>
  );
}
