"use client";

import { useEffect, useState } from "react";

import type { RideIntent } from "@/domain/ride/types";

interface TollWay { readonly road: string | null; readonly extraMeters: number }

const METERS_PER_MILE = 1609.344;

const isTollWay = (value: unknown): value is TollWay =>
  typeof value === "object" && value !== null && typeof (value as Partial<TollWay>).extraMeters === "number";

/** The trip's own places, or `null` for a loop: a loop never needs a toll road. */
function placesOf({ shape, start, finish, stops }: RideIntent): string | null {
  if (shape === "loop" || start === null || finish === null) return null;
  return JSON.stringify([start, ...stops, finish].map(({ coordinate }) => [coordinate.lon, coordinate.lat]));
}

/**
 * Rides stay off toll roads until the rider says otherwise. When that costs a
 * trip real miles, this says so and takes the toll road with one tap; on a ride
 * that has a toll, the same tap takes it off again.
 */
export function TollLine({ intent, hasToll, onChange }: {
  readonly intent: RideIntent;
  /** The ride on the screen has a toll on it. */
  readonly hasToll: boolean;
  readonly onChange: (avoid: boolean) => void;
}) {
  const places = placesOf(intent);
  const [answer, setAnswer] = useState<{ readonly places: string; readonly way: TollWay | null } | null>(null);
  useEffect(() => {
    if (places === null) return;
    const controller = new AbortController();
    void fetch("/api/toll-way", { method: "POST", headers: { "content-type": "application/json" }, body: `{"points":${places}}`, signal: controller.signal })
      .then(async (response) => { const way: unknown = response.ok ? await response.json() : null; return isTollWay(way) ? way : null; })
      .catch(() => null)
      .then((way) => { if (!controller.signal.aborted) setAnswer({ places, way }); });
    return () => controller.abort();
  }, [places]);
  const way = places !== null && answer?.places === places ? answer.way : null;
  const avoiding = intent.tollPolicy === "avoid";
  if (way === null || (!avoiding && !hasToll)) return null;
  const miles = Math.round(way.extraMeters / METERS_PER_MILE);
  const road = way.road ?? "A toll road";
  return (
    <div className="og-next__toll" data-testid="next-toll">
      <span>{avoiding ? <><b>{road}</b> saves about {miles} mi. It has a toll.</> : <><b>{road}</b> has a toll. Without it: about {miles} mi more.</>}</span>
      <button type="button" onClick={() => onChange(!avoiding)}>{avoiding ? "Take it" : "Avoid it"}</button>
    </div>
  );
}
