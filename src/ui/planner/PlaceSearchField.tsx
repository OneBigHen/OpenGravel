"use client";

/**
 * The place search combobox for the Start and Destination rows (M1).
 *
 * A rider types a town, an address or a place and picks one; the pick is handed
 * up as a `PlaceMatch` and becomes one typed `start.set` / `finish.set` in the
 * workspace. The field never writes the document itself and never blocks
 * planning: a slow or failed search is one quiet status line, and the map
 * placement chip beside it keeps working.
 *
 * Keyboard (WAI-ARIA combobox, list autocomplete): ↓/↑ move through the options,
 * Enter picks the active option — or the first one when none is active, even if
 * the answer is still on its way — and Escape closes the list and clears the
 * query. The Start field offers "Current location" as its first option.
 *
 * With `describe`, the field is also the ride advisor's box (UX rework 2, #13):
 * text that reads like a ride ("2 h twisty loop, no highways") offers "Plan
 * this ride" first and Enter asks the advisor; text that could be either
 * offers it after the places.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import {
  dedupePlaces,
  PLACE_QUERY_MAX_LENGTH,
  PLACE_QUERY_MIN_LENGTH,
  type PlaceMatch,
  type PlaceSearchPort,
} from "@/application/geocoding/place-search";
import { readQuery, RIDE_DESCRIPTION_MAX_LENGTH } from "@/application/advisor/ride-description";
import { placeKey, type RememberedPlace } from "@/application/geocoding/place-memory";
import { withoutTrailingUsState } from "@/application/geocoding/us-states";
import { formatAway, METERS_PER_MILE } from "@/application/planner/measurements";
import { haversine } from "@/domain/geometry/analysis";
import { PlaceOpen } from "@/ui/place/PlaceOpen";
import type { Coordinate } from "@/domain/ride/types";

/** Wait this long after the last keystroke before asking (and spending a rate-limit slot). */
export const PLACE_SEARCH_DEBOUNCE_MS = 250;

export interface CurrentLocationOption {
  readonly onUse: () => void;
  readonly locating: boolean;
  /** Why the last attempt failed, in the rider's words; `null` when it did not. */
  readonly failure: string | null;
}

export interface PlaceSearchFieldProps {
  readonly testIdPrefix?: string;
  /** A map search may offer separate actions before the rider types. */
  readonly emptyActions?: ReactNode;
  readonly restoredQuery?: { readonly text: string };
  readonly placeholder?: string;
  readonly slot: "start" | "finish";
  readonly search: PlaceSearchPort;
  readonly onPick: (place: PlaceMatch, query: string) => void;
  /**
   * Enter on words that match many places ("coffee", or a chain such as
   * "wawa") hands the words back for a results list instead of picking the
   * first match; a query that names one place ("Jim Thorpe") still picks it.
   */
  readonly onSubmitList?: (query: string, places: readonly PlaceMatch[]) => void;
  readonly bias?: Coordinate;
  readonly currentLocation?: CurrentLocationOption;
  readonly disabled?: boolean;
  /** Focus the field on mount: the rider tapped a chosen place to change it. */
  readonly autoFocus?: boolean;
  /** The field lost focus with nothing typed: the rider changed their mind. */
  readonly onIdleBlur?: () => void;
  /** Hands a ride description to the advisor instead of searching places. */
  readonly describe?: (text: string) => void;
  /** Home, saved places and recents matching a query (NV-02). */
  readonly remembered?: (query: string, limit: number) => readonly RememberedPlace[];
  /** Where the rider is: each place then says how far it is, in a straight line. */
  readonly from?: Coordinate;
  /** A mark for the kind of place a row is ("gas", "town", "home", "recent"). */
  readonly mark?: (kind: string) => ReactNode;
}

/** How many remembered places an empty box shows, and how many lead a typed query. */
const REMEMBERED_EMPTY_LIMIT = 6;
const REMEMBERED_TYPED_LIMIT = 3;

const REMEMBERED_NOTE: Readonly<Record<RememberedPlace["kind"], string>> = {
  home: "Home",
  saved: "Saved",
  recent: "Recent",
};

type SearchState =
  | { readonly phase: "idle" }
  | { readonly phase: "searching"; readonly query: string }
  | { readonly phase: "done"; readonly query: string; readonly places: readonly PlaceMatch[] }
  | { readonly phase: "unavailable"; readonly query: string; readonly reason: string };

