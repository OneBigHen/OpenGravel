"use client";

import { darkOutlookPick, darkSkyLeadLine, rankDarkSky } from "@/application/places/dark-sky-run";
import { afterSunrise, afterSunset, foodRunKind, rankFoodRun, sunOutlookPick, sunriseLeadLine, sunsetSkyLine, type FoodRunAnswer, type FoodRunId, type FoodRunPlace } from "@/application/places/food-runs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { searchPinGlyph } from "@/application/geocoding/place-glyph";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { formatDuration } from "@/application/planner/measurements";
import { isSaved } from "@/application/geocoding/place-memory";
import type { LocateOutcome } from "@/application/geocoding/locate-once";
import { DEFAULT_MAP_EXTENT, type MapExtent } from "@/application/map/build-map-scene";
import type { MapIntent, MapPointAction } from "@/application/map/types";
import type { MapLayersSource } from "@/application/map-layers";
import { asPlaceId, type NearbyPlace } from "@/application/places";
import type { Coordinate, RideDocument } from "@/domain/ride/types";
import { arriveByCommand, directionsCommand, eveningCommand, searchedEndpointCommand, insertStopCommand, placeStartCommand, type RideDocumentStore } from "@/ui/stores/ride-document-store";
import { arrivalTargetAt, type ArrivalTarget } from "@/application/planner/arrive-by";
import type { PlannerUiStore, SheetDetent } from "@/ui/stores/planner-ui-store";
import type { ComposerPlaceSearch, PlannerPlaceServices } from "@/ui/planner/usePlannerPlaces";
import { useMapLayers } from "@/ui/layers/useMapLayers";
import { haversine } from "@/domain/geometry/analysis";
import { PlaceSheet } from "./PlaceSheet";
import { RiderToast, type ToastNotice } from "./RiderToast";
import { CHIP_ICON, StopTabs, TopSearch, type LayerChip, type SearchChip } from "./TopSearch";
import type { PlannerActiveRoute } from "@/ui/planner/hooks/usePlannerActiveRoute";
import { plannerDepartureOf, useMinuteClock } from "@/ui/planner/hooks/usePlannerDaylight";
import { useActivityMode } from "@/ui/stores/activity-mode";
import { HalfwayStopLine, halfwayReading, useHalfwayStops } from "./HalfwayStop";
import { sunsetOnDepartureDay } from "@/application/long-trip/daylight";
import { usableRangeMiles } from "@/application/ride-session/fuel-ahead";
import { routeOrderInsertionBeforeId } from "@/application/planner/stop-insertion";
import { lineLengthMeters } from "@/application/map-layers";
import { rankAlong, rankNearby, type StopRow } from "./stop-ranking";
import { PlaceOpen } from "@/ui/place/PlaceOpen";
import { StopResults } from "./StopResults";

type ResultReturn = { readonly extent: MapExtent; readonly detent: SheetDetent };
type Selection = {
  readonly place: PlaceMatch;
  readonly dropped: boolean;
  readonly slot: "start" | "finish";
  readonly routeId?: string | undefined;
  readonly resultReturn?: ResultReturn | undefined;
  readonly searchReturn?: (ResultReturn & { readonly text: string }) | undefined;
};
/** A category chip, or the rider's own words run as a results list. */
type SearchQuery = { readonly id: string; readonly label: string; readonly query: string; readonly empty: string };
type Results = {
  readonly chip: SearchQuery;
  readonly rows?: readonly StopRow[];
  readonly routeId?: string;
  readonly places: readonly PlaceMatch[];
  readonly status: "searching" | "ready" | "unavailable";
  readonly message: string | null;
  /** A line above a ready list (the sky at sunset for a sunset run). */
  readonly lead?: string | null;
  /** A sun run under a grey sky: a clearer day this week to plan for instead. */
  readonly leadAction?: { readonly label: string; readonly kind: FoodRunId; readonly nth: number } | null;
};

/** A sun run's one-tap plan: the overlook, the show, then the place after. */
const EVENING_LABEL = { evening: "Make an evening of it", morning: "Make a morning of it" } as const;

/**
 * "0.5 mi · 412 South York Road": the rider's distance (or the one the
 * search already gave) and the street, each once.
 */
function resultMeta(context: string, miles: number | null): string {
  const parts = context.split(" · ").map((part) => part.trim()).filter(Boolean);
  const given = parts.find((part) => /^\d+(\.\d+)? mi$/.test(part)) ?? null;
  const street = parts.find((part) => part !== given)?.split(",")[0]?.trim() ?? null;
  const distance = miles === null ? given : `${miles < 10 ? miles.toFixed(1) : Math.round(miles)} mi`;
  return [distance, street].filter(Boolean).join(" · ");
}

