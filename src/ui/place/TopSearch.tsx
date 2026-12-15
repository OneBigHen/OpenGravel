"use client";

import type { FoodRunId } from "@/application/places/food-runs";
import { FoodRuns } from "./FoodRuns";
import type { PlaceMatch } from "@/application/geocoding/place-search";
import { sunState, type SunState } from "@/application/long-trip/daylight";
import type { MapLayerId, MapLayersSource } from "@/application/map-layers";
import { smartChip, type SmartChipSuggestion } from "@/application/places";
import type { Coordinate } from "@/domain/ride/types";
import type { ComposerPlaceSearch } from "@/ui/planner/usePlannerPlaces";
import { PlaceSearchField } from "@/ui/planner/PlaceSearchField";
import { MapAdvisorAsk } from "@/ui/planner/RideAdvisor";
import { AppMenu } from "@/ui/nav/AppMenu";
import { LayerGlyph } from "@/ui/layers/LayerIcon";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { useMapFirstPhone } from "@/ui/planner/usePhonePlanner";
import { useActivityMode } from "@/ui/stores/activity-mode";

import { ConditionsPill } from "./ConditionsPill";
import { useRouteFuelGap, type FuelGapRoute } from "./useRouteFuelGap";

/** Searches a place category near the rider. Every chip here runs a search. */
export const SEARCH_CHIPS = [
  { id: "gas", label: "Gas", query: "gas", empty: "No gas in this area" },
  { id: "food", label: "Food", query: "food", empty: "No food in this area" },
  { id: "coffee", label: "Coffee", query: "coffee", empty: "No coffee in this area" },
  { id: "lodging", label: "Lodging", query: "lodging", empty: "No lodging in this area" },
  { id: "moto", label: "Moto shop", query: "motorcycle shop", empty: "No moto shops in this area" },
] as const;
export type SearchChip = (typeof SEARCH_CHIPS)[number];

/**
 * Switches a road overlay on the map. They used to sit in the search row and
 * looked like searches; the switch and the word "layer" keep the promise clear.
 */
export const LAYER_CHIPS = [
  { id: "twisty", layer: "great-roads", label: "Twisty roads layer" },
  { id: "gravel", layer: "gravel", label: "Gravel layer" },
] as const;
export type LayerChip = (typeof LAYER_CHIPS)[number];

/** Each chip's icon from the layers set, so the two surfaces read as one. */
export const CHIP_ICON: Readonly<Record<SearchChip["id"], MapLayerId>> = {
  gas: "fuel",
  food: "food",
  coffee: "coffee",
  lodging: "lodging",
  moto: "repair",
};

/**
 * What a rider reaches for first at this hour: gas first always, then coffee
 * in the morning, food at midday and supper, a bed late.
 */
function chipOrder(hour: number): readonly SearchChip["id"][] {
  // Gas never moves; what follows it is what this hour asks for.
  if (hour >= 5 && hour < 10) return ["gas", "coffee", "food", "moto", "lodging"];
  if (hour >= 10 && hour < 16) return ["gas", "food", "coffee", "moto", "lodging"];
  if (hour >= 16 && hour < 21) return ["gas", "food", "lodging", "coffee", "moto"];
  return ["gas", "lodging", "food", "coffee", "moto"];
}

/** A chip as the row shows it: the search it runs, and the words on it. */
export interface SearchChipRowItem {
  readonly chip: SearchChip;
  readonly label: string;
  /** True for the one contextual chip after Gas. */
  readonly smart: boolean;
}

function chipFor(id: SearchChip["id"]): SearchChip {
  return SEARCH_CHIPS.find((chip) => chip.id === id)!;
}

function plain(chip: SearchChip): SearchChipRowItem {
  return { chip, label: chip.label, smart: false };
}

/**
 * The row as it renders: Gas first, then the hour's own next chip — unless a
 * suggestion takes that slot (see `smartChip`). A suggestion never makes the
 * row longer: the matched chip moves up instead of appearing twice, and when
 * the suggestion is Gas itself the hour's next chip gives up its place.
 */
export function chipRow(
  order: readonly SearchChip["id"][],
  smart: SmartChipSuggestion | null,
): readonly SearchChipRowItem[] {
  const base = order.map(chipFor);
  const first = base[0];
  if (first === undefined) return [];
  if (smart === null) return base.map(plain);
  const matched = chipFor(smart.id);
  const rest = base.slice(1).filter((chip) => chip.id !== matched.id);
  const kept = matched.id === first.id ? rest.slice(1) : rest;
  return [plain(first), { chip: matched, label: smart.label, smart: true }, ...kept.map(plain)];
}

