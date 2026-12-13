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

async function photoAt(spot: RoadLookSpot, signal: AbortSignal): Promise<StreetPhoto | null> {
  const response = await fetch(`/api/street-photos?lat=${spot.coordinate.lat.toFixed(5)}&lon=${spot.coordinate.lon.toFixed(5)}`, { signal });
  if (!response.ok) return null;
  const body = (await response.json()) as StreetPhotosAnswer;
  const photo = body.available && Array.isArray(body.photos) ? body.photos[0] : undefined;
  return photo !== undefined && photo.distanceMeters <= ROAD_LOOK_ON_ROAD_METERS ? photo : null;
}

export function RoadLooks({ routeId, line, surfaceRuns, distanceMeters }: RoadLookInput & { readonly routeId: string | null }) {
  const spots = useMemo(() => roadLookSpots({ line, surfaceRuns, distanceMeters }), [line, surfaceRuns, distanceMeters]);
  const key = `${routeId ?? ""}:${spots.map((spot) => `${spot.coordinate.lat.toFixed(5)},${spot.coordinate.lon.toFixed(5)}`).join(";")}`;
  const [answer, setAnswer] = useState<{ readonly key: string; readonly looks: readonly Look[] } | null>(null);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    if (spots.length === 0 || typeof fetch !== "function") return;
    const controller = new AbortController();
    void Promise.all(spots.map((spot) => photoAt(spot, controller.signal).catch(() => null)))
      .then((photos) => {
        if (controller.signal.aborted) return;
        const seen = new Set<string>();
        const looks: Look[] = [];
        photos.forEach((photo, index) => {
          if (photo === null || seen.has(photo.id)) return;
          seen.add(photo.id);
          looks.push({ spot: spots[index]!, photo });
        });
        setAnswer({ key, looks });
      });
    return () => controller.abort();
    // `key` names the spots; the array itself is rebuilt with the line.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const looks = answer?.key === key ? answer.looks.filter((look) => !broken.has(look.photo.id)) : [];
  if (looks.length === 0) return null;
  return (
    <figure className="og-street-photos og-road-looks" data-testid="road-looks" aria-label="What the road looks like">
      <figcaption className="og-road-looks__title">What the road looks like</figcaption>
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
