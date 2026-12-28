"use client";

/**
 * Asking the ride out loud: press once, say it, hear the answer. Gas, food or
 * any place, how far is left, the next turn, the way home, the voice on or off.
 *
 * Asking changes nothing by itself. Anything that would move the route is a
 * question first, and only a "yes" (said, or on the big button) does it.
 */

import { openWords } from "@/application/places/opening-hours";
import { useEffect, useRef, useState } from "react";

import type { PlaceMatch, PlaceSearchPort } from "@/application/geocoding/place-search";
import { formatDuration } from "@/application/planner/measurements";
import type { RideFocusSecondary, RideFocusViewModel } from "@/application/ride-session/ride-focus-view-model";
import { pointsAheadOfRider, type AheadRideInterestPoint, type RideInterestPoint } from "@/application/ride-interest";
import { FUEL_LOOK_AHEAD_MILES, wholeMiles } from "@/application/ride-session/fuel-ahead";
import { RIDE_PHRASES, aloud, rideRequest, type RideListenPort } from "@/application/ride-session/ride-voice";
import { isVoiceMuted, setVoiceMuted } from "@/application/ride-session/voice-mute";
import type { NextStop } from "@/application/ride-session/ride-stops";
import type { WayOff } from "@/application/ride-session/ways-off";
import type { Coordinate } from "@/domain/ride/types";

import { alongRideDistanceLabel, alongRideExtraLabel, alongRidePlaces, mergeOutcomes, searchSpots, type AlongRidePlace } from "./along-ride-places";
import { homeWords, type RoadNewsContext } from "./RoadNews";
import type { RoadAhead } from "./useRoadAhead";
import "./road-news.css";

/** An answer has been read by then; a question waits longer. */
const ANSWER_MS = 10_000;
const QUESTION_MS = 25_000;
/** With no answer from the place search by then, there is no signal worth waiting for. Shorter than a card stays. */
const SEARCH_MS = 8_000;

/** What the ride itself can answer for, by what the place search would be asked. */
const KNOWN_KINDS: Readonly<Record<string, readonly string[]>> = { "gas station": ["fuel"], restaurant: ["food"], "coffee shop": ["coffee"] };

/** More than this of a misheard sentence is not worth reading on a bike. */
const HEARD_MOST = 40;
const TRY = "Try “find gas”, “how far”, “next turn” or “head home”.";

interface VoiceCard {
  readonly title: string;
  readonly text?: string | undefined;
  /** What a yes does. */
  readonly yes?: { readonly label: string; readonly run: () => void };
  /** This asks whether to skip something, so "skip it" is a yes. */
  readonly skips?: true;
  /** What "next one" shows instead. */
  readonly another?: (() => VoiceCard) | undefined;
}

export interface RideVoiceInput {
  readonly listen: RideListenPort | undefined;
  readonly search: PlaceSearchPort | undefined;
  readonly guided: boolean;
  readonly line: readonly Coordinate[];
  readonly position: { readonly coordinate: Coordinate | null; readonly quality: string } | null;
  readonly alongMeters: number | null;
  readonly secondary: RideFocusSecondary | null;
  readonly guidance: RideFocusViewModel["guidance"] | null;
  readonly noSignal: boolean;
  /** Gas, food and coffee the ride already knows, for an answer with no signal. */
  readonly stops?: readonly RideInterestPoint[];
  /** Something lies over the card. A question nobody can see is over: no late "yes" may answer it. */
  readonly covered: boolean;
  readonly canReroute: boolean;
  /** The stop a rider can leave out. */
  readonly nextStop: NextStop | null;
  readonly road: RoadAhead;
  readonly roadContext: RoadNewsContext;
  /** The Free Ride's own way back, when it has been measured. */
  readonly wayHome: { readonly durationSeconds: number; readonly savedHome: boolean } | null;
  readonly onGo: (place: PlaceMatch) => void;
  readonly onSkip: (stop: NextStop) => void;
  /** A way off the ride being followed, or `null` for a Free Ride's way back. */
  readonly onHome: (way: WayOff | null) => void;
}

