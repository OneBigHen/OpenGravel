"use client";

/**
 * The rider's half of the forecast, under the weather's half:
 * "Low sun in your eyes · 9 min from mile 31 (4:32 pm) on PA 183" and
 * "Dress for 34°F · 41°F air feels like about 34°F at 45 mph near mile 24".
 *
 * The sun line is geometry and needs no provider, so it shows even when the
 * forecast is down. The dress line needs the forecast's temperatures.
 * Cold enough to change what you wear, or a low sun ahead, sits outside the
 * folded card; the rest stays inside with the other facts.
 */

import { useMemo } from "react";

import { rideFeel, ridingSpeedMph, type RideFeel } from "@/application/weather/ride-feel";
import type { RouteWeatherSample } from "@/application/weather/route-weather";
import { SUN_BEHIND_NOTE, skyHidesSun, sunGlareAlong, sunGlareWords, type SunGlareWords } from "@/application/weather/sun-glare";
import type { Coordinate } from "@/domain/ride/types";
import type { RouteInstruction } from "@/domain/route/types";

/** Under two minutes of low sun ahead is a glance: it stays inside the card. */
const GLARE_PROMINENT_SECONDS = 120;

/** The road's name at a route vertex, from instructions that index this same line. */
export function roadNameLookup(
  instructions: readonly RouteInstruction[] | undefined,
  vertexCount: number,
): (vertexIndex: number) => string | null {
  const named = (instructions ?? [])
    .filter((step) => step.geometryIndex !== undefined && step.geometryIndex < vertexCount)
    .sort((a, b) => a.geometryIndex! - b.geometryIndex!);
  return (vertexIndex) => {
    let name: string | null = null;
    for (const step of named) {
      if (step.geometryIndex! > vertexIndex) break;
      const road = step.roadName?.trim();
      name = road ? road : null;
    }
    return name;
  };
}

export interface SunGlareReading {
  readonly words: SunGlareWords;
  readonly prominent: boolean;
}

export function useSunGlare(
  line: readonly Coordinate[] | null,
  departureAt: string | null,
  durationSeconds: number | null,
  timeZone: string | null,
  instructions: readonly RouteInstruction[] | undefined,
): SunGlareReading | null {
  return useMemo(() => {
    if (line === null || departureAt === null || durationSeconds === null) return null;
    const glare = sunGlareAlong({ line, departureMs: Date.parse(departureAt), durationSeconds });
    const words = sunGlareWords(glare, timeZone, roadNameLookup(instructions, line.length));
    if (words === null || glare === null) return null;
    return { words, prominent: words.kind === "ahead" && glare.aheadSeconds >= GLARE_PROMINENT_SECONDS };
  }, [line, departureAt, durationSeconds, timeZone, instructions]);
}

/**
 * The forecast at the stretch's time decides: under an overcast or wet sky
 * there is no sun to warn of, so nothing is said. Until a forecast answers the
 * line stays in the card, and says what it depends on.
 */
export function underTheSky(reading: SunGlareReading | null, samples: readonly RouteWeatherSample[] | null): SunGlareReading | null {
  if (reading === null) return null;
  const timed = (samples ?? []).filter((sample) => sample.eta !== null);
  if (timed.length === 0) return ifClear(reading);
  const nearest = timed.reduce((best, sample) =>
    Math.abs(Date.parse(sample.eta!) - reading.words.atMs) < Math.abs(Date.parse(best.eta!) - reading.words.atMs) ? sample : best);
  if (!nearest.shortForecast) return ifClear(reading);
  return skyHidesSun(nearest.shortForecast) ? null : reading;
}

function ifClear(reading: SunGlareReading): SunGlareReading {
  // The hedge belongs to the sun's own clause, before the note about oncoming drivers.
  const { detail } = reading.words;
  const note = detail.endsWith(SUN_BEHIND_NOTE) ? SUN_BEHIND_NOTE : "";
  const hedged = `${detail.slice(0, detail.length - note.length)}, if the sky is clear${note}`;
  return { prominent: false, words: { ...reading.words, detail: hedged } };
}

export function rideFeelOf(
  samples: readonly RouteWeatherSample[],
  distanceMeters: number | null | undefined,
  durationSeconds: number,
): RideFeel | null {
  return rideFeel(samples, ridingSpeedMph(distanceMeters, durationSeconds));
}

function SunGlyph() {
  return (
    <svg className="og-rider-line__glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path d="M2 13.5h14" />
      <path d="M5.2 13.5a3.8 3.8 0 0 1 7.6 0" />
      <path d="M9 4.5v2M3.6 7.2l1.4 1.4M14.4 7.2 13 8.6" />
    </svg>
  );
}

function JacketGlyph() {
  return (
    <svg className="og-rider-line__glyph" viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      <path d="M6.5 2.5 9 4l2.5-1.5L15 5l-1.2 3.5-1.3-.6V15.5h-7V7.9l-1.3.6L3 5Z" />
      <path d="M9 4v11.5" />
    </svg>
  );
}

export function SunGlareLine({ reading }: { readonly reading: SunGlareReading }) {
  return (
    <p className="og-rider-line" data-testid="sun-glare" data-kind={reading.words.kind} data-prominent={reading.prominent || undefined}>
      <SunGlyph />
      <span><strong>{reading.words.title}</strong> <span className="og-rider-line__detail">{reading.words.detail}</span></span>
    </p>
  );
}

export function RideFeelLine({ feel }: { readonly feel: RideFeel }) {
  return (
    <p className="og-rider-line" data-testid="ride-feel" data-tier={feel.tier} data-prominent={feel.prominent || undefined}>
      <JacketGlyph />
      <span><strong>{feel.title}</strong> <span className="og-rider-line__detail">{feel.detail}</span></span>
    </p>
  );
}