/**
 * The chips in this hour's order, after mount so the server render matches: the
 * clock and the sun are the rider's, and the route's fuel gap arrives when the
 * along-route fuel search answers.
 */
function useChipRow(
  at: Coordinate,
  route: FuelGapRoute | null,
  mapLayers: MapLayersSource | undefined,
): readonly SearchChipRowItem[] {
  const [clock, setClock] = useState<{ readonly now: number; readonly sun: SunState | null } | null>(null);
  useEffect(() => {
    const read = (): void => {
      const now = Date.now();
      setClock({ now, sun: sunState(at, now) });
    };
    read();
    const timer = window.setInterval(read, 10 * 60_000);
    return () => window.clearInterval(timer);
  }, [at]);
  const fuelGap = useRouteFuelGap(route, mapLayers);
  if (clock === null) return SEARCH_CHIPS.map(plain);
  return chipRow(
    chipOrder(new Date(clock.now).getHours()),
    smartChip({
      now: clock.now,
      sunState: clock.sun,
      route: fuelGap === null ? null : { fuelGapMiles: fuelGap },
    }),
  );
}

export function TopSearch({ search, bias, selected, activeChip, layerOn, onClear, onChip, onLayer, onSearchList, route, mapLayers, rideOptionsRef, restoreSearch, onSearchPick, onRun }: {
  /** Food run: local places a good ride away. */
  readonly onRun?: ((id: FoodRunId) => void) | undefined;
  readonly search: ComposerPlaceSearch;
  readonly restoreSearch?: { readonly text: string } | undefined;
  readonly onSearchPick?: ((place: PlaceMatch, query: string) => void) | undefined;
  readonly bias: Coordinate;
  readonly selected: boolean;
  readonly rideOptionsRef?: ((node: HTMLDivElement | null) => void) | undefined;
  readonly activeChip: string | null;
  readonly layerOn: (layer: LayerChip["layer"]) => boolean;
  readonly onClear: () => void;
  readonly onChip: (chip: SearchChip) => void;
  readonly onLayer: (chip: LayerChip) => void;
  /** Enter on words that match many places shows them as a list. */
  readonly onSearchList?: (query: string, places: readonly PlaceMatch[]) => void;
  /** The open route, whose fuel gaps can earn the chip after Gas. */
  readonly route?: FuelGapRoute | null;
  /** The map-layer provider that answers the along-route fuel search. */
  readonly mapLayers?: MapLayersSource | undefined;
}) {
  const phone = useMapFirstPhone();
  const mapFirst = useActivityMode() !== "hike" && phone;
  const panelId = useId();
  const nearbyTrigger = useRef<HTMLButtonElement>(null);
  const chipRow = useRef<HTMLDivElement>(null);
  const [nearbyOpen, setNearbyOpen] = useState(false);
  useEffect(() => {
    if (!mapFirst || !nearbyOpen) return;
    // On a short phone the chips open below the fold of the search panel: bring
    // the whole group into view, then focus its first stop.
    chipRow.current?.scrollIntoView?.({ block: "nearest" });
    chipRow.current?.querySelector<HTMLButtonElement>("button")?.focus({ preventScroll: true });
    const onOutside = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Element) || nearbyTrigger.current?.contains(target) || chipRow.current?.contains(target)) return;
      setNearbyOpen(false);
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setNearbyOpen(false);
      nearbyTrigger.current?.focus();
    };
    document.addEventListener("pointerdown", onOutside);
    document.addEventListener("keydown", onEscape);
    return () => {
      document.removeEventListener("pointerdown", onOutside);
      document.removeEventListener("keydown", onEscape);
    };
  }, [mapFirst, nearbyOpen]);
  const chips = useChipRow(bias, route ?? null, mapLayers);
  const [moreChips, setMoreChips] = useState(false);
  // OG-23: a row clipped at the screen edge looks broken, not scrollable. Track
  // whether there is still a chip to the right and fade that edge only then.
  useEffect(() => {
    const row = chipRow.current;
    if (row === null || mapFirst) return;
    const read = (): void => setMoreChips(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    read();
    row.addEventListener("scroll", read, { passive: true });
    // A resize changes how many chips fit. The observer is a refinement: a host
    // without one (a test DOM) still tracks the row on scroll.
    const Observer = row.ownerDocument.defaultView?.ResizeObserver;
    const observer = Observer === undefined ? null : new Observer(read);
    observer?.observe(row);
    return () => {
      observer?.disconnect();
      row.removeEventListener("scroll", read);
    };
  }, [chips.length, mapFirst]);
  const nearby = <button ref={nearbyTrigger} className="og-nearby-trigger" type="button"
      aria-label="Nearby places" aria-expanded={nearbyOpen} aria-controls={panelId} data-testid="nearby-places-toggle"
      onClick={() => setNearbyOpen((open) => !open)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M18.5 10.5C18.5 15 12 21 12 21S5.5 15 5.5 10.5a6.5 6.5 0 0 1 13 0Z"/><circle cx="12" cy="10.5" r="2"/></svg>
      <span>Nearby</span>
    </button>;
  const categories = <div className="og-search-chips" id={panelId} ref={chipRow}
      data-disclosed={mapFirst ? String(nearbyOpen) : undefined} data-overflow={!mapFirst && moreChips ? "true" : undefined}
      role="group" aria-label="Nearby places">
      {mapFirst && <p className="og-nearby-heading">Find a stop</p>}
      {!mapFirst && <MapAdvisorAsk />}
      {chips.map(({ chip, label, smart }) => <button key={smart ? `smart:${chip.id}` : chip.id} type="button" data-chip={chip.id} data-smart={smart ? "true" : undefined} data-testid={smart ? `smart-chip-${chip.id}` : `search-chip-${chip.id}`} aria-pressed={activeChip === chip.id} onClick={() => { if (mapFirst) { setNearbyOpen(false); } onChip(chip); }}>
        <LayerGlyph id={CHIP_ICON[chip.id]} className="og-search-chips__glyph"/>{label}
      </button>)}
      {!mapFirst && <>
        <span className="og-search-chips__divider" aria-hidden="true"/>
        <span className="og-search-chips__layers" role="group" aria-label="Map layers">
          {LAYER_CHIPS.map((chip) => {
            const on = layerOn(chip.layer);
            return <button key={chip.id} type="button" data-layer="true" data-testid={`layer-chip-${chip.id}`} aria-pressed={on} title={`${chip.label} on the map`} onClick={() => onLayer(chip)}>
              <span className="og-layer-chips__switch" aria-hidden="true" data-on={on ? "true" : "false"}/>
              {chip.label}
            </button>;
          })}
        </span>
      </>}
    </div>;
  return <div className="og-top-search" data-testid="top-search" data-map-first={mapFirst || undefined}>
    <div className="og-top-search__row">
      <div className="og-top-search__bar">
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg>
        <PlaceSearchField slot="finish" testIdPrefix="top-place" placeholder={mapFirst ? "Search map" : "Search here"} search={search.port} bias={bias}
          onPick={(place, query) => {
            if (mapFirst && onSearchPick !== undefined) onSearchPick(place, query);
            else search.onPick("finish", place, query);
          }}
          {...(restoreSearch === undefined ? {} : { restoredQuery: restoreSearch })}
          {...(onSearchList === undefined ? {} : { onSubmitList: onSearchList })}
          {...(search.remembered === undefined ? {} : { remembered: search.remembered })}
          emptyActions={mapFirst ? <section className="og-search-shortcuts" aria-label="Search and ride shortcuts">
            <div className="og-search-shortcuts__ride" ref={rideOptionsRef}/>
            {nearby}
            {categories}
            {onRun && <FoodRuns onRun={onRun} />}
            <div className="og-search-shortcuts__browse" role="group" aria-label="Ride library">
              <Link href="/explore">Explore rides</Link>
              <Link href="/rides">My rides</Link>
            </div>
            <MapAdvisorAsk />
          </section> : undefined}/>
        {selected ? <button type="button" aria-label="Clear place" onClick={onClear}>×</button> : <ConditionsPill at={bias}/>}
      </div>
      <AppMenu className="og-top-search__menu" mapLinks={mapFirst}/>
    </div>
    {!mapFirst && categories}
  </div>;
}

/** The trip bar replaces search on phones. Keep all five categories by the ride. */
export function StopTabs({ onChip, along }: { onChip: (chip: SearchChip) => void; along: boolean }) {
  return <div className="og-stop-tabs" role="group" aria-label={along ? "Stops along your ride" : "Nearby places"} data-testid="stop-tabs">
    {SEARCH_CHIPS.map(chip => <button key={chip.id} type="button" aria-label={chip.label} data-testid={`search-chip-${chip.id}`} onClick={() => onChip(chip)}>
      <LayerGlyph id={CHIP_ICON[chip.id]} className="og-stop-tabs__icon" />{chip.id === "moto" ? "Moto" : chip.label}
    </button>)}
  </div>;
}