export interface RideVoice {
  /** The phone can listen, so the button is worth showing. */
  readonly ready: boolean;
  readonly listening: boolean;
  readonly card: VoiceCard | null;
  readonly press: () => void;
  readonly yes: () => void;
  readonly close: () => void;
}

export function useRideVoice(input: RideVoiceInput): RideVoice {
  const { listen, covered } = input;
  const [readyPort, setReadyPort] = useState<RideListenPort | null>(null);
  const [listening, setListening] = useState(false);
  const [card, setCard] = useState<VoiceCard | null>(null);
  /** Goes up with every press and close: an answer to an older question is dropped. */
  const turn = useRef(0);
  const looking = useRef<AbortController | null>(null);
  // The ride moves on while a rider is speaking: answers read where it is now.
  const now = useRef(input);
  useEffect(() => { now.current = input; });

  useEffect(() => {
    if (listen === undefined) return;
    let current = true;
    void listen.available().then((yes) => { if (current && yes) setReadyPort(listen); });
    return () => { current = false; };
  }, [listen]);

  // The ride ending, the menu opening or the screen going away ends the conversation, whatever stage it is at.
  useEffect(() => {
    if (listen === undefined || covered) return;
    return () => {
      turn.current += 1;
      looking.current?.abort();
      listen.stop();
      setListening(false);
      setCard(null);
    };
  }, [listen, covered]);

  const close = (): void => {
    turn.current += 1;
    looking.current?.abort();
    if (listening) listen?.stop();
    setListening(false);
    setCard(null);
  };

  // What was said and answered clears itself: nobody reaches for a phone to do it.
  useEffect(() => {
    if (card === null || listening) return;
    const timer = window.setTimeout(() => {
      // A question still being read out goes with its card: nothing listens for its yes any more.
      turn.current += 1;
      setCard(null);
    }, card.yes === undefined ? ANSWER_MS : QUESTION_MS);
    return () => window.clearTimeout(timer);
  }, [card, listening]);

  const placeCard = (rows: readonly AlongRidePlace[], at: number): VoiceCard => {
    const row = rows[at]!;
    const facts = [alongRideDistanceLabel(row), alongRideExtraLabel(row.extraMinutes), openWords(row.place)?.open === false ? "closed now" : null];
    return {
      title: row.place.name,
      text: facts.filter((fact) => fact !== null).join(" · ") || undefined,
      yes: { label: now.current.guided ? "Add stop" : "Go", run: () => now.current.onGo(row.place) },
      ...(at + 1 < rows.length ? { another: () => placeCard(rows, at + 1) } : {}),
    };
  };

  const knownCard = (rows: readonly AheadRideInterestPoint[], at: number): VoiceCard => ({
    title: rows[at]!.point.name,
    text: `${wholeMiles(rows[at]!.aheadMiles)} mi ahead · hours not checked`,
    ...(at + 1 < rows.length ? { another: () => knownCard(rows, at + 1) } : {}),
  });

  /** With no signal: only what the ride knew before. It can be ridden to along the line, not routed to. */
  const known = (query: string, said: string, category: boolean): VoiceCard => {
    const { stops = [], line, position, alongMeters } = now.current;
    const kinds = category ? KNOWN_KINDS[query] : undefined;
    const points = kinds === undefined ? [] : stops.filter(({ kind }) => kinds.includes(kind));
    if (points.length === 0) return { title: "No signal", text: "Places can be looked up once it is back." };
    if (position?.quality !== "fresh-good" || position.coordinate === null) return { title: "Waiting for GPS", text: "Ask again once it knows where you are." };
    const rows = pointsAheadOfRider(points, line, position.coordinate, { maxAheadMiles: FUEL_LOOK_AHEAD_MILES, alongMeters });
    return rows.length === 0 ? { title: `No more ${said} that we know of on this ride`, text: "Looking further needs signal." } : knownCard(rows, 0);
  };

  const find = async (query: string, said: string, category: boolean): Promise<VoiceCard> => {
    const { search, line, position, alongMeters, secondary, noSignal, canReroute } = now.current;
    if (noSignal) return known(query, said, category);
    if (search === undefined || !canReroute) return { title: "Can't add a stop to this ride" };
    if (position?.quality !== "fresh-good" || position.coordinate === null) return { title: "Waiting for GPS", text: "Ask again once it knows where you are." };
    const abort = new AbortController();
    looking.current = abort;
    const timer = window.setTimeout(() => abort.abort(), SEARCH_MS);
    const followed = now.current.guided ? line : [];
    const outcome = await Promise.race([
      Promise.all(searchSpots(followed, position.coordinate, alongMeters).map((bias) => search.search(query, { ...(bias === null ? {} : { bias }), signal: abort.signal }))).then(mergeOutcomes, () => null),
      new Promise<null>((resolve) => { abort.signal.addEventListener("abort", () => resolve(null), { once: true }); }),
    ]);
    window.clearTimeout(timer);
    if (outcome?.status !== "ok") return { title: "Place search didn't answer", text: "Try again in a moment." };
    const rows = alongRidePlaces({
      places: outcome.places, line: followed, position: position.coordinate, alongMeters,
      ...(category ? {} : { query: said }),
      remainingMeters: secondary?.remainingDistanceMeters ?? null, remainingSeconds: secondary?.remainingDurationSeconds ?? null,
    });
    // One said to be shut goes last; one nobody knows about keeps its place.
    const shut = (row: AlongRidePlace): boolean => openWords(row.place)?.open === false;
    const best = [...rows.filter((row) => !shut(row)), ...rows.filter(shut)];
    return best.length === 0 ? { title: `No ${said} found near here` } : placeCard(best, 0);
  };

  const home = (): VoiceCard => {
    const { guided, road, roadContext, wayHome, onHome, noSignal } = now.current;
    if (guided) {
      const way = road.home;
      if (way !== null) return { title: "Head home early?", text: homeWords(way, roadContext), yes: { label: "Home early", run: () => onHome(way) } };
      if (road.homeLooking) return { title: "Still looking for a way home", text: "Ask again in a moment." };
      return road.homeNone ? { title: "No early way home on this ride" } : { title: "Can't say if there is an early way home" };
    }
    if (noSignal) return { title: "No signal", text: "A way home needs it." };
    return {
      title: wayHome?.savedHome === false ? "Head back to the start?" : "Head home?",
      ...(wayHome === null ? {} : { text: formatDuration(wayHome.durationSeconds) }),
      yes: { label: "Go", run: () => onHome(null) },
    };
  };

  const skip = (): VoiceCard => {
    const { nextStop, canReroute, noSignal, onSkip } = now.current;
    if (nextStop === null) return { title: "No stop to skip" };
    if (noSignal || !canReroute) return { title: noSignal ? "No signal" : "Can't change this ride", text: "Ride on past it: the directions carry on after the stop." };
    return { title: `Skip ${nextStop.label}?`, skips: true, yes: { label: "Skip it", run: () => onSkip(nextStop) } };
  };

  const answer = async (words: string, asked: VoiceCard | null): Promise<VoiceCard | null> => {
    const request = rideRequest(words);
    const { secondary, guidance, guided } = now.current;
    switch (request.kind) {
      case "yes":
        if (asked?.yes === undefined) break;
        asked.yes.run();
        return null;
      case "no": return null;
      case "another": return asked?.another?.() ?? (asked === null ? { title: "Didn't catch that", text: TRY } : { title: "That was the last one" });
      case "find": return find(request.query, request.said, request.category);
      case "home": return home();
      case "skip": return skip();
      case "skip-it":
        // On a question it answers that question: "Skip Wawa?" is a yes, "Sunoco, 4 miles" is a no.
        if (asked?.yes === undefined) return skip();
        if (asked.skips === true) asked.yes.run();
        return null;
      case "mute": setVoiceMuted(true); return { title: "Voice off" };
      case "unmute": setVoiceMuted(false); return { title: "Voice on" };
      case "next-turn":
        return guidance?.kind === "maneuver" ? { title: guidance.maneuver.label } : { title: "No turn to give right now" };
      case "how-far": {
        if (!guided) return { title: "No route to measure", text: "You're on a Free Ride." };
        const left = [secondary?.distanceLeftText, secondary?.timeLeftText].filter((part) => part != null).join(" · ");
        if (left === "") return { title: "Can't measure it right now" };
        return { title: `${left} left`, ...(secondary?.arrivalText == null ? {} : { text: `There at ${secondary.arrivalText}` }) };
      }
      case "unknown": break;
    }
    // Said back, so a rider knows whether they were misheard or asked for something it cannot do.
    const heard = words.trim();
    return heard === "" ? { title: "Didn't hear anything", text: TRY } : { title: "Didn't catch that", text: `Heard “${heard.length > HEARD_MOST ? `${heard.slice(0, HEARD_MOST).trimEnd()}…` : heard}”. ${TRY}` };
  };

  /** One sentence in, one answer out; a question is listened to again by itself, once. */
  const converse = async (port: RideListenPort, asked: VoiceCard | null, mine: number, again: boolean): Promise<void> => {
    setListening(true);
    const heard = await port.listen(RIDE_PHRASES);
    if (turn.current !== mine) return;
    setListening(false);
    if (heard.status !== "heard") {
      setCard(heard.status === "denied"
        ? { title: "The microphone is off", text: "Allow Microphone and Speech Recognition for OpenGravel in iPhone Settings." }
        : { title: "Couldn't listen just now", text: "Everything is in the Menu too." });
      return;
    }
    // Silence after a question leaves it standing, with its button.
    if (heard.text.trim() === "" && again) return;
    const looks = rideRequest(heard.text).kind === "find";
    if (looks) setCard({ title: "Looking…" });
    const next = await answer(heard.text, asked);
    if (turn.current !== mine) return;
    setCard(next);
    if (next === null || isVoiceMuted()) return;
    await port.say(aloud([next.title, next.text, ...(next.yes === undefined || next.title.endsWith("?") ? [] : [`${next.yes.label}?`])].filter((part) => part !== undefined).join(". ")).replace(/\?\./g, "?"));
    if (turn.current !== mine || next.yes === undefined) return;
    await converse(port, next, mine, true);
  };

  return {
    ready: listen !== undefined && readyPort === listen,
    listening,
    card: card ?? (listening ? { title: "Listening…", text: TRY } : null),
    press: () => {
      if (listen === undefined) return;
      if (listening) { close(); return; }
      turn.current += 1;
      looking.current?.abort();
      void converse(listen, card, turn.current, false);
    },
    yes: () => {
      const run = card?.yes?.run;
      close();
      run?.();
    },
    close,
  };
}

