"use client";

/**
 * What the ride says about the road ahead of it (`useRoadAhead`): one card, only
 * when there is something to decide now, and a few plain rows in the menu for
 * the rest. Riding on is always the other answer, and nothing covers the map.
 */

import { useEffect, useEffectEvent, useRef, useState } from "react";

import { spokenDistance } from "@/application/free-ride/opportunity";
import { clockWords } from "@/application/planner/leave-time";
import { shortRoad } from "@/application/planner/ride-set";
import { storedCheckedLine } from "@/application/planner/ride-truth";
import { formatAway, formatDistance, formatDuration } from "@/application/planner/measurements";
import { formatManeuverDistance } from "@/application/ride-session/ride-focus-view-model";
import type { WayOff } from "@/application/ride-session/ways-off";

import { SAY_METERS, type FoundWay, type NoWay, type RoadAhead } from "./useRoadAhead";
import "./road-news.css";

const METERS_PER_MILE = 1609.344;
/** Under this the ride's own numbers wobble more than the rider is late. */
const LATE_MINUTES = 5;
/** This near, a shut road is said before a way around it is known. */
const SAY_AT_ONCE_METERS = 2.5 * METERS_PER_MILE;
/** Told once, a delay is told again when it has grown by this. */
const LATER_MINUTES = 15;

export interface RoadNewsContext {
  readonly alongMeters: number | null;
  readonly remainingSeconds: number | null;
  /** The time of the last fix. */
  readonly nowMs: number | null;
}

const inMiles = (meters: number): string => { const text = formatManeuverDistance(meters); return text === "now" ? "here" : `in ${text}`; };
const homeAt = (way: WayOff, { nowMs, remainingSeconds }: RoadNewsContext): string | null =>
  nowMs === null || remainingSeconds === null ? null : clockWords(new Date(nowMs + (remainingSeconds + way.addedSeconds) * 1000).toISOString());
/** Where to turn off, as the sign says it. */
const turnOf = (way: WayOff, unnamed = "the next turn"): string => (way.road === null ? unnamed : shortRoad(way.road));
const cost = (way: WayOff): string => {
  const minutes = Math.round(way.addedSeconds / 60);
  return minutes >= 1 ? `+${formatDuration(way.addedSeconds)}` : minutes <= -1 ? `${formatDuration(-way.addedSeconds)} shorter` : "no longer";
};
/** Rounding between two measured pieces, not a road. */
const TRACE_METERS = 5;
/** A way kept for no signal can be older than the ride: how old is said from here on. */
const OLD_CHECK_MS = 12 * 3_600_000;
const daysAgo = (ms: number): string => { const days = Math.max(1, Math.round(ms / 86_400_000)); return days === 1 ? "a day ago" : `${days} days ago`; };
/** What a way costs beyond its time: what it leaves out, what nobody looked at, and gravel. Never left out, never softened. */
const caveats = (way: WayOff, nowMs: number | null): readonly string[] => [
  ...way.skips.map((name) => `skips ${name}`),
  ...(!way.closureChecked ? ["closures not checked"] : nowMs !== null && nowMs - way.checkedAtMs > OLD_CHECK_MS ? [`closures checked ${daysAgo(nowMs - way.checkedAtMs)}`] : []),
  ...(way.surface !== null && way.surface.unpavedMeters > TRACE_METERS ? [`${formatAway(way.surface.unpavedMeters)} unpaved`] : []),
];

/** The way home, as the card and the ride's voice both give it: where to turn, when home, and everything nobody checked. */
export function homeWords(home: WayOff, context: RoadNewsContext): string {
  const at = homeAt(home, context);
  return [`${turnOf(home, "The next way home")} ${inMiles(home.leaveMeters - (context.alongMeters ?? 0))}`, ...(at === null ? [] : [`home ${at}`]), ...caveats(home, context.nowMs)].join(" · ");
}

/** Why nothing is offered. "None" is only said by a router that looked. */
const NO_WAY: Readonly<Record<NoWay, string>> = {
  looking: "Looking for a way around…", none: "No way around found", unknown: "Couldn't look for a way around", passed: "The way around is behind you", beyond: "The way around is past the closed road",
};
const wayOf = (way: FoundWay | "unasked" | undefined): WayOff | null => (way === undefined || typeof way === "string" ? null : way);

export interface RoadNews {
  readonly tone: "shut" | "late";
  readonly title: string;
  /** What the road authority wrote; it may be long, and is cut short. */
  readonly reason: string | null;
  /** The way off, with everything nobody checked: never cut short. */
  readonly text: string;
  readonly way: WayOff | null;
  readonly action: string;
}

