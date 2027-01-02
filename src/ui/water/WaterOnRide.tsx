"use client";

import { Fragment, useEffect, useState } from "react";

import { crossingsLine, firstCrossingStretch, isWaterCrossings, riverLine, type WaterCrossings } from "@/application/water/crossings";
import { bendLine } from "@/application/water/bend-crashes";
import { gripLines } from "@/application/water/grip";
import type { Coordinate } from "@/domain/ride/types";

/** The water crossings on a ride, how the rivers run today, the tracks and steel decks that take grip, and the bends riders crashed on. Says nothing when none are mapped or nobody answered. */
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
  if (found === null || found.line !== line) return null;
  const { water } = found;
  const grip = water.grip === undefined ? [] : gripLines(water.grip);
  const bends = water.bends === undefined ? null : bendLine(water.bends);
  if (water.alongMeters.length + grip.length === 0 && bends === null) return null;
  const river = riverLine(water);
  const told = (text: string, stretch: { readonly fromMeters: number; readonly toMeters: number }) => {
    const words = <><span className="og-truth__dot" data-tone="warn" aria-hidden="true" /><span className="og-truth__text">{text}</span></>;
    return onShowStretch === undefined ? <p className="og-truth__line">{words}</p>
      : <button type="button" className="og-truth__line og-truth__line--jump" aria-label={`${text}. Show the first on the map`} onClick={() => onShowStretch(stretch)}>{words}</button>;
  };
  return (
    <>
      {water.alongMeters.length === 0 ? null : (
        <div className="og-truth" data-testid="ride-water">
          {told(crossingsLine(water), firstCrossingStretch(water.alongMeters))}
          <p className="og-truth__line"><span className="og-truth__dot" data-tone={river.tone} aria-hidden="true" /><span className="og-truth__text">{river.text}</span></p>
        </div>
      )}
      {bends === null ? null : <div className="og-truth" data-testid="ride-bends">{told(bends.text, firstCrossingStretch([bends.fromMeters]))}</div>}
      {grip.length === 0 ? null : (
        <div className="og-truth" data-testid="ride-grip">
          {grip.map(({ kind, text, fromMeters }) => <Fragment key={kind}>{told(text, firstCrossingStretch([fromMeters]))}</Fragment>)}
        </div>
      )}
    </>
  );
}
