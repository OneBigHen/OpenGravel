/** The bends on a line where motorcycles crashed again and again (`infra/roads/build-bend-crashes.py`). */

import type { BendCrashes, BendCrashSpot } from "@/application/water/bend-crashes";
import type { Coordinate } from "@/domain/ride/types";
import { fordList, passesOn, type FordList } from "./fords";

export interface BendCrashList { readonly fromYear: number; readonly toYear: number; readonly places: FordList; readonly severe: Uint8Array }

/** One crash, or two, can happen on any bend. */
const OFTEN = 3;
/** The next one within this is on the same bend, or the one that follows it. */
const SAME_BENDS_METERS = 150;

let loaded: Promise<BendCrashList> | null = null;
export function loadBendCrashes(): Promise<BendCrashList> {
  loaded ??= import("./bend-crashes.data.json").then(({ default: { fromYear, toYear, places, severe } }) => {
    const bytes = Buffer.from(places, "base64");
    const at = Int32Array.from({ length: bytes.length / 4 }, (_, nth) => bytes.readInt32LE(nth * 4));
    return { fromYear, toYear, places: fordList(at, new Uint8Array(at.length / 2)), severe: Uint8Array.from(Buffer.from(severe, "base64")) };
  }).catch((error: unknown) => { loaded = null; throw error; });
  return loaded;
}

export function bendCrashesOn(line: readonly Coordinate[], { fromYear, toYear, places, severe }: BendCrashList): BendCrashes | null {
  // A report names the place and not the way ridden, and none of these is at an intersection: any direction counts.
  const along = [...passesOn(line, places, () => true)]
    .flatMap(([at, passes]) => passes.map((pass) => ({ report: at, meters: pass.along, severe: severe[at / 2]! })))
    .sort((a, b) => a.meters - b.meters);
  const spots: BendCrashSpot[] = [];
  for (let from = 0; from < along.length;) {
    let to = from;
    while (to + 1 < along.length && along[to + 1]!.meters - along[to]!.meters <= SAME_BENDS_METERS) to += 1;
    const here = along.slice(from, to + 1);
    // A ride that winds past one report three times has still met one crash.
    const reports = [...new Map(here.map((one) => [one.report, one])).values()];
    if (reports.length >= OFTEN) spots.push({ fromMeters: Math.round(here[0]!.meters), toMeters: Math.round(here.at(-1)!.meters), crashes: reports.length, severe: reports.reduce((sum, one) => sum + one.severe, 0) });
    from = to + 1;
  }
  return spots.length === 0 ? null : { fromYear, toYear, spots };
}
