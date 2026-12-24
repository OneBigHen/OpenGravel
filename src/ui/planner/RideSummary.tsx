"use client";

/**
 * The one ride summary (round 3, restructure call 3).
 *
 * Featured route: a loop, a destination, a curated "Ride this", a saved ride or
 * an imported track all read the same way, on the phone's Plan sheet and on the
 * desktop's chosen card: its name, the time and the miles, the three honest
 * lines, then Start, Save and Share. The name is the ride's own when it has one
 * (see `destination-line.ts`), so a curated loop is never titled "To <place>".
 *
 * Save is one tap (restructure call 4): the ride is kept under an automatic
 * name ("Rothrock loop, 53 mi"), the button turns into "Saved", and the name is
 * editable in place. There is no second save and no name box to fill first.
 *
 * Comparing swaps the summary for the options, one row each, named by what they
 * are — the most dirt, the twistiest, the fastest, else "Option 2" — with the
 * chosen route's colour, numbers and one-word character. A row is a real
 * `<button>` with `aria-pressed`, so picking one is a keyboard and screen-reader
 * action too, and the map highlights the line it names — never colour alone.
 *
 * The short ride style sits under the comparison on a phone, so the ride can be
 * reshaped without leaving the options.
 */

import { rideTradeoffFacts, visibleTimeReference } from "@/application/planner/ride-tradeoffs";
import { FullMapButton } from "./PhoneMapFocus";
import dynamic from "next/dynamic";
import { onDemand } from "@/ui/on-demand";
import { useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";

import type { RouteCardVm } from "@/application/planner/planner-view-model";
import { BASIC_ROUTING_BADGE } from "@/application/planner/planner-view-model";
import { rideTruth, type RideTruth } from "@/application/planner/ride-truth";
import { compareChoiceNames } from "@/application/planner/route-choice-words";
import { surfaceFacts } from "@/application/planner/surface-facts";
import { longestUnpaved, stretchExtent } from "@/application/planner/stretch-extent";
import type { MapExtent } from "@/application/map/build-map-scene";
import type { ElevationSource } from "@/application/elevation/profile";
import { waypointsFromIntent, type LibraryServicePort } from "@/application/library/library-service";
import { KeepForNoSignal } from "@/ui/offline/KeepForNoSignal";
import { useRidePacks } from "@/ui/offline/ride-packs-context";
import type { SelectedOfflineRoute } from "@/application/offline/selected-offline-route";
import type { ShareServicePort } from "@/application/sharing/share-commands";
import { shareSourceFromRide } from "@/domain/sharing/from-ride";
import type { RideId } from "@/domain/ride/ids";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import type { RouteCandidateId } from "@/domain/route/ids";
import type { RideStyleControlsModel } from "@/ui/planner/RideStyleControls";
import type { RouteExplanation } from "@/application/planner/route-explanation";
import { StartError, type RideActionsProps } from "./RideActions";
import { formatFeet } from "@/application/planner/measurements";
import { toStartLine } from "@/application/ride-session/approach-request";
import { arrivalClock, arrivalLabel, plannedArrivalClock } from "@/application/planner/arrival";
import { arrivalLeadSeconds, arrivalTargetOf, departureForArrival, lingerSeconds } from "@/application/planner/arrive-by";
import { RouteDecisionCard, RoutePlanNotices, WhyThisRide } from "./RouteDecisionCard";
import { PhoneQuickStyle } from "./PhoneQuickStyle";
import { RouteContext } from "./RouteContext";
import { RideTruthLines } from "./RideTruthLines";
import { useElevationProfile } from "./useElevationProfile";
import { SurpriseHighlights, type SurpriseResult } from "./SurpriseHighlights";
import { surpriseHero } from "@/application/planner/surprise";
import { useOneTapSave } from "./useOneTapSave";
import { RoadLooks } from "@/ui/planner/RoadLooks";
import { PassportRideLine } from "@/ui/passport/PassportRideLine";

const ShareSheet = dynamic(onDemand(() => import("@/ui/sharing/ShareSheet").then((mod) => mod.ShareSheet), "Sharing needs a signal."), { loading: () => <p className="og-composer__reason" role="status">Opening sharing…</p> });

const NO_LINE: readonly Coordinate[] = [];

/**
 * "Back 12:04 PM" for a loop, "Arrive 12:04 PM" for a destination (Google's
 * arrival line); "Leave 6:26 AM" for a ride that must arrive by a time (a
 * sunrise's first sun), when that departure is still ahead.
 */
function arrivalLine(rideSeconds: number | undefined, loop: boolean, plannedAt: string | undefined, intent: RideDocument["intent"], line: readonly Coordinate[]): string | null {
  if (rideSeconds === undefined || !Number.isFinite(rideSeconds)) return null;
  const target = loop ? null : arrivalTargetOf(intent.time);
  const lead = target === null ? null : arrivalLeadSeconds(intent, line, rideSeconds);
  const derived = target === null || lead === null ? null : departureForArrival(target, lead);
  const leaveAt = derived?.kind === "future" ? Date.parse(derived.at) : Number.NaN;
  if (Number.isFinite(leaveAt) && leaveAt > Date.now()) return `Leave ${arrivalClock(leaveAt)}`;
  // The stays at the stops (a sunset's half hour) are part of the ride's clock.
  const seconds = rideSeconds + lingerSeconds(intent.stops);
  const departure = intent.departure;
  // A ride set to leave later (the best time to ride, a sunset's "leave by") arrives after that, not after now.
  // Once that time has passed, the ride leaves when the rider does.
  const leaves = departure.kind === "future" ? Date.parse(departure.at) : Number.NaN;
  if (Number.isFinite(leaves) && leaves > Date.now()) return arrivalLabel(arrivalClock(leaves + seconds * 1000), loop);
  // The answer's own instant when there is one: the same plan reads the same
  // arrival on every refresh. Only an injected card with no plan falls back to
  // the clock.
  const clock = plannedArrivalClock(plannedAt, seconds, Date.now()) ?? arrivalClock(Date.now() + seconds * 1000);
  return arrivalLabel(clock, loop);
}

/**
 * An evening's plan in one line: "At Top of York 4:22 PM, 25 min there, then
 * Victor's about 5:20 PM". Only for an arrival at a stop the route measures:
 * the time there is the one the rider set (or later, if they leave late), and
 * the finish adds the stay and the rest of the ride.
 */
function eveningLine(rideSeconds: number | undefined, intent: RideDocument["intent"], line: readonly Coordinate[]): string | null {
  const time = intent.time;
  if (rideSeconds === undefined || time.kind !== "arriveBy" || time.atStopId === undefined) return null;
  const stop = intent.stops.find((entry) => entry.id === time.atStopId);
  const target = arrivalTargetOf(time);
  const lead = arrivalLeadSeconds(intent, line, rideSeconds);
  const derived = target === null || lead === null ? null : departureForArrival(target, lead);
  if (stop === undefined || lead === null || derived?.kind !== "future") return null;
  const leaves = Math.max(Date.parse(derived.at), Date.now());
  if (!Number.isFinite(leaves)) return null;
  const there = leaves + lead * 1000;
  const done = leaves + (rideSeconds + lingerSeconds(intent.stops)) * 1000;
  const stay = stop.lingerMinutes ? `, ${stop.lingerMinutes} min there` : "";
  // The place's own name, not its whole address ("Olive Branch Family Diner", not "…, Brecknock, PA").
  const finish = intent.finish?.label?.split(",")[0]?.trim();
  const next = finish ? `then ${finish} about ${arrivalClock(done)}` : `arrive about ${arrivalClock(done)}`;
  return `At ${stop.label ?? "your stop"} ${arrivalClock(there)}${stay}, ${next}`;
}

/**
 * The three lines, always. A card from the view model carries them; an injected
 * one may not, so the surface line is rebuilt from the strip it does carry and
 * the rest say plainly that they were not checked. Unknown is never silent.
 */
function truthOf(card: RouteCardVm): RideTruth {
  if (card.truth !== undefined) return card.truth;
  const base = rideTruth({ distanceMeters: card.distanceMeters });
  if (card.surfaceStrip === undefined) return base;
  const facts = surfaceFacts(card.surfaceStrip, card.distanceMeters);
  if (facts.line === "surface unknown") return base;
  return [{ tone: card.surfaceStrip.unknown > 0 ? "warn" : "good", text: facts.line }, base[1], base[2]];
}

/** The quick actions around the ride; each is absent when the page cannot offer it. */
export interface RideSummaryQuickActions {
  readonly onStyle?: (() => void) | undefined;
  /** Opens the sheet at the stop choices and focuses the first one. */
  readonly onStops?: (() => void) | undefined;
  /** Flies the map to a stretch of the ride; absent where there is no map to move. */
  readonly onShowExtent?: ((extent: MapExtent) => void) | undefined;
}

const Glyph = ({ d }: { readonly d: string }) => <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={d}/></svg>;
const SLIDERS = "M4 6h9M17 6h3M4 12h3M11 12h9M4 18h11M19 18h1M15 4v4M9 10v4M17 16v4";
const SHARE = "M12 3v12M7 8l5-5 5 5M5 13v6a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-6";
const NAV = "M12 3 5 20l7-3.5 7 3.5z";
const BOOKMARK = "M7 3h10v18l-5-3.5L7 21z";
const SAVED = "M4.5 10.5 8 14l7.5-8";

export interface RideSummaryProps {
  readonly surprise?: SurpriseResult | undefined;
  readonly card: RouteCardVm;
  /**
   * A new answer is on its way and `card` is the previous one (OG-05): every
   * number is a skeleton until it lands, so "Finding roads…" never sits beside
   * a full set of stats that are about to change.
   */
  readonly computing?: boolean;
  readonly cards: readonly RouteCardVm[];
  readonly start: RideActionsProps["start"];
  /** The ride's name, already resolved by `destinationLineFor`. */
  readonly title: string;
  /** The name one Save tap writes, from `automaticRideName`. */
  readonly automaticName: string;
  readonly document: RideDocument;
  readonly libraryService: LibraryServicePort | undefined;
  readonly shareService: ShareServicePort | undefined;
  /** Set while the line on screen is a ride opened from My rides, unchanged. */
  readonly savedFrom?: RideId | null;
  /** The chosen line, saved with the ride so it reopens exactly (R3-1). */
  readonly route: SelectedOfflineRoute | null;
  readonly routeLine: { readonly routeId: string; readonly geometry: readonly Coordinate[]; readonly instructions?: readonly { readonly geometryIndex?: number }[] | undefined } | null;
  readonly elevationSource: ElevationSource | undefined;
  readonly comparing: boolean;
  readonly onCompare: () => void;
  readonly onSelect: (id: RouteCandidateId) => void;
  /** The composer's ride style, so reshaping here is the same state as there. */
  readonly rideStyle?: RideStyleControlsModel;
  readonly conditions?: ReactNode;
  readonly onOpenDetails?: (() => void) | undefined;
  readonly stopTabs?: ReactNode;
  /** "Lunch halfway", under the conditions. */
  readonly halfway?: ReactNode;
  readonly weatherLine: string | null;
  readonly quick?: RideSummaryQuickActions;
  /** False on a wide screen, where the ride style lives in the rail's own rows. */
  readonly showQuickStyle?: boolean;
  /** The chosen ride's deterministic explanation, offered as "Why this ride?". */
  readonly explanation?: RouteExplanation | null;
  /**
   * The plan's own sentences about the ride (a basic route). The choices list
   * states them under the list; a phone's directions view has no list, so it
   * asks the summary to say them, above Start.
   */
  readonly showPlanNotices?: boolean;
}

export function RideSummary({
  surprise,
  card,
  computing = false,
  cards,
  start,
  title,
  automaticName,
  document,
  libraryService,
  shareService,
  savedFrom = null,
  route,
  routeLine,
  elevationSource,
  comparing,
  onCompare,
  onSelect,
  rideStyle,
  conditions,
  onOpenDetails,
  stopTabs,
  halfway,
  weatherLine,
  quick = {},
  showQuickStyle = true,
  explanation = null,
  showPlanNotices = false,
}: RideSummaryProps) {
  const geometry = routeLine?.geometry ?? NO_LINE;
  const elevation = useElevationProfile(elevationSource, routeLine?.routeId ?? null, geometry);
  const names = useMemo(() => compareChoiceNames(cards), [cards]);
  const timeReference = comparing ? visibleTimeReference(cards) : null;
  const strip = card.surfaceStrip;
  // The routing badge leads: it says how the line was made, which the road
  // character beside it cannot.
  const meta = [
    ...(card.badges.includes(BASIC_ROUTING_BADGE) ? [BASIC_ROUTING_BADGE] : []),
    card.badges.find((badge) => /curv|twist/i.test(badge)) ?? card.curviness?.label,
  ];
  // Non-breaking spaces: "Climb" and its number never split across lines (live QA).
  if (elevation?.status === "ready") meta.push(`Climb\u00a0${formatFeet(elevation.profile.climbMeters).replace(" ", "\u00a0")}`);
  const showStretch = quick.onShowExtent === undefined ? undefined : (stretch: { readonly fromMeters: number; readonly toMeters: number }) => {
    const extent = stretchExtent(geometry, stretch.fromMeters, stretch.toMeters, card.distanceMeters);
    if (extent !== null) quick.onShowExtent?.(extent);
  };
  const unpavedStretch = longestUnpaved(card.surfaceRuns, card.distanceMeters);
  const stripLabel = strip === undefined ? "" : `Surface: ${(["paved", "gravel", "dirt", "unknown"] as const).map((kind) => `${Math.round(strip[kind] * 100)}% ${kind}`).join(", ")}`;
  const stripKinds = strip === undefined ? null : (["paved", "gravel", "dirt", "unknown"] as const).map((kind) => strip[kind] <= 0 ? null : <span key={kind} data-surface={kind} style={{ flexGrow: strip[kind] }} />);
  const bar = strip === undefined ? null : showStretch !== undefined && unpavedStretch !== null
    ? <button type="button" className="og-route-card__strip og-phone-summary__strip" data-testid="phone-surface-strip"
        aria-label={`${stripLabel}. Show the longest unpaved stretch on the map`} onClick={() => showStretch(unpavedStretch)}>{stripKinds}</button>
    : <span className="og-route-card__strip og-phone-summary__strip" data-testid="phone-surface-strip" role="img" aria-label={stripLabel}>{stripKinds}</span>;
  const SURFACE_WORDS = { paved: "Paved", gravel: "Gravel", dirt: "Dirt", unknown: "Unknown" } as const;
  // The bar is colour only; this says what each colour is, for the kinds present.
  const surfaceLegend = strip === undefined ? null : (
    <p className="og-elevation__legend og-phone-summary__legend" data-testid="phone-surface-legend" aria-hidden="true">
      {(["paved", "gravel", "dirt", "unknown"] as const).filter((kind) => strip[kind] > 0).map((kind) => <span key={kind} data-surface={kind}>{SURFACE_WORDS[kind]}</span>)}
    </p>
  );
  // Leaving now means leaving for the start: no time back, and no dark or light, is known yet.
  const toStart = document.intent.departure.kind === "now" ? toStartLine(String(document.rideId)) : null;
  const arrival = toStart ?? arrivalLine(card.durationSeconds, rideStyle?.view.shape === "loop", card.plannedAt, document.intent, geometry);
  const evening = eveningLine(card.durationSeconds, document.intent, geometry);
  // Three lines, always: a card that carries none (an injected view model) gets
  // the neutral answer to the same questions rather than no lines at all.
  const truth = truthOf(card);

  const plan = surprise?.plan;
  const roads = route?.evidence?.["namedRoads"]?.value;
  const hero = useMemo(() => plan && card.durationSeconds !== undefined && !computing
    ? surpriseHero(plan, card.durationSeconds, roads, geometry)
    : null, [card.durationSeconds, computing, geometry, roads, plan]);
  const ridePacks = useRidePacks();
  const saving = useOneTapSave({ document, libraryService, route, automaticName: hero?.title ?? automaticName, savedFrom });
  const saveState = saving.state;
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [shareOpen, setShareOpen] = useState(false);

  const shareSource = useMemo(
    () =>
      route === null
        ? null
        : shareSourceFromRide(document, { segments: [route.geometry] }, route.summary, null),
    [document, route],
  );

  const shownTitle = saving.savedTitle ?? hero?.title ?? title;
  // Shared without a name, a ride is titled like a saved one (its automatic name),
  // never by its compare role ("Option 2", "Fastest").
  const shareTitle = saving.savedTitle ?? hero?.title ?? automaticName;
  // Saving or sharing a first look is choosing it: the full search still adds its
  // rides to Compare, but never swaps the one the rider just kept for another.
  const holdRide = (): void => { if (card.provisional === true) onSelect(card.routeId); };
  const save = async (): Promise<void> => { holdRide(); await saving.save(); };

  const commitTitle = async (next: string): Promise<void> => {
    // Enter submits and the field's blur follows it: the name is kept once.
    if (!editingRef.current) return;
    editingRef.current = false;
    setEditing(false);
    await saving.rename(next);
  };

  const onRenameSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    void commitTitle(draftTitle);
  };

  return <section className="og-phone-summary" tabIndex={-1} data-testid="route-summary" data-comparing={comparing ? "true" : "false"} aria-label="Your ride">
    {/* The way back leads the comparison, so the sticky ride style under the
        list can never cover it (the old link sat under it and was clipped). */}
    {comparing ? <div className="og-compare-heading">
      <div className="og-phone-summary__head">
        <button type="button" className="og-phone-summary__compare" data-testid="compare-rides" aria-expanded={true} onClick={onCompare}>
          <span><span aria-hidden="true">‹ </span>Back to ride</span><span aria-hidden="true" className="og-compare-count">{cards.length} routes</span>
        </button>
        <FullMapButton />
      </div>
      {/* The tick and the "Time baseline" row show this on screen; the sentence
          stays for screen readers, so the rows get the room (owner 2026-12-14). */}
      <p className="og-visually-hidden">
        <strong role="status" data-testid="ride-comparison-selected">
          Selected: {names[card.routeId] ?? card.roleLabel} · {card.durationLabel}
        </strong>
        {timeReference === null ? null : <span data-testid="ride-comparison-reference"> · Compared with Fastest</span>}
      </p>
    </div> : null}
    {comparing ? <ul className="og-phone-alternatives" data-testid="phone-alternatives" aria-label="Compare rides">
      {cards.map((choice) => <RouteDecisionCard compact key={choice.routeId} card={choice} onSelect={onSelect}
        compactLabel={names[choice.routeId] ?? choice.roleLabel} tradeoffFacts={rideTradeoffFacts(choice, timeReference)}/>) }
    </ul> : <div className="og-phone-summary__ride">
      <div className="og-phone-summary__head">
        {editing ? <form className="og-phone-summary__rename" onSubmit={onRenameSubmit}>
          <label className="og-visually-hidden" htmlFor="ride-summary-title-input">Ride name</label>
          <input
            id="ride-summary-title-input"
            data-testid="ride-title-input"
            type="text"
            value={draftTitle}
            autoFocus
            onChange={(event) => setDraftTitle(event.target.value)}
            onBlur={() => void commitTitle(draftTitle)}
          />
          <button type="submit" className="og-phone-summary__icon" data-testid="ride-title-done" aria-label="Keep this name" title="Keep this name"><Glyph d={SAVED}/></button>
        </form> : <><p className="og-phone-summary__where" data-testid="phone-destination">{shownTitle}</p>
          {saveState === "saved" ? <button type="button" className="og-phone-summary__rename-open" data-testid="ride-title-edit" aria-label="Rename this ride" title="Rename this ride" onClick={() => { setDraftTitle(shownTitle); editingRef.current = true; setEditing(true); }}>
            <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>
          </button> : null}</>}
        <FullMapButton />
        {quick.onStyle === undefined ? null : <button type="button" className="og-phone-summary__icon" data-testid="summary-style" aria-label="Ride options" title="Ride options" onClick={quick.onStyle}><Glyph d={SLIDERS}/></button>}
      </div>
      {computing ? <div className="og-phone-summary__eta" data-testid="summary-computing" aria-busy="true">
        <span className="og-visually-hidden" role="status">Finding your ride…</span>
        <span className="og-phone-summary__skeleton og-phone-summary__skeleton--time" aria-hidden="true" />
        <div className="og-phone-summary__facts" aria-hidden="true">
          <span className="og-phone-summary__skeleton" />
          <span className="og-phone-summary__skeleton og-phone-summary__skeleton--short" />
        </div>
      </div> : <div className="og-phone-summary__eta">
        <h2 className="og-phone-summary__time">{card.durationLabel}</h2>
        <div className="og-phone-summary__facts">
          <p className="og-phone-summary__arrive"><strong>{card.distanceLabel}</strong>{!hero && arrival !== null && <> <span>{arrival}</span></>}</p>
          {evening === null ? null : <p className="og-phone-summary__meta" data-testid="evening-line">{evening}</p>}
          <p className="og-phone-summary__meta"><span className="og-phone-summary__meta-text">{meta.filter(Boolean).flatMap((fact, index, all) => [index > 0 ? " " : null, <span key={index} className="og-phone-summary__fact">{fact}{index < all.length - 1 ? "\u00a0·" : ""}</span>])}</span>{geometry.length > 1 && card.durationSeconds !== undefined && toStart === null ? <> <RouteContext route={{ geometry, durationSeconds: card.durationSeconds }} intent={document.intent} /></> : null}</p>
          {/* The peek's one line (PF-2): miles and the surface, in the surface line's own words. */}
          <p className="og-phone-summary__peek" data-testid="peek-facts">{`${card.distanceLabel} · ${surfaceFacts(strip, card.distanceMeters).line}`}</p>
        </div>
      </div>}
      {hero && surprise && <SurpriseHighlights hero={hero} geometry={geometry} source={surprise.source} />}
      {/* The three honest lines (N3): surface with its bar, bike, checked. */}
      {computing ? null : <RideTruthLines truth={truth} surfaceBar={bar === null ? null : <>{bar}{surfaceLegend}</>} {...(showStretch === undefined ? {} : { onShowStretch: showStretch })} />}
      {/* This view is the summary alone, so a basic route says so here. */}
      {showPlanNotices ? <RoutePlanNotices card={card} /> : null}
      {explanation === null ? null : <WhyThisRide explanation={explanation} whyKey={card.whyKey} />}
    </div>}
    {/* Start, Save, Share: the whole answer to the ride, in one row. */}
    <div className="og-phone-summary__actions">
      {start === null ? null : <button className="og-primary" type="button" data-testid="start-ride" aria-label={start.starting ? undefined : start.resuming === true ? "Resume your ride" : "Start ride"} disabled={start.starting || start.refusal !== null} onClick={start.onStart}><Glyph d={NAV}/>{start.starting ? "Starting…" : start.resuming === true ? "Resume" : "Start"}</button>}
      {hero && surprise && !comparing && <button type="button" className="og-phone-summary__pill" data-testid="surprise-another" disabled={surprise.locating} onClick={surprise.roll}>
        <Glyph d="M3 6h3c5 0 7 12 12 12h3m-3-3 3 3-3 3M3 18h3c1 0 2-1 3-2m6-8c1-1 2-2 3-2h3m-3-3 3 3-3 3"/>{surprise.locating ? "Locating…" : "Another"}
      </button>}
      <button type="button" className="og-phone-summary__pill" data-testid="summary-save" data-state={saveState} disabled={!saving.canSave} onClick={() => void save()}>
        <Glyph d={BOOKMARK}/><span className="og-phone-summary__pill-label">{saveState === "saving" ? "Saving…" : saveState === "saved" ? "Saved" : "Save"}</span>
      </button>
      {shareService === undefined || shareSource === null ? null : <button type="button" className="og-phone-summary__pill" data-testid="open-share" onClick={() => { holdRide(); setShareOpen(true); }}><Glyph d={SHARE}/><span className="og-phone-summary__pill-label">Share</span></button>}
    </div>
    {surprise?.locationError && <p className="og-planner__error" role="alert">{surprise.locationError}</p>}
    {start === null || start.refusal === null ? null : <p className="og-composer__reason" data-testid="start-ride-reason">{start.refusal}</p>}
    <StartError start={start} />
    {saving.error === null ? null : <p className="og-planner__error" role="alert" data-testid="ride-save-error">{saving.error}</p>}
    {/* Saved is the moment to keep the map too: out here the signal goes first. */}
    {comparing || ridePacks === undefined || saving.savedRideId === null || (route === null && savedFrom === null) ? null : <div className="og-ride-keep"><KeepForNoSignal rideId={saving.savedRideId} service={ridePacks} /></div>}
    {/* The comparison switch only appears when there is a second choice. */}
    {!comparing && (cards.length > 1 || (stopTabs && onOpenDetails)) ? <div className="og-ride-links">
      {cards.length > 1 && <button type="button" className="og-phone-summary__compare" data-testid="compare-rides" aria-expanded={false} onClick={onCompare}>{`Compare rides (${cards.length})`}</button>}
      {stopTabs && onOpenDetails && <button type="button" className="og-phone-summary__compare" data-testid="show-stop-tabs" onClick={quick?.onStops ?? onOpenDetails}>Stops</button>}
    </div> : null}
    {!comparing && !computing ? <>{conditions}{halfway}{onOpenDetails ? null : stopTabs}</> : null}
    {comparing || computing ? null : <PassportRideLine line={geometry} libraryService={libraryService} />}
    {comparing || computing ? null : <RoadLooks routeId={routeLine?.routeId ?? null} line={geometry} surfaceRuns={card.surfaceRuns} distanceMeters={card.distanceMeters} turnIndexes={routeLine?.instructions?.flatMap((turn) => turn.geometryIndex === undefined ? [] : [turn.geometryIndex])} />}
    {showQuickStyle && rideStyle !== undefined ? <PhoneQuickStyle model={rideStyle} /> : null}
    {/* The route weather row above already says the weather at the start;
        a second, rounded-differently line under it read as a stutter
        ("Rain possible 38%" then "Rain possible · 37%", QA 2026-12-15). */}
    {weatherLine === null || (conditions != null && !comparing && !computing) ? null : <p className="og-phone-summary__weather" data-testid="phone-weather">{weatherLine}</p>}
    {shareOpen && shareSource !== null && shareService !== undefined ? <ShareSheet
      service={shareService}
      source={shareSource.title.trim() === "" ? { ...shareSource, title: shareTitle } : shareSource}
      waypoints={waypointsFromIntent(document.intent)}
      onClose={() => setShareOpen(false)}
    /> : null}
  </section>;
}
