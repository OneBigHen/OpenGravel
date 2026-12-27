"use client";

/**
 * "What does it look like?": up to four street photos near a place, from
 * Mapillary through our own `/api/street-photos` (the token stays on the
 * server). Draws nothing while loading, when street photos are switched off
 * (no token), or when nobody has photographed the spot, so a card never shows
 * an empty frame. Each photo opens Mapillary's viewer to look around.
 */

import { useEffect, useState } from "react";

import type { Coordinate } from "@/domain/ride/types";
import type { StreetPhoto, StreetPhotosAnswer } from "@/application/street-photos/types";
import "./street-photos.css";

const MONTH = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });

export function streetPhotoLabel(photo: StreetPhoto): string {
  const where = photo.distanceMeters < 25 ? "Here" : `${Math.round(photo.distanceMeters / 0.3048 / 10) * 10} ft away`;
  return photo.capturedAt === null ? where : `${where} · ${MONTH.format(new Date(photo.capturedAt))}`;
}

export function StreetPhotos({ coordinate, name, title }: { readonly coordinate: Coordinate; readonly name: string; /** A heading over the photos, which goes away with them. */ readonly title?: string }) {
  const lat = coordinate.lat.toFixed(5);
  const lon = coordinate.lon.toFixed(5);
  const [answer, setAnswer] = useState<{ readonly key: string; readonly photos: readonly StreetPhoto[] } | null>(null);
  useEffect(() => {
    if (typeof fetch !== "function") return;
    const controller = new AbortController();
    const key = `${lat},${lon}`;
    fetch(`/api/street-photos?lat=${lat}&lon=${lon}`, { signal: controller.signal })
      .then(async (response) => (response.ok ? ((await response.json()) as StreetPhotosAnswer) : null))
      .then((body) => {
        setAnswer({ key, photos: body !== null && body.available && Array.isArray(body.photos) ? body.photos : [] });
      })
      .catch(() => {
        if (!controller.signal.aborted) setAnswer({ key, photos: [] });
      });
    return () => controller.abort();
  }, [lat, lon]);
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const photos = answer?.key === `${lat},${lon}` ? answer.photos.filter((photo) => !broken.has(photo.id)) : [];
  if (photos.length === 0) return null;
  return (
    <figure className="og-street-photos" data-testid="street-photos" aria-label={`Street photos near ${name}`}>
      {title === undefined ? null : <h3 className="og-road-looks__title">{title}</h3>}
      <ul className="og-street-photos__strip">
        {photos.map((photo) => (
          <li key={photo.id}>
            <a href={photo.viewerUrl} target="_blank" rel="noopener noreferrer" data-testid="street-photo">
              {/* eslint-disable-next-line @next/next/no-img-element -- Mapillary's signed CDN thumbnail, not a Next.js image. */}
              <img src={photo.thumbUrl} alt={`Street photo near ${name}: ${streetPhotoLabel(photo)}`} loading="lazy" decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setBroken((current) => new Set([...current, photo.id]))} />
              <span aria-hidden="true">{streetPhotoLabel(photo)}</span>
            </a>
          </li>
        ))}
      </ul>
      <figcaption>Street photos · © Mapillary contributors</figcaption>
    </figure>
  );
}