/** The one thing worth a card now, and saying it aloud once. */
export function useRoadNews({ road, context, say }: { readonly road: RoadAhead; readonly context: RoadNewsContext; readonly say: (text: string) => void }): { readonly news: RoadNews | null; readonly rideOn: () => void } {
  const [passedOver, setPassedOver] = useState<{ readonly shut: ReadonlySet<string>; readonly lateMinutes: number }>({ shut: new Set(), lateMinutes: -Infinity });
  const along = context.alongMeters ?? 0;
  const { shut, home, late } = road;
  const leaveIn = (way: WayOff | null): number => (way === null ? Infinity : way.leaveMeters - along);
  const around = wayOf(shut?.way);

  const shutNow = shut !== null && Math.min(shut.inMeters, leaveIn(around)) < SAY_METERS;
  const lateNow = !shutNow && late !== null && late.minutes >= LATE_MINUTES && home !== null && leaveIn(home) < SAY_METERS;

  // A road that is shut is said when it is near, way or no way; the way is said once it is there.
  const shutDue = shut !== null && shutNow && (shut.way !== "looking" || shut.inMeters < SAY_AT_ONCE_METERS);
  const wayDue = shutDue && shut.way !== "looking";
  const spoken = useRef(new Set<string>());
  const lateSaid = useRef(-Infinity);
  const speak = useEffectEvent(() => {
    const words: string[] = [];
    if (shut !== null && shutDue && !spoken.current.has(shut.id)) {
      spoken.current.add(shut.id);
      words.push(`${shut.prohibited ? "A road ahead may be off limits" : "A road ahead is reported closed"}, ${shut.inMeters < 200 ? "here" : `in ${spokenDistance(shut.inMeters)}`}.`);
    }
    if (shut !== null && wayDue && !spoken.current.has(`way:${shut.id}`)) {
      spoken.current.add(`way:${shut.id}`);
      words.push(around === null ? `${NO_WAY[shut.way as NoWay]}.` : `There is a way around in ${spokenDistance(leaveIn(around))}.`);
    }
    if (words.length === 0 && lateNow && late.minutes >= lateSaid.current + LATER_MINUTES) {
      lateSaid.current = late.minutes;
      words.push(`You are ${late.minutes} minutes late for ${clockWords(late.at)}. There is an early way home in ${spokenDistance(leaveIn(home))}.`);
    }
    if (words.length > 0) say(words.join(" "));
  });
  const due = shutDue ? `${shut.id}:${wayDue}` : lateNow ? `late:${Math.floor(late.minutes / LATER_MINUTES)}` : null;
  useEffect(() => { if (due !== null) speak(); }, [due]);

  let news: RoadNews | null = null;
  if (shutNow && !passedOver.shut.has(shut.id)) {
    news = {
      tone: "shut",
      title: `${shut.prohibited ? "May be off limits" : "Reported closed"} ${inMiles(shut.inMeters)}`,
      reason: shut.message,
      text: around === null ? NO_WAY[shut.way as NoWay] : [`${turnOf(around)} ${inMiles(leaveIn(around))}`, cost(around), ...caveats(around, context.nowMs)].join(" · "),
      way: around,
      action: "Go around",
    };
  } else if (lateNow && late.minutes >= passedOver.lateMinutes + LATER_MINUTES) {
    news = {
      tone: "late",
      title: `${formatDuration(late.minutes * 60)} late for ${clockWords(late.at)}`,
      reason: null,
      text: homeWords(home, context),
      way: home,
      action: "Home early",
    };
  }
  return {
    news,
    rideOn: () => setPassedOver((before) => (shutNow ? { ...before, shut: new Set([...before.shut, shut.id]) } : { ...before, lateMinutes: late?.minutes ?? before.lateMinutes })),
  };
}

export function RoadNewsCard({ news, busy, onTake, onRideOn }: { readonly news: RoadNews; readonly busy: boolean; readonly onTake: (way: WayOff) => void; readonly onRideOn: () => void }) {
  const { way } = news;
  return (
    <section className="og-road-news" data-testid="road-news" data-tone={news.tone} aria-label="The road ahead">
      <p>
        <strong data-testid="road-news-title">{news.title}</strong>
        {news.reason === null ? null : <span className="og-road-news__reason" data-testid="road-news-reason">{news.reason}</span>}
        <span data-testid="road-news-text">{news.text}</span>
      </p>
      <div>
        {way === null ? null : <button type="button" className="og-ride__action og-ride__action--primary" data-testid="road-news-take" disabled={busy} onClick={(): void => onTake(way)}>{news.action}</button>}
        <button type="button" className="og-ride__action" data-testid="road-news-ride-on" onClick={onRideOn}>Ride on</button>
      </div>
    </section>
  );
}