function pinAt(coordinate: Coordinate): PlaceMatch {
  return { id: `dropped:${coordinate.lat}:${coordinate.lon}`, provider: "map", name: "Dropped pin", label: "Dropped pin", context: "", coordinate };
}

export function usePlaceFlow({ services, search, rider, locateStart, rideStore, uiStore, hasRoute, route, mapLayers, rideOptionsRef, onMapPointAction, onDirectionsReady }: {
  readonly rideOptionsRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly onDirectionsReady: (document: RideDocument) => void;
  readonly services: PlannerPlaceServices | undefined;
  readonly search: ComposerPlaceSearch | undefined;
  readonly rider: Coordinate | null;
  readonly locateStart: () => Promise<LocateOutcome>;
  readonly rideStore: RideDocumentStore;
  readonly uiStore: PlannerUiStore;
  readonly hasRoute: boolean;
  /** The open route, whose fuel gaps can earn the chip after Gas. */
  readonly route?: Pick<PlannerActiveRoute, "geometry" | "durationSeconds"> & { readonly routeId: string } | null;
  /** The map-layer provider that answers the along-route fuel search. */
  readonly mapLayers?: MapLayersSource | undefined;
  readonly onMapPointAction: (action: MapPointAction, coordinate: Coordinate) => void;
}) {
  const [restoreSearch, setRestoreSearch] = useState<{ readonly text: string }>();
  const [storedSelection, setSelection] = useState<Selection | null>(null);
  const [storedResults, setResults] = useState<Results | null>(null);
  const routeId = route?.routeId;
  const staleSelection = storedSelection?.routeId !== undefined && storedSelection.routeId !== routeId;
  const staleResults = storedResults?.routeId !== undefined && storedResults.routeId !== routeId;
  const selection = staleSelection ? null : storedSelection;
  const results = staleResults ? null : storedResults;
  const [extent, setExtent] = useState<MapExtent>(DEFAULT_MAP_EXTENT);
  const [busy, setBusy] = useState(false);
  const [travel, setTravel] = useState<{ readonly key: string; readonly seconds: number | null } | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [storedNotice, setNotice] = useState<(ToastNotice & { undoDocument: RideDocument | null }) | null>(null);
  const undoDocument = storedNotice?.undoDocument;
  const noticeCurrent = useStore(rideStore, state => undoDocument == null || state.document === undoDocument);
  const notice = noticeCurrent ? storedNotice : null;
  const layers = useMapLayers(undefined);
  const request = useRef<AbortController | null>(null);
  const operation = useRef(0);
  const listRef = useRef<HTMLElement>(null);
  const restoreResult = useRef<string | null>(null);
  const bias = useMemo(() => rider ?? { lat: (extent.minLat + extent.maxLat) / 2, lon: (extent.minLon + extent.maxLon) / 2 }, [rider, extent]);
  const dismissToast = useCallback(() => setNotice(null), []);
  const toast = useCallback((message: string, undo = false) => {
    const undoDocument = undo ? rideStore.getState().document : null;
    setNotice((current) => ({
      id: (current?.id ?? 0) + 1, message, undoDocument,
      ...(undoDocument === null ? {} : { undo: () => {
        const state = rideStore.getState();
        if (state.document !== undoDocument) return;
        state.undo();
        setOptionsOpen(false);
        uiStore.getState().setSheetDetent("peek");
      } }),
    }));
  }, [rideStore, uiStore]);
  const close = useCallback(() => {
    operation.current++;
    request.current?.abort();
    restoreResult.current = null;
    setRestoreSearch(undefined);
    setSelection(null); setResults(null); setBusy(false);
    uiStore.getState().setSheetDetent(hasRoute ? "ride" : "peek");
  }, [uiStore, hasRoute]);
  useEffect(() => () => { operation.current++; request.current?.abort(); }, []);

  // A different selected route makes the open results belong to the old one:
  // drop them while rendering (React's adjust-on-change pattern), then stop the
  // old request and settle the sheet outside render.
  const [seenRoute, setSeenRoute] = useState(routeId);
  const routeChanged = seenRoute !== routeId;
  if (routeChanged) {
    setSeenRoute(routeId);
    if (staleResults) setResults(null);
    if (staleSelection) { setSelection(null); setBusy(false); }
  }
  const lastRoute = useRef(routeId);
  const routeBound = useRef(false);
  useEffect(() => {
    if (lastRoute.current === routeId) return;
    lastRoute.current = routeId;
    if (!routeBound.current) return;
    operation.current++;
    request.current?.abort();
    uiStore.getState().setSheetDetent(hasRoute ? "ride" : "peek");
  }, [routeId, uiStore, hasRoute]);
  // After the check above, so it reads what the previous route had open.
  useEffect(() => { routeBound.current = storedResults?.routeId !== undefined || storedSelection?.routeId !== undefined; });

  const open = useCallback((place: PlaceMatch, slot: "start" | "finish" = "finish", dropped = false, fromRoute?: string, resultReturn?: ResultReturn, searchReturn?: Selection["searchReturn"]) => {
    operation.current++;
    setBusy(false); setSelection({ place, dropped, slot, routeId: fromRoute, resultReturn, searchReturn }); setOptionsOpen(false);
    services?.memory?.record(place);
    uiStore.getState().cancelPlacement();
    uiStore.getState().setSheetDetent("half");
    uiStore.getState().requestFit({ minLat: place.coordinate.lat - .018, maxLat: place.coordinate.lat + .018, minLon: place.coordinate.lon - .018, maxLon: place.coordinate.lon + .018 });
  }, [services, uiStore]);

  const openResult = useCallback((place: PlaceMatch) => {
    // Hopping from one result to another keeps the first return: the extent is
    // already zoomed around the previous place, which is not the results view.
    open(place, "finish", false, results?.routeId, selection?.resultReturn ?? { extent, detent: uiStore.getState().sheetDetent });
  }, [open, results?.routeId, extent, uiStore, selection?.resultReturn]);

  const backToResults = useCallback(() => {
    if (selection?.resultReturn === undefined || results === null) return;
    operation.current++;
    restoreResult.current = selection.place.id;
    setBusy(false);
    setSelection(null);
    uiStore.getState().setSheetDetent(selection.resultReturn.detent);
    uiStore.getState().requestFit(selection.resultReturn.extent);
  }, [selection, results, uiStore]);

  const pickFromSearch = useCallback((place: PlaceMatch, text: string) => {
    open(place, "finish", false, undefined, undefined, { text, extent, detent: uiStore.getState().sheetDetent });
  }, [extent, open, uiStore]);

  const backToSearch = useCallback(() => {
    const previous = selection?.searchReturn;
    if (previous === undefined) return;
    close();
    uiStore.getState().setSheetDetent(previous.detent);
    uiStore.getState().requestFit(previous.extent);
    setRestoreSearch({ text: previous.text });
  }, [selection, close, uiStore]);

  useEffect(() => {
    if (selection !== null || results === null || restoreResult.current === null || listRef.current === null) return;
    const list = listRef.current;
    const match = Array.from(list.querySelectorAll<HTMLButtonElement>("[data-place-result]"))
      .find((button) => button.dataset.placeResult === restoreResult.current);
    restoreResult.current = null;
    (match ?? list.querySelector("h2"))?.focus();
  }, [results, selection]);

  // A held pin remains a pin; reverse naming changes only the displayed card.
  useEffect(() => {
    if (!selection?.dropped || selection.place.provider !== "map" || services === undefined) return;
    const controller = new AbortController();
    const id = selection.place.id;
    void services.search.reverse(selection.place.coordinate, { signal: controller.signal }).then((place) => {
      if (controller.signal.aborted || place === null) return;
      setSelection((current) => current?.place.id === id ? { ...current, place: { ...place, id, coordinate: current.place.coordinate } } : current);
    }).catch(() => undefined);
    return () => controller.abort();
  }, [selection?.dropped, selection?.place.id, selection?.place.provider, selection?.place.coordinate, services]);

  /** The arrival a sun row set ("2026-12-16T07:01"), so the next Directions elsewhere hands the ride back to a plain departure. */
  const sunArrival = useRef<string | null>(null);
  /**
   * Directions to a place; `arriveBy` also sets when the ride must be there (a sunset or sunrise run's settle time).
   * With `visit`, the ride goes by way of an overlook first and the arrival is for it ("Make an evening of it").
   */
  const directions = useCallback(async (place: PlaceMatch, arriveBy?: ArrivalTarget, visit?: { readonly overlook: PlaceMatch; readonly lingerMinutes: number; readonly kind: "evening" | "morning" }) => {
    const ticket = ++operation.current;
    const revision = rideStore.getState().document.revision;
    setBusy(true);
    const outcome = await locateStart();
    if (ticket !== operation.current || rideStore.getState().document.revision !== revision) { setBusy(false); return; }
    const document = rideStore.getState().document;
    const fix = outcome.status === "located" ? outcome : null;
    const result = rideStore.getState().dispatch(visit === undefined ? directionsCommand(document, { ...place, placeId: place.id }, fix)
      : eveningCommand(document, { ...place, placeId: place.id }, fix,
        { place: { ...visit.overlook, placeId: visit.overlook.id }, arriveBy, lingerMinutes: visit.lingerMinutes }, EVENING_LABEL[visit.kind]));
    setBusy(false);
    if (result.outcome !== "applied") return;
    // A ride to an overlook arrives before the sun: the real route's time sets when it leaves, and its
    // weather, low sun and daylight read for that hour. Directions anywhere else afterwards drops
    // that arrival: it belonged to the overlook.
    const time = result.document.intent.time;
    const set = time.kind === "arriveBy" ? `${time.date}T${time.localTime}` : null;
    const command = visit !== undefined ? null : arriveBy !== undefined ? arriveByCommand(result.document, arriveBy)
      : set !== null && set === sunArrival.current ? arriveByCommand(result.document, null) : null;
    const timed = command === null ? result : rideStore.getState().dispatch(command);
    sunArrival.current = arriveBy === undefined || visit !== undefined ? null : `${arriveBy.date}T${arriveBy.localTime}`;
    const planned = timed.outcome === "applied" ? timed.document : result.document;
    setSelection(null); setResults(null); setOptionsOpen(outcome.status === "located");
    uiStore.getState().cancelPlacement();
    uiStore.getState().setSheetDetent("half");
    // The search box that found the place keeps focus (and its recent-places
    // list) otherwise, covering the route on a short landscape phone.
    // The place sheet hands focus back to the box on its way out, so let go once more after that.
    const letGo = () => { const focused = window.document.activeElement; if (focused instanceof HTMLInputElement && focused.dataset.testid !== "start-search") focused.blur(); };
    letGo();
    requestAnimationFrame(() => requestAnimationFrame(letGo));
    toast(visit === undefined ? "Directions set" : visit.kind === "morning" ? "Morning planned" : "Evening planned", true);
    if (outcome.status === "located") {
      uiStore.getState().setCameraUserOwned(false);
      uiStore.getState().requestFit(null);
      onDirectionsReady(planned);
    }
    if (outcome.status === "failed") {
      // The destination mounts the start editor; focus after that render.
      requestAnimationFrame(() => window.document.querySelector<HTMLInputElement>('[data-testid="start-search"]')?.focus());
    }
  }, [rideStore, locateStart, uiStore, toast, onDirectionsReady]);

  const edit = useCallback((action: () => void, message: string) => {
    const before = rideStore.getState().document.revision;
    action();
    if (rideStore.getState().document.revision !== before) toast(message, true);
    close();
  }, [rideStore, toast, close]);

  /**
   * A rider sends a place to another rider, not to Google Maps. There is no
   * place deep link yet, so the text carries the coordinate and the app's own
   * address; the native sheet gets it first and the clipboard is the fallback.
   */
  const sharePlace = useCallback(async (place: PlaceMatch) => {
    const coordinate = `${place.coordinate.lat.toFixed(5)}, ${place.coordinate.lon.toFixed(5)}`;
    const text = `${place.name} — ${coordinate}`;
    const origin = typeof window === "undefined" ? null : window.location.origin;
    const link = origin === null || origin === "null" || !/^https?:$/.test(window.location.protocol) ? null : origin;
    if (typeof navigator.share === "function") {
      try {
        await navigator.share({ title: place.name, text, ...(link === null ? {} : { url: link }) });
        toast("Place shared");
        return;
      } catch (error) {
        // A cancelled share is not a failure; anything else still gets copied.
        if (error instanceof DOMException && error.name === "AbortError") return;
      }
    }
    try {
      await navigator.clipboard.writeText(link === null ? text : `${text}\n${link}`);
      toast("Place copied");
    } catch {
      toast("Couldn't share this place. Try again.");
    }
  }, [toast]);

  const pointAction = useCallback((action: MapPointAction, coordinate: Coordinate) => {
    if (action === "avoid") { onMapPointAction(action, coordinate); return; }
    if (action === "info") { open(pinAt(coordinate), "finish", true); return; }
    if (action === "finish" && !hasRoute && services !== undefined) { void directions(pinAt(coordinate)); return; }
    edit(() => onMapPointAction(action, coordinate), action === "start" ? "Start set" : action === "stop" ? "Stop added" : action === "loop" ? "Loop set" : "Destination set");
  }, [open, hasRoute, services, directions, edit, onMapPointAction]);

  /**
   * One chip search against one map view. `Search this area` calls it again
   * with the view the rider has panned to, so an empty answer is never a lie
   * about the whole map.
   */
  const searchChip = useCallback(async (chip: SearchQuery, at: Coordinate) => {
    if (services === undefined) return;
    request.current?.abort();
    const controller = new AbortController(); request.current = controller;
    setResults({ chip, places: [], status: "searching", message: null });
    uiStore.getState().setSheetDetent("half");
    try {
      const outcome = await services.search.search(chip.query, { bias: at, signal: controller.signal });
      if (controller.signal.aborted) return;
      if (outcome.status === "ok" && outcome.places.length > 0) {
        const latitudes = outcome.places.map((place) => place.coordinate.lat);
        const longitudes = outcome.places.map((place) => place.coordinate.lon);
        uiStore.getState().requestFit({
          minLat: Math.min(...latitudes) - .004, maxLat: Math.max(...latitudes) + .004,
          minLon: Math.min(...longitudes) - .004, maxLon: Math.max(...longitudes) + .004,
        });
      }
      setResults({
        chip,
        places: outcome.status === "ok" ? outcome.places : [],
        ...(outcome.status === "ok" && chip.id !== "query" ? { rows: rankNearby(outcome.places, at, Date.now()) } : {}),
        status: outcome.status === "unavailable" ? "unavailable" : "ready",
        message: outcome.status === "unavailable" ? outcome.reason : null,
      });
    } catch {
      if (!controller.signal.aborted) setResults({ chip, places: [], status: "unavailable", message: "Place search is unavailable right now." });
    }
  }, [services, uiStore]);

  const category = useCallback(async (chip: SearchChip) => {
    close();
    if (!route) { setOptionsOpen(false); return searchChip(chip, bias); }
    const controller = new AbortController();
    request.current = controller;
    const loading = { chip, places: [], routeId: route.routeId, message: null };
    setResults({ ...loading, status: "searching" });
    uiStore.getState().setSheetDetent("half");
    const line = route.geometry.map(p => [p.lon, p.lat] as const);
    const { bike, departure, time } = rideStore.getState().document.intent;
    const ride = rideStore.getState().document.intent;
    try {
      const result = await mapLayers?.along?.(line, CHIP_ICON[chip.id], controller.signal);
      if (controller.signal.aborted) return;
      if (!result?.available) throw new Error("unavailable");
      const leave = plannerDepartureOf({ departure, time, durationSeconds: route.durationSeconds, ride, line: route.geometry });
      const start = leave.kind === "future" ? Date.parse(leave.at) : Date.now();
      const end = route.geometry.at(-1);
      const dusk = end && sunsetOnDepartureDay(end, new Date(start).toISOString());
      const rows = rankAlong(result.stops, chip.id, {
        departure: start, seconds: route.durationSeconds, meters: lineLengthMeters(line),
        range: usableRangeMiles(bike.fuelRangeMiles, bike.reserveMiles),
        sunset: dusk ? Date.parse(dusk.sunset) : null,
      });
      setResults({ ...loading, status: "ready", rows, places: rows.map(row => row.place) });
    } catch {
      if (!controller.signal.aborted) setResults({ ...loading, status: "unavailable", message: "Can’t check stops along this ride right now." });
    }
  }, [close, searchChip, bias, route, uiStore, mapLayers, rideStore]);

  // Lunch halfway: a long ride with no stops of its own gets one local, open
  // place near its middle, ranked against the ride's own departure.
  const riding = useActivityMode() !== "hike";
  const intent = useStore(rideStore, (state) => state.document.intent);
  const halfwayFound = useHalfwayStops(riding && services !== undefined && intent.stops.length === 0 ? route ?? null : null, mapLayers);
  const halfwayLeave = halfwayFound === null || route == null ? null : plannerDepartureOf({ departure: intent.departure, time: intent.time, durationSeconds: route.durationSeconds, ride: intent, line: route.geometry });
  const halfwayClock = useMinuteClock(halfwayLeave?.kind === "now");
  const halfwayDeparture = halfwayLeave === null ? null : halfwayLeave.kind === "future" ? Date.parse(halfwayLeave.at) : halfwayClock === null ? null : Date.parse(halfwayClock);
  const halfway = route == null || intent.stops.length > 0 ? null : halfwayReading(halfwayFound, route.durationSeconds, halfwayDeparture, null);

  function addStop(match: PlaceMatch) {
    edit(() => {
      const doc = rideStore.getState().document;
      const before = routeOrderInsertionBeforeId(doc.intent.stops, route?.geometry ?? [], match.coordinate);
      const command = insertStopCommand(doc, match.coordinate, before);
      rideStore.getState().dispatch({ ...command, stop: { ...command.stop, label: match.label } });
    }, "Stop added");
  }

  /** Food run: local places a good ride away, open when the rider gets there. */
  const run = useCallback(async (id: FoodRunId, nth = 0) => {
    const kind = foodRunKind(id);
    if (kind === null) return;
    close(); setOptionsOpen(false);
    const controller = new AbortController(); request.current = controller;
    const chip = { id: `run:${kind.id}`, label: kind.title, query: kind.label, empty: kind.empty };
    setResults({ chip, places: [], status: "searching", message: null });
    uiStore.getState().setSheetDetent("half");
    try {
      // "From here" is where the rider is. A tap that beats the first fix waits for it:
      // the middle of a map that has not found them yet is another state.
      const found = rider === null ? await locateStart() : null;
      if (controller.signal.aborted) return;
      const at = rider ?? (found?.status === "located" ? found.coordinate : bias);
      const where = `lat=${at.lat.toFixed(4)}&lon=${at.lon.toFixed(4)}`;
      // A sunset run also asks for tonight's happy hours, to ride on to after the light goes;
      // a sunrise run asks for diners, for breakfast once the light is up.
      const pairKind = kind.id === "sunset" ? "happy-hour" : kind.id === "sunrise" ? "diner" : null;
      const after: Promise<readonly FoodRunPlace[]> = pairKind === null ? Promise.resolve([])
        : fetch(`/api/places/runs?kind=${pairKind}&${where}`, { signal: controller.signal })
          .then(async (reply) => {
            const body = (await reply.json()) as FoodRunAnswer;
            return reply.ok && body.status === "ok" ? body.places : [];
          })
          .catch(() => []);
      const response = await fetch(`/api/places/runs?kind=${kind.id}&${where}${nth > 0 ? `&nth=${nth}` : ""}`, { signal: controller.signal });
      const answer = (await response.json()) as FoodRunAnswer;
      if (controller.signal.aborted) return;
      if (!response.ok || answer.status !== "ok") {
        setResults({ chip, places: [], status: "unavailable", message: answer.status === "unavailable" ? answer.reason : "Food runs are unavailable right now." });
        return;
      }
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const now = Date.now();
      const night = answer.nights?.find((entry) => entry.nth === (answer.nth ?? nth));
      const ranked = kind.id === "dark-sky" ? rankDarkSky(answer.places, night, at, now, zone) : rankFoodRun(kind.id, answer.places, at, now, zone);
      const rows = kind.id === "sunset" ? afterSunset(ranked, await after, now, zone)
        : kind.id === "sunrise" ? afterSunrise(ranked, await after) : ranked;
      if (controller.signal.aborted) return;
      if (rows.length > 0) {
        const lats = [at.lat, ...rows.map((row) => row.place.coordinate.lat)], lons = [at.lon, ...rows.map((row) => row.place.coordinate.lon)];
        uiStore.getState().requestFit({ minLat: Math.min(...lats) - .01, maxLat: Math.max(...lats) + .01, minLon: Math.min(...lons) - .01, maxLon: Math.max(...lons) + .01 });
      }
      const sky = rows.length === 0 ? null : kind.id === "dark-sky" ? darkSkyLeadLine(night, now, zone)
        : kind.id === "sunrise" ? sunriseLeadLine(answer.sky, rows, now, zone) : sunsetSkyLine(answer.sky, zone, "sunset", now);
      // A grey sky at the planned sun (or a moonlit, cloudy night): the soonest clearer one this week, a tap away.
      const pick = kind.id === "sunset" || kind.id === "sunrise" ? sunOutlookPick(answer.outlook, answer.nth ?? nth, now, zone, kind.id)
        : kind.id === "dark-sky" ? darkOutlookPick(answer.nights, answer.nth ?? nth, now, zone) : null;
      const lead = [sky, pick?.text].filter(Boolean).join(" ") || null;
      const leadAction = pick?.label && pick.nth !== null ? { label: pick.label, kind: kind.id, nth: pick.nth } : null;
      setResults({ chip, places: rows.map((row) => row.place), rows, status: "ready", message: null, lead, leadAction });
    } catch {
      if (!controller.signal.aborted) setResults({ chip, places: [], status: "unavailable", message: "Food runs are unavailable right now." });
    }
  }, [close, rider, locateStart, bias, uiStore]);

  /** Enter on words that name many places ("coffee", "wawa"): the same
      matches the rider just saw, as a list with pins, like Google. */
  const searchList = useCallback((query: string, places: readonly PlaceMatch[]) => {
    close(); setOptionsOpen(false); request.current?.abort();
    setResults({ chip: { id: "query", label: query, query, empty: `Nothing found for “${query}” here` }, places, status: "ready", message: null });
    uiStore.getState().setSheetDetent("half");
    if (places.length > 0) {
      const latitudes = places.map((entry) => entry.coordinate.lat), longitudes = places.map((entry) => entry.coordinate.lon);
      uiStore.getState().requestFit({ minLat: Math.min(...latitudes) - .004, maxLat: Math.max(...latitudes) + .004, minLon: Math.min(...longitudes) - .004, maxLon: Math.max(...longitudes) + .004 });
    }
  }, [close, uiStore]);

  const searchThisArea = useCallback(() => {
    if (results === null) return;
    void searchChip(results.chip, { lat: (extent.minLat + extent.maxLat) / 2, lon: (extent.minLon + extent.maxLon) / 2 });
  }, [results, extent, searchChip]);

  const toggleLayer = useCallback((chip: LayerChip) => {
    const on = layers.enabled.includes(chip.layer);
    layers.toggle(chip.layer);
    toast(on ? `${chip.label} off` : `${chip.label} on. Zoom in to see roads.`);
  }, [layers, toast]);

  const pick = useCallback((slot: "start" | "finish", place: PlaceMatch) => { open(place, slot); }, [open]);
  const composerSearch: ComposerPlaceSearch | undefined = search === undefined ? undefined : { ...search, bias, onPick: pick };
  const pins = useMemo(() => {
    const places = results?.places ?? [];
    const shown = selection === null || places.some((p) => p.id === selection.place.id) ? places : [...places, selection.place];
    return shown.map((place) => ({ id: asPlaceId(`search:${place.id}`), kind: "search", glyph: searchPinGlyph(place.name, place.context, places.some((item) => item.id === place.id) ? results?.chip.id ?? null : null), coordinate: place.coordinate, pill: place.name, tone: "soon" as const, priority: 1000, selected: selection?.place.id === place.id }));
  }, [results, selection]);
  const intercept = useCallback((intent: MapIntent): boolean => {
    // A tap that places a stop belongs to that stop: the list it was opened from stays.
    if (intent.type === "map-click" && uiStore.getState().placementTool === "idle") close();
    if (intent.type !== "place-click" || !intent.placeId.startsWith("search:")) return false;
    const match = results?.places.find((place) => `search:${place.id}` === intent.placeId);
    if (match !== undefined && selection?.place.id !== match.id) openResult(match);
    return true;
  }, [uiStore, close, results, selection, openResult]);
  const overlayPlace = useCallback((place: NearbyPlace) => open({ id: place.id, name: place.name, label: place.name, context: [place.category, place.address || place.city].filter(Boolean).join(" · "), coordinate: place.coordinate, provider: "places" }), [open]);
  const place = selection?.place;
  const travelKey = place === undefined || rider === null ? null : `${place.id}:${rider.lat}:${rider.lon}`;
  useEffect(() => {
    if (place === undefined || rider === null || services?.driveTime === undefined || travelKey === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    void services.driveTime(rider, place.coordinate, controller.signal).then((seconds) => {
      if (!controller.signal.aborted) setTravel({ key: travelKey, seconds });
    }).catch(() => undefined);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [place, rider, services, travelKey]);
  // Nearest first, like Google, when the rider's position is known; without
  // it the search's own order (its relevance and distances) stands.
  const sortedResults = useMemo(() => {
    if (results?.rows) return [];
    const rows = (results?.places ?? []).map((entry) => ({ place: entry, miles: haversine(entry.coordinate, rider ?? bias) / 1609.344 }));
    return rider === null ? rows : rows.sort((a, b) => a.miles - b.miles);
  }, [results, rider, bias]);
  const along = results?.routeId !== undefined;
  // A food run is centred on the rider, not on the map: no "nearby" and no "Search this area".
  const isRun = results?.chip.id.startsWith("run:") === true;
  const areaSearch = <button type="button" className="og-secondary" data-testid="search-this-area" onClick={searchThisArea}>Search this area</button>;
  const back = selection?.searchReturn !== undefined ? backToSearch
    : selection?.resultReturn !== undefined && results !== null ? backToResults : undefined;
  const sheet = place === undefined ? results === null ? null : <section className="og-category-results" data-testid="category-results" ref={listRef} aria-label={`${results.chip.label}${along ? " along your ride" : isRun ? "" : " nearby"}`}>
    <h2 tabIndex={-1}>{results.chip.label}{along ? " along your ride" : results.chip.id !== "query" && !isRun ? " nearby" : ""}</h2><button type="button" className="og-place-sheet__close" aria-label="Close results" onClick={close}>×</button>
    {results.status === "searching" ? <p role="status">Searching…</p> : results.status === "unavailable" ? <>
      <p role="status">{results.message}</p>
      {along && services !== undefined ? areaSearch : null}
    </> : results.places.length === 0 ? <>
      <p>{along ? "No matching stops found along your ride." : results.chip.empty}</p>
      {isRun ? null : areaSearch}
    </> : results.rows ? <>
      {results.lead ? <p data-testid="run-lead">{results.lead}</p> : null}
      {results.leadAction ? <div className="og-place-sheet__actions">
        <button type="button" className="og-secondary" data-testid="run-lead-action" onClick={() => { const action = results.leadAction!; void run(action.kind, action.nth); }}>{results.leadAction.label}</button>
      </div> : null}
      <StopResults rows={results.rows} along={along} gas={results.chip.id === "gas"}
        onOpen={openResult} onAdd={hasRoute ? addStop : null} onDirections={(place) => {
          // An overlook with time in hand: arrive for the sun (a "Go now" row just leaves now).
          const row = results.rows?.find((entry) => entry.place.id === place.id);
          const timed = row?.leaveAtMs !== undefined && row.leaveAtMs > Date.now() && row.arriveByMs !== undefined;
          void directions(place, timed ? arrivalTargetAt(row.arriveByMs!) ?? undefined : undefined);
        }} eveningLabel={EVENING_LABEL[results.chip.id === "run:sunrise" ? "morning" : "evening"]}
        onEvening={(row) => {
          // Be at the overlook by the settle time (when there is time in hand), stay for the show, then ride on.
          if (row.thenPlace === undefined) return;
          const timed = row.leaveAtMs !== undefined && row.leaveAtMs > Date.now() && row.arriveByMs !== undefined;
          const arriveBy = timed ? arrivalTargetAt(row.arriveByMs!) ?? undefined : undefined;
          const lingerMinutes = row.doneMs !== undefined && row.arriveByMs !== undefined ? (row.doneMs - row.arriveByMs) / 60_000 : 30;
          void directions(row.thenPlace, arriveBy, { overlook: row.place, lingerMinutes, kind: results.chip.id === "run:sunrise" ? "morning" : "evening" });
        }} />
    </> : <ul>{sortedResults.map(({ place, miles }) => <li key={place.id} className="og-result-row">
      <button type="button" className="og-result-row__main" data-testid="category-result" data-place-result={place.id} onClick={() => openResult(place)}>
        <strong>{place.name}</strong>
        <span className="og-result-row__meta">
          {resultMeta(place.context, rider === null ? null : miles)}
        </span>
        <PlaceOpen place={place} />
      </button>
      {/* Google's per-row Directions: straight to the ride, no card first. */}
      <button type="button" className="og-result-row__go" data-testid="category-result-directions" aria-label={`Directions to ${place.name}`} title="Directions" onClick={() => void directions(place)}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20v-6a4 4 0 0 1 4-4h10M14 6l4 4-4 4"/></svg>
      </button>
    </li>)}</ul>}
  </section> : <PlaceSheet key={place.id} place={place} rider={rider} busy={busy} driveTime={travel?.key === travelKey && travel?.seconds != null ? `${formatDuration(travel.seconds)} drive` : null}
    saved={services?.memory === undefined ? false : isSaved(services.memory.read(), place.coordinate)}
    onDirections={() => void directions(place)}
    onAddStop={hasRoute ? () => addStop(place) : undefined}
    onStart={selection?.dropped || selection?.slot === "start" ? () => edit(() => { const doc = rideStore.getState().document; rideStore.getState().dispatch(selection?.dropped ? placeStartCommand(doc, place.coordinate) : searchedEndpointCommand(doc, "start", { ...place, placeId: place.id }, place.label)); }, "Start set") : undefined}
    onSave={() => { if (services?.memory === undefined) { toast("Saving places is unavailable here."); return; } services.memory.toggleSaved(place); toast("Saved places updated"); }}
    onShare={() => void sharePlace(place)}
    onBack={back}
    {...(selection?.searchReturn === undefined ? {} : { backLabel: "Back to search" })}
    onClose={close}/>;
  return { composerSearch, sheet, dismissSheet: selection?.searchReturn !== undefined ? backToSearch : selection?.resultReturn !== undefined && results !== null ? backToResults : close, pins, intercept, pointAction, overlayPlace, optionsOpen,
    /** Leaves the Directions options view (the route was closed). */
    closeOptions: () => setOptionsOpen(false), onViewport: setExtent,
    tabs: services === undefined ? null : <StopTabs along={hasRoute} onChip={category} />,
    halfway: halfway === null ? null : <HalfwayStopLine reading={halfway} onAdd={hasRoute ? (pick) => addStop({ id: pick.id, name: pick.name, label: pick.name, context: pick.context, coordinate: pick.coordinate, provider: "places" }) : undefined} />,
    top: search === undefined ? null : <TopSearch rideOptionsRef={rideOptionsRef} restoreSearch={restoreSearch} onSearchPick={pickFromSearch} search={{ ...search, bias, onPick: pick }} onSearchList={searchList} bias={bias} selected={selection !== null || results !== null} activeChip={results?.chip.id ?? null} layerOn={(layer) => layers.enabled.includes(layer)} onClear={close} onChip={category} onLayer={toggleLayer} route={route ?? null} mapLayers={mapLayers} onRun={(id) => void run(id)}/>,
    stopAdded: notice?.message === "Stop added",
    toast: notice === null ? null : <RiderToast notice={notice} onDismiss={dismissToast}/> };
}