export function RideVoiceButton({ voice }: { readonly voice: RideVoice }) {
  return (
    <button type="button" className="og-ride__rail-button" data-testid="ride-voice" aria-label="Ask out loud" aria-pressed={voice.listening} title="Ask for gas, the next turn, the way home" onClick={voice.press}>
      <svg viewBox="0 0 24 24" aria-hidden="true">
        <path d="M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3Z" />
        <path d="M6 11a6 6 0 0 0 12 0M12 17v4" />
      </svg>
    </button>
  );
}

export function RideVoiceCard({ voice }: { readonly voice: RideVoice }) {
  const { card, listening } = voice;
  if (card === null) return null;
  return (
    <section className="og-road-news" data-testid="ride-voice-card" data-listening={listening ? "true" : undefined} aria-label="Asked out loud" role="status">
      <p>
        <strong data-testid="ride-voice-title">{card.title}</strong>
        {card.text === undefined ? null : <span data-testid="ride-voice-text">{card.text}</span>}
        {listening && card.yes !== undefined ? <span data-testid="ride-voice-listening">Listening for yes, no{card.another === undefined ? "" : " or next one"}</span> : null}
      </p>
      <div>
        {card.yes === undefined ? null : <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-voice-yes" onClick={voice.yes}>{card.yes.label}</button>}
        <button type="button" className="og-ride__action" data-testid="ride-voice-close" onClick={voice.close}>{card.yes === undefined ? "Close" : "No"}</button>
      </div>
    </section>
  );
}