function Row({ id, title, detail, action, busy = false, onPress }: { readonly id: string; readonly title: string; readonly detail: string; readonly action?: string | undefined; readonly busy?: boolean; readonly onPress?: (() => void) | undefined }) {
  return (
    <li className="og-road-row" data-testid={`road-row-${id}`}>
      <p><strong>{title}</strong><span>{detail}</span></p>
      {action === undefined ? null : <button type="button" className="og-ride__action" disabled={busy} onClick={onPress} data-testid={`road-row-${id}-take`}>{action}</button>}
    </li>
  );
}

/** The menu's answer to "what is ahead, and can I get off this?" */
export function RoadNewsRows({ road, context, noSignal, busy, onTake }: { readonly road: RoadAhead; readonly context: RoadNewsContext; readonly noSignal: boolean; readonly busy: boolean; readonly onTake: (way: WayOff) => void }) {
  const { shut, check, askedAtMs, home, homeLooking, homeNone, unpaved } = road;
  const along = context.alongMeters ?? 0;
  const asked = askedAtMs === null ? null : `as of ${clockWords(new Date(askedAtMs).toISOString())}`;
  const at = home === null ? null : homeAt(home, context);
  const around = wayOf(shut?.way);
  const paved = wayOf(unpaved?.way);
  return (
    <ul className="og-road-rows" data-testid="road-rows" aria-label="The road ahead">
      {shut !== null ? (
        <Row id="shut" title={`${shut.prohibited ? "May be off limits" : "Reported closed"} ${inMiles(shut.inMeters)}`}
          detail={[!shut.near ? "a way around is looked for closer to it" : around === null ? NO_WAY[shut.way as NoWay] : [`${turnOf(around)} ${inMiles(around.leaveMeters - along)}`, cost(around), ...caveats(around, context.nowMs)].join(" · "), ...(asked === null ? [] : [asked])].join(" · ")}
          action={around === null ? undefined : "Go around"} busy={busy} onPress={around === null ? undefined : (): void => onTake(around)} />
      ) : (
        <Row id="roads" title={storedCheckedLine(check).text} detail={asked ?? (noSignal ? "needs signal" : "asking the road authorities")} />
      )}
      {home !== null ? (
        <Row id="home" title={at === null ? "Home early" : `Home early · ${at}`}
          detail={[`${turnOf(home, "a turn")} ${inMiles(home.leaveMeters - along)}`, `${formatDuration(-home.addedSeconds)} sooner`, ...caveats(home, context.nowMs)].join(" · ")}
          action="Take it" busy={busy} onPress={(): void => onTake(home)} />
      ) : homeLooking ? <Row id="home" title="Home early" detail="looking for a shorter way back" />
        : homeNone ? <Row id="home" title="No early way home" detail="none found that saves 15 min" /> : null}
      {unpaved === null ? null : (
        <Row id="unpaved" title={`Unpaved for ${formatDistance(unpaved.forMeters)} ${inMiles(unpaved.inMeters)}`}
          detail={unpaved.way === "unasked" ? "as planned" : paved === null ? NO_WAY[unpaved.way as NoWay] : pavedWords(paved, context.nowMs)}
          action={unpaved.way === "unasked" ? (noSignal ? undefined : "Way around") : paved === null ? undefined : "Go around"} busy={busy}
          onPress={unpaved.way === "unasked" ? unpaved.look : paved === null ? undefined : (): void => onTake(paved)} />
      )}
    </ul>
  );
}

/** A way around the gravel, with exactly what is known of its own surface: "all paved" only when every foot of it was measured. */
function pavedWords(way: WayOff, nowMs: number | null): string {
  const { surface } = way;
  const known = surface === null || surface.unknownMeters >= way.leg.distanceMeters * 0.9 ? ["surface unknown"]
    : surface.unpavedMeters <= TRACE_METERS && surface.unknownMeters <= TRACE_METERS ? ["all paved"]
      : surface.unknownMeters <= TRACE_METERS ? [] : [`${formatAway(surface.unknownMeters)} unknown surface`];
  return [turnOf(way), cost(way), ...known, ...caveats(way, nowMs)].join(" · ");
}
