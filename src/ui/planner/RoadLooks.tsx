"use client";

/**
 * "What the road looks like": one street photo at each of the planned ride's
 * telling spots (road-looks.ts — the gravel, the tightest bend, halfway), so
 * a rider sees the surface and the corner before choosing the ride. Only a
 * photo taken on the road counts (within {@link ROAD_LOOK_ON_ROAD_METERS});
 * with no such photo, or street photos switched off, nothing is drawn.
 */

import { useEffect, useMemo, useState } from "react";

import { roadLookSpots, type RoadLookInput, type RoadLookSpot } from "@/application/planner/road-looks";
import type { StreetPhoto, StreetPhotosAnswer } from "@/application/street-photos/types";
import "@/ui/place/street-photos.css";

/** A photo farther from the spot shows some other road. */
export const ROAD_LOOK_ON_ROAD_METERS = 40;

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
  useEffect(() => {
    if (spots.length === 0 || typeof fetch !== "function") return;
    const controller = new AbortController();
    const found: (Look | null)[] = spots.map(() => null);
    // Photos show as each spot answers, in ride order, one per photo.
    const publish = (): void => {
      if (controller.signal.aborted) return;
      const seen = new Set<string>();
      const looks = found.filter((look): look is Look => {
        if (look === null || seen.has(look.photo.id)) return false;
        seen.add(look.photo.id);
        return true;
      });
      setAnswer({ key, looks });
    };
    const ask = async (index: number): Promise<"off" | void> => {
      const photo = await photoAt(spots[index]!, controller.signal).catch(() => null);
      if (photo === "off") return "off";
      if (photo !== null) {
        found[index] = { spot: spots[index]!, photo };
        publish();
      }
    };
    // One question first: when street photos are off, the rest are never sent.
    void ask(0).then((first) => {
      if (first === "off" || controller.signal.aborted) return;
      for (let index = 1; index < spots.length; index += 1) void ask(index);
    });
    return () => controller.abort();
    // `key` names the spots; the array itself is rebuilt with the line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const looks = answer?.key === key ? answer.looks.filter((look) => !broken.has(look.photo.id)) : [];
  if (looks.length === 0) return null;
  return (
    <figure className="og-street-photos og-road-looks" data-testid="road-looks" aria-labelledby="road-looks-title">
      <h3 id="road-looks-title" className="og-road-looks__title">What the road looks like</h3>
      <ul className="og-street-photos__strip">
        {looks.map(({ spot, photo }) => (
          <li key={photo.id}>
            <a href={photo.viewerUrl} target="_blank" rel="noopener noreferrer" data-testid="road-look" data-kind={spot.kind}>
              {/* eslint-disable-next-line @next/next/no-img-element -- Mapillary's signed CDN thumbnail, not a Next.js image. */}
              <img src={photo.thumbUrl} alt={`Street photo: ${spot.label}`} loading="lazy" decoding="async" referrerPolicy="no-referrer"
                onError={() => setBroken((current) => new Set([...current, photo.id]))} />
              <span aria-hidden="true">{spot.label}</span>
            </a>
          </li>
        ))}
      </ul>
      <figcaption>Street photos · © Mapillary contributors</figcaption>
    </figure>
  );
}
