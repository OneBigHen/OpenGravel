"use client";

/**
 * What lies ahead on the ride being ridden, and the ways off it.
 *
 * It asks quietly and early: whether a road ahead is reported shut and the way
 * around it, and a few junctions to go home from. All of it stays on the phone,
 * so it is there when the signal is not. Nothing here changes the ride.
 */

import { useEffect, useEffectEvent, useMemo, useState, useSyncExternalStore } from "react";
import type { StoreApi } from "zustand";

import { homeByOf, isOver, subscribeHomeBy } from "@/application/planner/home-by";
import { askRoads, roadsAskedAt } from "@/application/planner/road-gate";
import { stoppingNotices, type LineCheck } from "@/application/route-intelligence/line-check";
import { homeAsks, spotsAlong, stillAhead, turnOffAt, unpavedAhead, type WayOff, type WayOffAsk } from "@/application/ride-session/ways-off";
import { keepAhead, readAhead, withWaysHome, type KnownAhead } from "@/application/ride-session/ways-off-memory";
import type { SurfaceRunSpan } from "@/application/ride-session/surface-ahead";
import type { WaterCrossings } from "@/application/water/crossings";
import type { BendCrashes } from "@/application/water/bend-crashes";
import type { RoadGrip } from "@/application/water/grip";
import type { LaneApproach } from "@/application/water/lanes";
import { fetchWaterCrossings } from "@/application/water/fetch-crossings";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import type { RideFocusStore } from "@/ui/stores/ride-focus-store";

const METERS_PER_MILE = 1609.344;
/** Asked again this often; road news itself is remembered for ten minutes. */
const ASK_EVERY_MS = 3 * 60_000;
/** A way around is looked for this far ahead, and said this far ahead. */
const LOOK_METERS = 30 * METERS_PER_MILE;
export const SAY_METERS = 5 * METERS_PER_MILE;
/** Nobody answered: asked again after this, and not for ever. */
const AGAIN_MS = 60_000;
const TRIES = 6;
/** With more of it off pavement than this, gravel is what the ride is for. */
const GRAVEL_RIDE_SHARE = 0.25;
const LOOP_METERS = 1_500;
/** The start of a ride has its own things to ask the router. */
const LOOK_AFTER_MS = 6_000;

/** Why there is no way to offer: still looking, looked and there is none, nobody could say, its turn is behind the rider, or beyond a road that is shut. */
export type NoWay = "looking" | "none" | "unknown" | "passed" | "beyond";
export type FoundWay = WayOff | NoWay;

export interface ShutAhead {
  readonly id: string;
  readonly inMeters: number;
  /** Near enough for a way around it to be looked for. */
  readonly near: boolean;
  /** "Gun Club Road reported closed: …", or `null` when only the place is known. */
  readonly message: string | null;
  readonly prohibited: boolean;
  readonly way: FoundWay;
}

export interface RoadAhead {
  readonly shut: ShutAhead | null;
  /** What the road authorities said of the whole ride; `null` when nobody has answered. */
  readonly check: LineCheck | null;
  /** When they were asked. */
  readonly askedAtMs: number | null;
  /** The water crossings mapped on this ride; `null` when nobody has answered. */
  readonly water: WaterCrossings | null;
  /** The next junction to go home from, still ahead. */
  readonly home: WayOff | null;
  readonly homeLooking: boolean;
  /** The whole loop was looked over and there is no way home worth taking. */
  readonly homeNone: boolean;
  /** Minutes past the time the rider wanted to be back, at the pace the ride has now; `null` when there is no such time or they make it. */
  readonly late: { readonly minutes: number; readonly at: string } | null;
  /** The next stretch off pavement, and the way around it once the rider asked for one. */
  readonly unpaved: { readonly inMeters: number; readonly forMeters: number; readonly way: FoundWay | "unasked"; readonly look: () => void } | null;
}

const idOf = (routeKey: string, { fromMeters, toMeters }: { readonly fromMeters: number; readonly toMeters: number }): string => `${routeKey}:${Math.round(fromMeters)}-${Math.round(toMeters)}`;