/** The last answer, keyed by the query it answers; the phase is derived from it. */
type Answer =
  | { readonly query: string; readonly status: "ok"; readonly places: readonly PlaceMatch[] }
  | { readonly query: string; readonly status: "unavailable"; readonly reason: string };

type Option =
  | { readonly kind: "location"; readonly id: string }
  | { readonly kind: "describe"; readonly id: string }
  | { readonly kind: "remembered"; readonly id: string; readonly entry: RememberedPlace }
  | { readonly kind: "place"; readonly id: string; readonly place: PlaceMatch };

/** Map-app phrasing (UX rework phase 2): where from, and where to. */
const PLACEHOLDERS = { start: "Starting point", finish: "Where to?" } as const;
const DESCRIBE_PLACEHOLDER = "Where to, or a ride idea";

export function PlaceSearchField({
  placeholder,
  emptyActions,
  restoredQuery,
  testIdPrefix,
  autoFocus = false,
  onIdleBlur,
  slot,
  search,
  onPick,
  onSubmitList,
  bias,
  currentLocation,
  disabled = false,
  describe,
  remembered,
  from,
  mark,
}: PlaceSearchFieldProps) {
  const prefix = testIdPrefix ?? slot;
  const baseId = useId();
  const listId = `${baseId}-list`;
  const [query, setQuery] = useState("");
  const [seenRestore, setSeenRestore] = useState(restoredQuery);
  const fieldRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const journeySearch = emptyActions !== undefined;
  const visibleViewport = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!journeySearch) return;
    const viewport = window.visualViewport;
    const measure = (): void => {
      const root = fieldRef.current;
      if (root === null || viewport === null) return;
      const height = Math.max(0, viewport.height + viewport.offsetTop - root.getBoundingClientRect().bottom - 24);
      if (height !== visibleViewport.current) {
        visibleViewport.current = height;
        root.style.setProperty("--og-search-available", `${height}px`);
      }
    };
    measure();
    viewport?.addEventListener("resize", measure);
    viewport?.addEventListener("scroll", measure);
    return () => {
      viewport?.removeEventListener("resize", measure);
      viewport?.removeEventListener("scroll", measure);
    };
  }, [journeySearch]);
  useEffect(() => {
    if (restoredQuery === undefined) return;
    inputRef.current?.focus({ preventScroll: true });
  }, [restoredQuery]);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!journeySearch || !open) return;
    // A tap anywhere outside the field and its panel closes it. The DOM tree
    // counts here, so portalled ride choices are "inside".
    const onOutside = (event: PointerEvent): void => {
      const root = fieldRef.current;
      if (root === null || (event.target instanceof Node && root.contains(event.target))) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onOutside, true);
    return () => document.removeEventListener("pointerdown", onOutside, true);
  }, [journeySearch, open]);
  const [answer, setAnswer] = useState<Answer | null>(null);
  // A response can arrive after the rendered handler's "searching" state,
  // but before React commits its result list. Bridge only that commit window.
  const answerBeforeCommit = useRef<Answer | null>(null);
  useEffect(() => {
    if (answerBeforeCommit.current === answer) answerBeforeCommit.current = null;
  }, [answer]);
  const [activeIndex, setActiveIndex] = useState(-1);
  if (seenRestore !== restoredQuery) {
    setSeenRestore(restoredQuery);
    if (restoredQuery !== undefined) {
      setQuery(restoredQuery.text);
      setOpen(true);
      setActiveIndex(-1);
    }
  }
  const pickFirstWhenReady = useRef(false);
  const onPickRef = useRef(onPick);
  useEffect(() => {
    onPickRef.current = onPick;
  }, [onPick]);

  const trimmed = query.trim();
  const reading = describe === undefined ? "place" : readQuery(trimmed);
  const typed = trimmed.length >= PLACE_QUERY_MIN_LENGTH;
  // A definite ride description (an amount, or ride words in a phrase) is not a
  // place: no geocoding request for it. Anything that only *might* be a ride
  // keeps its search — a lost place result is worse than one extra row.
  const searchable = typed && reading !== "ride";
  // The box accepts a long ride description; the geocoder only sees a query it
  // will accept.
  const geocodeQuery = trimmed.slice(0, PLACE_QUERY_MAX_LENGTH);
  const state: SearchState = !searchable
    ? { phase: "idle" }
    : answer === null || answer.query !== trimmed
      ? { phase: "searching", query: trimmed }
      : answer.status === "ok"
        ? { phase: "done", query: trimmed, places: answer.places }
        : { phase: "unavailable", query: trimmed, reason: answer.reason };

  useEffect(() => {
    if (!searchable) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      search
        .search(geocodeQuery, {
          signal: controller.signal,
          ...(bias === undefined ? {} : { bias }),
        })
        .then((outcome) => {
          if (controller.signal.aborted) return;
          // Enter pressed before the answer arrived picks the first result now.
          const first = outcome.status === "ok" ? outcome.places[0] : undefined;
          if (pickFirstWhenReady.current && first !== undefined) {
            pickFirstWhenReady.current = false;
            onPickRef.current(first, trimmed);
            setQuery("");
            setActiveIndex(-1);
            setOpen(false);
            return;
          }
          pickFirstWhenReady.current = false;
          const next: Answer = outcome.status === "ok"
            ? { query: trimmed, status: "ok", places: outcome.places }
            : { query: trimmed, status: "unavailable", reason: outcome.reason };
          answerBeforeCommit.current = next;
          setAnswer(next);
        })
        .catch(() => {
          // An abort is a newer keystroke taking over; nothing to report.
        });
    }, PLACE_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [trimmed, geocodeQuery, searchable, search, bias]);

  // Remembered places lead: all of them in an empty box, the matching few
  // ahead of the geocoder's answers once the rider types (NV-02).
  const memory =
    remembered === undefined || reading === "ride" || (trimmed.length > 0 && !typed)
      ? []
      : remembered(trimmed, typed ? REMEMBERED_TYPED_LIMIT : REMEMBERED_EMPTY_LIMIT);
  const rememberedKeys = new Set(memory.map((entry) => placeKey(entry.place.coordinate)));
  // Dedupe here too: a port is free to return the same venue several times,
  // and the rider should see one row per place (the first-ranked answer).
  const places = dedupePlaces(
    (state.phase === "done" ? state.places : []).filter(
      (place) => !rememberedKeys.has(placeKey(place.coordinate)),
    ),
  );
  const describeOption: Option[] = reading === "place" ? [] : [{ kind: "describe", id: `${baseId}-describe` }];
  const options: Option[] = [
    ...(currentLocation !== undefined && !typed
      ? [{ kind: "location" as const, id: `${baseId}-location` }]
      : []),
    ...(reading === "ride" ? describeOption : []),
    ...memory.map((entry, index) => ({ kind: "remembered" as const, id: `${baseId}-memory-${index}`, entry })),
    ...places.map((place, index) => ({ kind: "place" as const, id: `${baseId}-option-${index}`, place })),
    ...(reading === "maybe" ? describeOption : []),
  ];

  function reset(): void {
    setQuery("");
    setActiveIndex(-1);
    setOpen(false);
    pickFirstWhenReady.current = false;
  }

  function choose(option: Option): void {
    if (option.kind === "location") {
      currentLocation?.onUse();
    } else if (option.kind === "describe") {
      describe?.(trimmed);
    } else if (option.kind === "remembered") {
      onPick(option.entry.place, trimmed);
    } else {
      onPick(option.place, trimmed);
    }
    reset();
  }

  function dismissJourney(): void {
    reset();
    if (document.activeElement instanceof HTMLElement && fieldRef.current?.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setOpen(true);
      if (options.length > 0) setActiveIndex((index) => (index + 1) % options.length);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setOpen(true);
      if (options.length > 0) {
        setActiveIndex((index) => (index <= 0 ? options.length - 1 : index - 1));
      }
    } else if (event.key === "Enter") {
      event.preventDefault();
      const active = options[activeIndex];
      if (active !== undefined) {
        choose(active);
        return;
      }
      if (reading === "ride") {
        choose({ kind: "describe", id: `${baseId}-describe` });
        return;
      }
      const firstRemembered = options.find((option) => option.kind === "remembered");
      if (firstRemembered !== undefined && typed) {
        choose(firstRemembered);
        return;
      }
      const firstPlace = options.find((option) => option.kind === "place");
      if (onSubmitList !== undefined && state.phase === "done" && wantsList(trimmed, state.places)) {
        onSubmitList(trimmed, state.places);
        reset();
        return;
      }
      if (firstPlace !== undefined && state.phase === "done") {
        choose(firstPlace);
      } else if (searchable && state.phase === "searching") {
        const arrived = answerBeforeCommit.current;
        if (arrived?.query === trimmed) {
          const place = arrived.status === "ok" ? arrived.places[0] : undefined;
          if (place !== undefined) choose({ kind: "place", id: `${baseId}-option-0`, place });
        } else {
          pickFirstWhenReady.current = true;
        }
      }
    } else if (event.key === "Escape") {
      if (query !== "" || open) {
        event.preventDefault();
        reset();
      }
    }
  }

  const status =
    reading === "ride"
      ? null
      : state.phase === "searching"
      ? "Searching…"
      : state.phase === "unavailable"
        ? typeof navigator !== "undefined" && navigator.onLine === false ? "No signal. You can still set the point on the map." : state.reason
        : state.phase === "done" && state.places.length === 0
          ? `No places match “${state.query}”.`
          : currentLocation?.locating === true
            ? "Finding your location…"
            : (currentLocation?.failure ?? null);
  const showList = open && options.length > 0;
  const activeId = showList ? options[activeIndex]?.id : undefined;
  /** Where a place is, without the distance some sources add: the row's own end says it. */
  const contextOf = (place: PlaceMatch): string => place.alongMeters === undefined && from === undefined ? place.context
    : place.context.split(" · ").filter((part) => !/^[\d.,]+ mi$/.test(part)).join(" · ");
  const milesTo = (place: PlaceMatch): ReactNode => {
    // Looked for along a ride, a place is where the ride reaches it.
    if (place.alongMeters !== undefined) return <span className="og-place-search__miles">{place.alongMeters < METERS_PER_MILE / 2 ? "At the start" : `Mile ${Math.round(place.alongMeters / METERS_PER_MILE)}`}</span>;
    if (from === undefined) return null;
    return <span className="og-place-search__miles">{formatAway(haversine(from, place.coordinate))}</span>;
  };
  const noun = slot === "start" ? "start" : "destination";

  return (
    <div className="og-place-search" data-testid={`${prefix}-search-field`} ref={fieldRef}
      data-journey={journeySearch || undefined}
      onBlur={journeySearch ? (event) => {
        // iOS blurs to a null relatedTarget when a button is tapped, and the
        // ride choices are portalled in, so React's onMouseDown guard below
        // never sees them: closing here ate the tap on "Plan a loop" (QA
        // 2026-12-15, iPhone). Only a focus move to somewhere else closes;
        // a tap outside is caught by the pointerdown listener instead.
        const next = event.relatedTarget;
        if (!(next instanceof Node) || event.currentTarget.contains(next)) return;
        setOpen(false);
      } : undefined}
      onKeyDownCapture={journeySearch && open ? (event) => {
        if (event.key !== "Escape" || (event.currentTarget.querySelector('[data-disclosed="true"]') !== null)) return;
        event.preventDefault();
        event.stopPropagation();
        dismissJourney();
      } : undefined}>
      <input
        type="search"
        ref={inputRef}
        className="og-place-search__input"
        data-testid={`${prefix}-search`}
        role="combobox"
        aria-label={`Search for a ${noun}`}
        aria-autocomplete="list"
        aria-expanded={showList}
        aria-controls={listId}
        {...(activeId === undefined ? {} : { "aria-activedescendant": activeId })}
        placeholder={placeholder ?? (describe === undefined ? PLACEHOLDERS[slot] : DESCRIBE_PLACEHOLDER)}
        autoComplete="off"
        enterKeyHint="search"
        spellCheck={false}
        maxLength={describe === undefined ? PLACE_QUERY_MAX_LENGTH : RIDE_DESCRIPTION_MAX_LENGTH}
        disabled={disabled}
        value={query}
        onChange={(event) => {
          setQuery(event.target.value);
          setActiveIndex(-1);
          setOpen(true);
          pickFirstWhenReady.current = false;
        }}
        onFocus={() => setOpen(true)}
        onClick={journeySearch ? () => setOpen(true) : undefined}
        autoFocus={autoFocus}
        onBlur={() => {
          if (!journeySearch) setOpen(false);
          if (query.trim() === "") onIdleBlur?.();
        }}
        onKeyDown={onKeyDown}
      />
      <div className="og-place-search__panel" hidden={journeySearch && !open}>
      {journeySearch && <div className="og-place-search__panel-head">
        <strong>{trimmed === "" ? "Where to?" : "Places"}</strong>
        <button type="button" className="og-place-search__dismiss" onClick={dismissJourney}>Close search</button>
      </div>}
      {journeySearch && <div hidden={trimmed !== ""}
        // Safari blurs to a null relatedTarget on a tapped button or link, which
        // closed the panel before the click landed. Keep focus where it is,
        // except on fields that need it.
        onMouseDown={(event) => {
          if (!(event.target instanceof Element) || event.target.closest("input, select, textarea") === null) event.preventDefault();
        }}
        // An action chosen here (a category, a run, a ride start) closes the
        // panel once its own click has landed; a toggle that only discloses
        // more of the panel, or a step inside it, keeps it open.
        onClick={(event) => {
          const control = event.target instanceof Element ? event.target.closest("button, a") : null;
          if (control !== null && !control.hasAttribute("aria-expanded") && !control.hasAttribute("data-keeps-search")) setOpen(false);
        }}>{emptyActions}</div>}
      <ul
        id={listId}
        role="listbox"
        aria-label={`${noun === "start" ? "Start" : "Destination"} suggestions`}
        className="og-place-search__list"
        data-testid={`${prefix}-search-results`}
        hidden={!showList}
      >
        {options.map((option, index) => (
          <li
            key={option.id}
            id={option.id}
            role="option"
            aria-selected={index === activeIndex}
            className="og-place-search__option"
            data-testid={
              option.kind === "location"
                ? "place-option-location"
                : option.kind === "describe"
                  ? "place-option-describe"
                  : option.kind === "remembered"
                    ? `place-option-${option.entry.kind}`
                    : "place-option"
            }
            // Keep focus in the input so blur does not close the list first.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(option)}
          >
            {option.kind === "location" ? (
              <>
                <span className="og-place-search__name">Current location</span>
                <span className="og-place-search__context">Start from where you are</span>
              </>
            ) : option.kind === "describe" ? (
              <>
                <span className="og-place-search__name">
                  <span className="og-advisor__mark" aria-hidden="true">{"\u2733\uFE0E"}</span> Plan this ride
                </span>
                <span className="og-place-search__context">“{trimmed}”</span>
              </>
            ) : option.kind === "remembered" ? (
              <>
                {mark?.(option.entry.kind)}
                <span className="og-place-search__name">
                  {mark === undefined ? <><span className="og-place-search__kind" data-kind={option.entry.kind} aria-hidden="true">
                    {option.entry.kind === "home" ? "\u2302" : option.entry.kind === "saved" ? "\u2605" : "\u21BA"}
                  </span>{" "}</> : null}
                  {option.entry.kind === "home" ? "Home" : option.entry.place.name}
                </span>
                <span className="og-place-search__context">
                  {[
                    mark === undefined ? REMEMBERED_NOTE[option.entry.kind] : "",
                    option.entry.kind === "home" ? option.entry.place.label : contextOf(option.entry.place),
                  ]
                    .filter((part) => part !== "" && part !== "Home")
                    .join(" · ")}
                </span>
                {milesTo(option.entry.place)}
              </>
            ) : (
              <>
                {mark?.(option.place.kind ?? "place")}
                <span className="og-place-search__name">{option.place.name}</span>
                <span className="og-place-search__context">
                  <PlaceOpen place={option.place} after={contextOf(option.place) === "" ? "" : " · "} />
                  {contextOf(option.place)}
                </span>
                {milesTo(option.place)}
              </>
            )}
          </li>
        ))}
      </ul>
      {status === null ? null : (
        <p className="og-place-search__status" role="status" data-testid={`${prefix}-search-status`}>
          {status}
        </p>
      )}
      </div>
    </div>
  );
}

/**
 * Whether Enter should list the matches rather than open the first: more than
 * one place, and not exactly one whose name is what the rider typed.
 *
 * The state a rider adds to a town ("Jim Thorpe PA") is not part of the town's
 * name; without stripping it, the top suggestion never counted as a match and
 * Enter turned a town search into a list of nearby businesses. A comma already
 * separates the two in "Jim Thorpe, PA", a bare trailing state does not.
 */
export function wantsList(query: string, places: readonly PlaceMatch[]): boolean {
  if (places.length < 2) return false;
  const typed = withoutTrailingUsState((query.split(",")[0] ?? query).trim()).trim().toLowerCase();
  const exact = places.filter((place) => place.name.trim().toLowerCase() === typed);
  return exact.length !== 1;
}
