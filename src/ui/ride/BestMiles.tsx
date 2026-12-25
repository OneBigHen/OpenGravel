"use client";

/**
 * The best miles of a ride just ridden, on its card: where they were, and three
 * things to do with them. They can be moved along the ride first, but never to
 * where it began or ended.
 */

import dynamic from "next/dynamic";
import { useEffect, useMemo, useRef, useState } from "react";

import { openAroundMiles, saveMiles, type MilesDeps } from "@/application/library/miles-ride";
import { UNNAMED_STRETCH } from "@/application/planner/keep-stretch";
import { milesWords } from "@/application/planner/surface-facts";
import { milesLine, milesToKeep, moveMiles, type BestMiles as FoundMiles, type MilesToKeep } from "@/application/ride-metrics/best-miles";
import type { ShareServicePort } from "@/application/sharing/share-commands";
import type { Coordinate } from "@/domain/ride/types";
import { onDemand } from "@/ui/on-demand";
import { RideLineMap, useRecapMap, type RecapMap } from "./RecapPoster";
import "./best-miles.css";

const SharePanel = dynamic(onDemand(() => import("@/ui/next/SharePanel").then((mod) => mod.SharePanel), "Sharing needs a signal."));

/** Said before an unsaved ride on the map is left behind. */
const REPLACES_RIDE = "This takes the place of the ride on your map, which is not saved.";

/** What the card needs to do something with a ride's best miles. */
export interface MilesPort {
  /** The library ride they are cut from. */
  readonly rideId: string;
  /** The whole track of that ride; `null` when this phone does not have it. */
  readonly track: () => Promise<readonly Coordinate[] | null>;
  /** Found when the ride ended, with the plan at hand. */
  readonly found: FoundMiles | null | undefined;
  /** Where the rider lives, as far as they said. */
  readonly homes: () => readonly Coordinate[];
  readonly deps: () => MilesDeps;
  readonly share: ShareServicePort;
  /** The ride on the map has changes that building another would leave behind. */
  readonly wouldReplace?: () => boolean;
  /** Leaves for the home, which then opens on rides along these miles. */
  readonly leave: () => void;
}

export function useBestMiles(port: MilesPort | undefined): MilesToKeep | null {
  const [best, setBest] = useState<MilesToKeep | null>(null);
  useEffect(() => {
    let live = true;
    void port?.track().then((track) => { if (live) setBest(track === null ? null : milesToKeep(track, port.found, port.homes())); }, () => undefined);
    return () => { live = false; };
  }, [port]);
  return best;
}

const lengthWords = ({ fromMeters, toMeters }: MilesToKeep): string => milesWords(toMeters - fromMeters);

/** One row under the ride: its best road, and the way in. */
export function BestMilesRow({ best, onOpen }: { readonly best: MilesToKeep; readonly onOpen: () => void }) {
  return (
    <button type="button" className="og-best-row" data-testid="best-miles" onClick={onOpen}>
      <i aria-hidden="true" /><span><small>Best miles</small><strong>{best.name ?? "Where it bends most"}</strong></span><b>{lengthWords(best)} mi</b>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
    </button>
  );
}

/** The ground a stretch lies in, with room around it for its ends to be moved. */
function groundOf(line: readonly Coordinate[]): readonly Coordinate[] {
  const [lons, lats] = [line.map(({ lon }) => lon), line.map(({ lat }) => lat)];
  const [west, east, south, north] = [Math.min(...lons), Math.max(...lons), Math.min(...lats), Math.max(...lats)];
  const [x, y] = [(east - west) * 0.2, (north - south) * 0.2];
  return [{ lon: west - x, lat: south - y }, { lon: east + x, lat: north + y }];
}

