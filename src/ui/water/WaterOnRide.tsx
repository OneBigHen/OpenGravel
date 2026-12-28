"use client";

import { useEffect, useState } from "react";

import { crossingsLine, firstCrossingStretch, isWaterCrossings, riverLine, type WaterCrossings } from "@/application/water/crossings";
import type { Coordinate } from "@/domain/ride/types";

/** The water crossings on a ride and how the rivers run today. Says nothing when none are mapped or nobody answered. */
export function WaterOnRide({ line, onShowStretch }: {
  readonly line: readonly Coordinate[];
  /** Shows a stretch of the ride on the map. */
  readonly onShowStretch?: ((stretch: { readonly fromMeters: number; readonly toMeters: number }) => void) | undefined;
}) {
  const [found, setFound] = useState<{ readonly line: readonly Coordinate[]; readonly water: WaterCrossings } | null>(null);
  useEffect(() => {
    if (line.length < 2) return;
    const controller = new AbortController();
    void fetch("/api/water-crossings", { method: "POST", headers: { "content-type": "application/json" }, signal: controller.signal, body: JSON.stringify({ line: line.map(({ lon, lat }) => [lon, lat]) }) })
      .then(async (response) => (response.ok ? await response.json() as unknown : null))
      .catch(() => null)
      .then((water) => { if (!controller.signal.aborted && isWaterCrossings(water)) setFound({ line, water }); });
    return () => controller.abort();
  }, [line]);
  if (found === null || found.line !== line || found.water.alongMeters.length === 0) return null;
  const { water } = found;
  const river = riverLine(water);
  const crossings = <><span className="og-truth__dot" data-tone="warn" aria-hidden="true" /><span className="og-truth__text">{crossingsLine(water)}</span></>;
  return (
    <div className="og-truth" data-testid="ride-water">
      {onShowStretch === undefined ? <p className="og-truth__line">{crossings}</p>
        : <button type="button" className="og-truth__line og-truth__line--jump" aria-label={`${crossingsLine(water)}. Show the first on the map`} onClick={() => onShowStretch(firstCrossingStretch(water))}>{crossings}</button>}
      <p className="og-truth__line"><span className="og-truth__dot" data-tone={river.tone} aria-hidden="true" /><span className="og-truth__text">{river.text}</span></p>
    </div>
  );
}