export function useRoadAhead({ store, routeKey, rideId, line, surfaceRuns, alongMeters, onRoute, speedMps, remainingSeconds, stoodMinutes, nowMs, noSignal, keptHomes, keptWater, keptGrip, keptBends, keptLanes, onHomes }: {
  readonly store: StoreApi<RideFocusStore>;
  /** The route being followed; `null` when no ride is guided. */
  readonly routeKey: string | null;
  readonly rideId: string | null;
  readonly line: readonly Coordinate[];
  readonly surfaceRuns: readonly SurfaceRunSpan[];
  readonly alongMeters: number | null;
  readonly onRoute: boolean;
  readonly speedMps: number | null;
  readonly remainingSeconds: number | null;
  /** Minutes stood still so far; `null` when nobody counted them. */
  readonly stoodMinutes: number | null;
  /** The time of the last fix. */
  readonly nowMs: number | null;
  readonly noSignal: boolean;
  /** Ways home stored with this ride before it was ridden; they stand in until the router has been asked today. */
  readonly keptHomes?: readonly WayOff[] | undefined;
  /** Where the crossings are, stored with this ride before it was ridden; river levels are not, they would be old. */
  readonly keptWater?: readonly number[] | undefined;
  /** Its angled tracks and steel decks, stored the same way. */
  readonly keptGrip?: RoadGrip | undefined;
  /** Its bends with repeated crashes, stored the same way. */
  readonly keptBends?: BendCrashes | undefined;
  /** The lanes before its junctions, stored the same way. */
  readonly keptLanes?: readonly LaneApproach[] | undefined;
  /** Told once when every place on this ride was asked about just now, from `fromMeters` on. */
  readonly onHomes?: ((homes: readonly WayOff[], fromMeters: number) => void) | undefined;
}): RoadAhead {
  // Off the line for a moment nothing starts over: a ride counts as under way once it was on its line.
  const [begun, setBegun] = useState<string | null>(null);
  if (onRoute && alongMeters !== null && routeKey !== null && line.length >= 2 && begun !== routeKey) setBegun(routeKey);
  const riding = routeKey !== null && begun === routeKey;
  const online = riding && !noSignal;

  // Everything found out about this ride, in one place and on the phone: a reload with no signal still has it.
  const [stored, setStored] = useState<KnownAhead | null>(null);
  if (riding && (stored?.routeKey !== routeKey || stored.points !== line.length)) setStored(readAhead(routeKey, line.length));
  const known = riding && stored?.routeKey === routeKey && stored.points === line.length ? stored : null;
  const learn = useEffectEvent((change: (before: KnownAhead) => KnownAhead): void => setStored((before) => (before === null || before.routeKey !== routeKey || before.points !== line.length ? before : change(before))));
  useEffect(() => { if (known !== null) keepAhead(known); }, [known]);

  useEffect(() => {
    if (!online) return;
    let live = true;
    const ask = (): void => {
      void askRoads(line).then((answer) => {
        if (!live || !answer.answered || answer.check === null) return;
        const roads = { check: answer.check, atMs: roadsAskedAt(line) ?? Date.now() };
        learn((before) => (before.roads?.atMs === roads.atMs ? before : { ...before, roads }));
      });
    };
    ask();
    const timer = window.setInterval(ask, ASK_EVERY_MS);
    return () => { live = false; window.clearInterval(timer); };
  }, [online, line]);
  const check = known?.roads?.check ?? null;

  // The map's crossings do not change on the way: one answer is enough, and it stays when the signal goes.
  const waterUnknown = known !== null && known.water === undefined;
  useEffect(() => {
    if (!online || !waterUnknown) return;
    const stop = new AbortController();
    let timer = 0;
    const ask = async (tries: number): Promise<void> => {
      const water = await fetchWaterCrossings(line, fetch, stop.signal);
      if (stop.signal.aborted) return;
      if (water !== null) learn((before) => ({ ...before, water }));
      else if (tries > 1) timer = window.setTimeout(() => void ask(tries - 1), AGAIN_MS);
    };
    void ask(TRIES);
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [online, waterUnknown, line]);

  const waterKept = useMemo<WaterCrossings | null>(() => (keptWater === undefined && keptGrip === undefined && keptBends === undefined && keptLanes === undefined ? null
    : { alongMeters: keptWater ?? [], river: null, riversRead: false, ...(keptGrip === undefined ? {} : { grip: keptGrip }), ...(keptBends === undefined ? {} : { bends: keptBends }), ...(keptLanes === undefined ? {} : { lanes: keptLanes }) }), [keptWater, keptGrip, keptBends, keptLanes]);

  const [gaveUp, setGaveUp] = useState<string | null>(null);
  /** Every place was answered for on this visit: news, and not what a reload found on the phone. */
  const [answered, setAnswered] = useState<string | null>(null);
  /** The places still to ask about. One that was answered is never asked about again, however often the signal comes and goes. */
  const openAsks = useEffectEvent((all: readonly WayOffAsk[]): readonly WayOffAsk[] => all.filter((ask) => ask.kind === "home" && known?.asked.includes(ask.atMeters) !== true));
  const [asks, setAsks] = useState<{ readonly routeKey: string; readonly all: readonly WayOffAsk[] } | null>(null);
  if (known !== null && asks?.routeKey !== routeKey) setAsks({ routeKey: known.routeKey, all: homeAsks({ line }, alongMeters ?? 0) });
  const allAsks = asks?.routeKey === routeKey ? asks.all : null;
  const complete = known?.complete === true;
  useEffect(() => {
    if (!online || routeKey === null || allAsks === null || complete) return;
    const stop = new AbortController();
    let timer = 0;
    const look = async (tries: number): Promise<void> => {
      let unanswered = false;
      for (const ask of openAsks(allAsks)) {
        const way = await store.getState().findWayOff(ask, stop.signal).catch(() => undefined);
        if (stop.signal.aborted) return;
        if (way === undefined || ask.kind !== "home") { unanswered = true; continue; }
        learn((before) => ({ ...before, asked: [...before.asked, ask.atMeters],
          homes: way === null ? before.homes : withWaysHome([way], before.homes) }));
      }
      if (!unanswered) { learn((before) => ({ ...before, complete: true })); setAnswered(routeKey); }
      else if (tries > 1) timer = window.setTimeout(() => void look(tries - 1), AGAIN_MS);
      else setGaveUp(routeKey);
    };
    timer = window.setTimeout(() => void look(TRIES), LOOK_AFTER_MS);
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [online, routeKey, allAsks, complete, store]);

  const tellHomes = useEffectEvent(() => { if (known !== null) onHomes?.(known.homes, Math.min(...known.asked)); });
  const news = complete && answered === routeKey;
  useEffect(() => { if (news) tellHomes(); }, [news, routeKey]);

  const along = alongMeters ?? 0;
  const blocks = check?.blocks ?? [];
  const block = riding && alongMeters !== null ? blocks.find(({ toMeters }) => toMeters > along) ?? null : null;
  const loose = useMemo(() => (riding ? unpavedAhead(surfaceRuns, along) : null), [riding, surfaceRuns, along]);
  /** A way only counts while its turn is ahead, and the road up to that turn is open. */
  const reachable = (way: WayOff): boolean => stillAhead(way, along, speedMps) && !(block !== null && block.fromMeters <= turnOffAt(way));

  // A way around what is shut comes first. Gravel is looked around too, before the signal goes; on a ride made of it, only when the rider asks.
  const [wanted, setWanted] = useState<string | null>(null);
  const mostlyLoose = useMemo(() => {
    const meters = surfaceRuns.reduce((sum, { from, to, kind }) => (kind === "gravel" || kind === "dirt" ? sum + to - from : sum), 0);
    return meters > GRAVEL_RIDE_SHARE * (surfaceRuns.at(-1)?.to ?? Infinity);
  }, [surfaceRuns]);
  const shutId = block !== null && routeKey !== null && block.fromMeters - along < LOOK_METERS ? idOf(routeKey, block) : null;
  const looseId = loose === null || routeKey === null ? null : `loose:${idOf(routeKey, loose)}`;
  const askFor = useEffectEvent((id: string): WayOffAsk | null => {
    if (id === shutId && block !== null) return { kind: "around", ...block };
    return id === looseId && loose !== null ? { kind: "around", ...loose, avoid: spotsAlong(line, loose) } : null;
  });
  const [tried, setTried] = useState<ReadonlyMap<string, number>>(new Map());
  const timesTried = (id: string): number => tried.get(id) ?? 0;
  // One at a time; one that nobody answers for does not hold up the other.
  const next = [shutId, wanted === looseId || !mostlyLoose ? looseId : null]
    .filter((id): id is string => id !== null && known !== null && known.around[id] === undefined)
    .sort((first, second) => timesTried(first) - timesTried(second))[0] ?? null;
  const nextTimes = next === null ? 0 : timesTried(next);
  useEffect(() => {
    if (!online || next === null) return;
    const stop = new AbortController();
    const look = async (): Promise<void> => {
      const ask = askFor(next);
      if (ask === null) return;
      const way = await store.getState().findWayOff(ask, stop.signal).catch(() => undefined);
      if (stop.signal.aborted) return;
      if (way === undefined) setTried((before) => new Map([...before, [next, nextTimes + 1]]));
      else learn((before) => ({ ...before, around: { ...before.around, [next]: way } }));
    };
    const timer = window.setTimeout(() => void look(), nextTimes === 0 ? 0 : nextTimes < TRIES ? AGAIN_MS / 3 : AGAIN_MS);
    return () => { stop.abort(); window.clearTimeout(timer); };
  }, [online, next, nextTimes, store]);
  const wayFor = (id: string): FoundWay => {
    const way = known?.around[id];
    if (way === undefined) return noSignal || timesTried(id) >= TRIES ? "unknown" : "looking";
    if (way === null) return "none";
    return reachable(way) ? way : stillAhead(way, along, speedMps) ? "beyond" : "passed";
  };

  const notice = block === null || check === null ? undefined
    : stoppingNotices(check).filter(({ mile }) => mile !== undefined).sort((first, second) => Math.abs(first.mile! * METERS_PER_MILE - block.fromMeters) - Math.abs(second.mile! * METERS_PER_MILE - block.fromMeters))[0];
  const shut: ShutAhead | null = block === null || routeKey === null ? null : {
    id: idOf(routeKey, block), near: shutId !== null, inMeters: Math.max(0, block.fromMeters - along), message: notice?.message ?? null, prohibited: notice?.code === "access-prohibited", way: shutId === null ? "looking" : wayFor(shutId),
  };

  const home = !riding || alongMeters === null ? null : known?.homes.find(reachable) ?? (complete ? undefined : keptHomes?.find(reachable)) ?? null;

  // A ride that ends somewhere else has no "home" to go back to.
  const loop = useMemo(() => line.length > 2 && homeAsks({ line }, 0).length > 0 && haversine(line[0]!, line.at(-1)!) < LOOP_METERS, [line]);
  const homeBy = useSyncExternalStore(subscribeHomeBy, () => (rideId === null ? null : homeByOf(rideId)), () => null);
  const over = homeBy === null || nowMs === null || isOver(homeBy, nowMs) || remainingSeconds === null || !riding ? null : Math.ceil((nowMs + remainingSeconds * 1000 + Math.max(0, homeBy.stopMinutes - (stoodMinutes ?? homeBy.stopMinutes)) * 60_000 - Date.parse(homeBy.at)) / 60_000);

  return {
    shut,
    check,
    askedAtMs: known?.roads?.atMs ?? null,
    water: known?.water ?? (riding ? waterKept : null),
    home,
    homeLooking: loop && riding && !complete && gaveUp !== routeKey && !noSignal,
    homeNone: loop && riding && complete && known.homes.length === 0,
    late: over !== null && homeBy !== null && over > 0 ? { minutes: over, at: homeBy.at } : null,
    unpaved: loose === null || looseId === null ? null : {
      inMeters: loose.fromMeters - along, forMeters: loose.toMeters - loose.fromMeters,
      way: mostlyLoose && wanted !== looseId && known?.around[looseId] === undefined ? "unasked" : wayFor(looseId),
      look: () => setWanted(looseId),
    },
  };
}