export function BestMiles({ best, port, rideLine, map, onClose }: {
  readonly best: MilesToKeep;
  readonly port: MilesPort;
  readonly rideLine: readonly Coordinate[];
  readonly map: RecapMap;
  readonly onClose: () => void;
}) {
  const [miles, setMiles] = useState(best);
  const [settled, setSettled] = useState(best);
  const [typed, setTyped] = useState<string | null>(null);
  const [busy, setBusy] = useState<"build" | "save" | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [asked, setAsked] = useState(false);
  const working = useRef(false);
  const [sharing, setSharing] = useState(false);
  const title = useRef<HTMLHeadingElement | null>(null);
  useEffect(() => title.current?.focus({ preventScroll: true }), []);

  const line = useMemo(() => milesLine(miles), [miles]);
  const ground = useMemo(() => groundOf(milesLine(settled)), [settled]);
  const image = useRecapMap(ground, map);
  // The name it was found with belongs to that road: it goes when most of the miles are another one.
  const still = Math.min(miles.toMeters, best.toMeters) - Math.max(miles.fromMeters, best.fromMeters);
  const name = typed ?? (still * 2 >= miles.toMeters - miles.fromMeters ? best.name ?? "" : "");
  const called = name.trim();
  const key = `${called}|${miles.fromMeters}|${miles.toMeters}`;
  const cut = { name: called, line, from: { type: "derived" as const, sourceId: port.rideId } };

  const run = async (what: "build" | "save", work: () => Promise<void>): Promise<void> => {
    // Two quick taps are one: the second can land before the buttons are off.
    if (working.current) return;
    working.current = true;
    setBusy(what);
    setProblem(null);
    try { await work(); }
    catch { working.current = false; setBusy(null); setProblem(what === "save" ? "That did not save. Try again." : "That did not open. Try again."); }
  };
  const build = async (): Promise<void> => {
    if (!asked && port.wouldReplace?.() === true) { setAsked(true); return; }
    await run("build", async () => { await openAroundMiles(cut, port.deps()); port.leave(); });
  };
  const save = (): Promise<void> => run("save", async () => { await saveMiles(cut, port.deps()); setSaved(key); working.current = false; setBusy(null); });

  const slider = (end: "from" | "to", label: string, at: number) => (
    <label><span>{label}</span>
      <input type="range" data-testid={`best-miles-${end}`} min={Math.round(miles.leastMeters)} max={Math.round(miles.mostMeters)} step={100} value={Math.round(at)}
        aria-valuetext={`${milesWords(at - miles.leastMeters)} miles along, ${lengthWords(miles)} miles in all`}
        onChange={(event) => { const at = Number(event.currentTarget.value); setMiles((last) => moveMiles(last, end, at)); }} onPointerUp={() => setSettled(miles)} onKeyUp={() => setSettled(miles)} /></label>
  );
  // A mile can go either way only where the ride gives it room.
  const canMove = miles.mostMeters - miles.leastMeters > best.toMeters - best.fromMeters + 200;
  const source = useMemo(() => ({
    sourceRevision: 0, title: called || "A road worth riding", route: { segments: [line] }, summary: null, surface: { preference: "mixed" as const, unknownSurfacePolicy: "allow-with-warning" as const },
    provenance: "recorded" as const, authorPseudonym: null, miles: true as const,
  }), [called, line]);

  return (
    <section className="og-ride-card og-best" data-testid="best-miles-panel" aria-labelledby="og-best-title">
      <div className="og-ride-card__plate">
        <header><p>Best miles</p><h3 id="og-best-title" ref={title} tabIndex={-1}>{called || UNNAMED_STRETCH.replace(/^t/, "T")}<b data-testid="best-miles-length">{lengthWords(miles)} mi</b></h3></header>
        <RideLineMap line={rideLine} frame={ground} best={line} held map={map} image={image} label={`${called || "The best miles"}, ${lengthWords(miles)} miles of this ride.`} />
        <div className="og-best__set">
          <label><span>Name</span><input type="text" value={name} maxLength={80} placeholder="What do you call it?" enterKeyHint="done" data-testid="best-miles-name" onChange={(event) => setTyped(event.target.value)} /></label>
          {canMove ? <>{slider("from", "Starts", miles.fromMeters)}{slider("to", "Ends", miles.toMeters)}</> : null}
        </div>
      </div>
      {asked && busy === null && problem === null ? <p className="og-ride-card__message" role="alert">{REPLACES_RIDE}</p> : null}
      {problem === null ? null : <p className="og-ride-card__message" role="alert">{problem}</p>}
      <button type="button" className="og-ride__action og-ride__action--primary" data-testid="best-miles-build" disabled={busy !== null} onClick={() => void build()}>{busy === "build" ? "Opening…" : asked ? "Build it anyway" : "Build a ride around it"}</button>
      <div className="og-ride-card__actions">
        <button type="button" className="og-ride__action" data-testid="best-miles-save" disabled={busy !== null || saved === key} onClick={() => void save()}>{busy === "save" ? "Saving…" : saved === key ? "Saved" : "Save"}</button>
        <button type="button" className="og-ride__action" data-testid="best-miles-share" disabled={busy !== null} onClick={() => setSharing(true)}>Share</button>
        <button type="button" className="og-ride__action" data-testid="best-miles-close" disabled={busy !== null} onClick={onClose}>Back</button>
      </div>
      <p className="og-best__told" role="status">{saved === key ? "In your Library, under Planned." : "Stays clear of where this ride began and ended."}</p>
      {sharing ? <SharePanel service={port.share} source={source} waypoints={[]} onPhone={undefined} onClose={() => setSharing(false)} /> : null}
    </section>
  );
}
