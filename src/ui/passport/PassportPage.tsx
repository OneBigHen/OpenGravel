"use client";

/**
 * Ride Passport: real places collected by riding past them. Stamps are matched
 * on this device from the rider's own recordings; the page only ever downloads
 * the list of places.
 */

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { AppBar } from "@/ui/nav/AppBar";
import { AppMenu } from "@/ui/nav/AppMenu";
import type { LibraryServicePort } from "@/application/library/library-service";
import { collectionLabel, PASSPORT_COLLECTIONS, type PassportCollectionId } from "@/application/passport/collections";
import { huntDocument, huntTour, type HuntStart, type HuntTour } from "@/application/passport/hunt";
import { placeDestinationDocument } from "@/application/passport/place-destination";
import { collectionProgress, nearestUnstamped } from "@/application/passport/progress";
import type { PassportPlace, PassportStamp, PassportTrace } from "@/application/passport/types";
import type { BikeConstraintSnapshot, Coordinate, RideDocument } from "@/domain/ride/types";
import { formatDistance } from "@/application/planner/measurements";
import { LAST_RIDE_START_LABEL } from "@/application/planner/planner-view-model";

import "./passport.css";
import { lastKnownPlace } from "./passport-data";
import { stampCount } from "./stamp-words";
import { usePassport } from "./usePassport";

const NEAREST_SHOWN = 10;

function stampDate(value: string): string {
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(new Date(value));
}

/** "A, B and C": the hunt's places in riding order. */
function inOrder(names: readonly string[]): string {
  return names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

/** Where a hunt is measured from and starts: the rider's Home, else where their last ride started. */
function huntStart(home: Coordinate | null, lastRide: Coordinate | null): (HuntStart & { readonly words: string }) | null {
  if (home !== null) return { coordinate: home, label: "Home", provenance: { type: "search", provider: "home", query: "Home" }, words: "From Home and back" };
  if (lastRide !== null) {
    return {
      coordinate: lastRide,
      label: LAST_RIDE_START_LABEL,
      provenance: { type: "derived", reason: "where the rider's last recorded ride started" },
      words: "From where your last ride started and back",
    };
  }
  return null;
}

/** The `planning` key while a collection's loop opens; a place's own key is its id. */
const huntKey = (id: PassportCollectionId): string => `hunt:${id}`;

interface Loaded {
  readonly places: readonly PassportPlace[];
  readonly stamps: readonly PassportStamp[];
  readonly traces: readonly PassportTrace[];
}

function CollectionRow({
  id,
  loaded,
  home,
  planning,
  onPlan,
  onHunt,
}: {
  readonly id: PassportCollectionId;
  readonly loaded: Loaded;
  readonly home: Coordinate | null;
  readonly planning: string | null;
  readonly onPlan: (place: PassportPlace) => void;
  readonly onHunt: (tour: HuntTour, start: HuntStart) => void;
}) {
  const [open, setOpen] = useState(false);
  const progress = useMemo(() => collectionProgress(loaded.places, loaded.stamps).find((row) => row.id === id)!, [loaded, id]);
  const origin = useMemo(() => lastKnownPlace(loaded.traces), [loaded.traces]);
  const stampByPlace = useMemo(() => new Map(loaded.stamps.map((stamp) => [stamp.placeId, stamp])), [loaded.stamps]);
  const rideName = useMemo(() => new Map(loaded.traces.map((trace) => [trace.rideId, trace.name ?? "A recorded ride"])), [loaded.traces]);
  const earned = useMemo(
    () => loaded.places
      .filter((place) => place.collection === id && stampByPlace.has(place.id))
      .sort((left, right) => stampByPlace.get(right.id)!.stampedAt.localeCompare(stampByPlace.get(left.id)!.stampedAt)),
    [loaded.places, id, stampByPlace],
  );
  const next = useMemo(
    () => origin === null ? [] : nearestUnstamped(loaded.places, loaded.stamps, id, origin, NEAREST_SHOWN),
    [loaded.places, loaded.stamps, id, origin],
  );
  const start = useMemo(() => huntStart(home, origin), [home, origin]);
  // Only worked out once the row is open: it tries every order of a few places.
  const tour = useMemo(
    () => !open || start === null ? null : huntTour(loaded.places, loaded.stamps, id, start.coordinate),
    [open, loaded.places, loaded.stamps, id, start],
  );
  const label = collectionLabel(id);
  const panel = `passport-${id}`;
  return (
    <li className="og-passport__collection">
      <button type="button" className="og-passport__row" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((value) => !value)}>
        <span className="og-passport__row-head">
          <span className="og-passport__row-name">{label}</span>
          <span className="og-passport__row-count">{progress.stamped} of {progress.total}</span>
        </span>
        <progress className="og-passport__bar" value={progress.stamped} max={Math.max(progress.total, 1)} aria-label={`${label}: ${progress.stamped} of ${progress.total} stamped`} />
      </button>
      {open ? (
        <div id={panel} className="og-passport__panel">
          {earned.length === 0 ? <p className="og-passport__note">No stamps here yet.</p> : (
            <ul className="og-passport__places" aria-label={`${label} you have stamped`}>
              {earned.map((place) => {
                const stamp = stampByPlace.get(place.id)!;
                return (
                  <li key={place.id} className="og-passport__place">
                    <span className="og-passport__place-name">{place.name}</span>
                    <span className="og-passport__place-meta">{stampDate(stamp.stampedAt)} · {rideName.get(stamp.rideId) ?? "A recorded ride"}</span>
                  </li>
                );
              })}
            </ul>
          )}
          <h3 className="og-passport__subhead">Closest to find</h3>
          {tour === null || start === null ? null : (
            <>
              <button type="button" className="og-primary og-passport__plan" data-testid="passport-hunt" aria-describedby={`${panel}-hunt`} disabled={planning !== null} onClick={() => onHunt(tour, start)}>
                {planning === huntKey(id) ? "Opening the planner…" : `Plan a loop through all ${tour.places.length}`}
              </button>
              <p id={`${panel}-hunt`} className="og-passport__note" data-testid="passport-hunt-line">
                {`All within ${tour.withinMiles} mi, in this order: ${inOrder(tour.places.map((place) => place.name))}. ${start.words}.`}
              </p>
            </>
          )}
          {origin === null ? <p className="og-passport__note">Your closest places show up after your first recorded ride.</p> : next.length === 0 ? <p className="og-passport__note">You have every one of these.</p> : (
            <ul className="og-passport__places" aria-label={`${label} still to find`}>
              {next.map(({ place, meters }) => (
                <li key={place.id} className="og-passport__place og-passport__place--todo">
                  <span className="og-passport__place-name">{place.name}</span>
                  <span className="og-passport__place-meta">{formatDistance(meters)} from your last ride</span>
                  <button type="button" className="og-secondary og-passport__plan" disabled={planning !== null} onClick={() => onPlan(place)}>
                    {planning === place.id ? "Opening the planner…" : `Plan a ride there`}
                    <span className="og-visually-hidden"> to {place.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </li>
  );
}

export function PassportPage({ library, readBike, readHome }: {
  readonly library: LibraryServicePort;
  /** The rider's active bike, read when a ride is opened (the composition root owns storage). */
  readonly readBike?: () => BikeConstraintSnapshot | undefined;
  /** The rider's saved Home, where a hunt loop starts when there is one. */
  readonly readHome?: () => Coordinate | null;
}) {
  const router = useRouter();
  const { state, reload } = usePassport(library);
  const [planning, setPlanning] = useState<string | null>(null);
  const [planFailed, setPlanFailed] = useState(false);
  const [home] = useState<Coordinate | null>(() => readHome?.() ?? null);

  /** Saves `build`'s ride as the planner's next ride and opens the planner on it. */
  async function openInPlanner(key: string, title: string, build: (bike: BikeConstraintSnapshot | undefined) => RideDocument): Promise<void> {
    setPlanning(key);
    setPlanFailed(false);
    try {
      const document = build(readBike?.());
      await library.createDerivative("ride", key, document, { title });
      router.push("/");
    } catch {
      setPlanFailed(true);
      setPlanning(null);
    }
  }

  const plan = (place: PassportPlace): Promise<void> =>
    openInPlanner(place.id, place.name, (bike) => placeDestinationDocument(place, bike === undefined ? {} : { bike }));

  const hunt = (tour: HuntTour, start: HuntStart): Promise<void> => {
    const title = `${collectionLabel(tour.collection)} loop`;
    return openInPlanner(huntKey(tour.collection), title, (bike) => huntDocument(tour, title, { start, ...(bike === undefined ? {} : { bike }) }));
  };

  const ready = state.status === "ready" ? state.snapshot : null;
  const noRides = ready !== null && ready.traces.length === 0;

  return (
    <main id="main" className="og-library og-rides og-passport">
      <AppBar current="/rides" />
      <header className="og-library__header og-rides__header">
        <Link href="/rides" className="og-rides__back" aria-label="Back to your Library">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>
          Library
        </Link>
        <div>
          <h1>Ride Passport</h1>
          <p className="og-library__intro" data-testid="passport-total">
            {ready === null ? "Real places, stamped when you ride past them." : stampCount(ready.stamps.length)}
          </p>
        </div>
        <AppMenu className="og-page-menu" />
      </header>

      {state.status === "loading" ? (
        <section className="og-library__state og-library__state--notice" role="status">
          <h2>Opening your passport</h2>
          <p>Matching your rides to the places.</p>
        </section>
      ) : null}

      {state.status === "places-unavailable" ? (
        <section className="og-library__state og-library__state--notice" role="alert">
          <h2>Passport places unavailable</h2>
          <p>The list of places did not load. Your rides are safe on this phone.</p>
          <button type="button" className="og-secondary" onClick={reload}>Try again</button>
        </section>
      ) : null}

      {state.status === "rides-unavailable" ? (
        <section className="og-library__state og-library__state--notice" role="alert">
          <h2>Could not read your rides</h2>
          <p>Your stamps come from the rides saved on this phone, and they could not be opened just now.</p>
          <button type="button" className="og-secondary" onClick={reload}>Try again</button>
        </section>
      ) : null}

      {noRides ? (
        <section className="og-library__empty og-rides__empty og-passport__empty">
          <h2>Collect places by riding</h2>
          <p className="og-library__empty-hint">
            Record a ride; every covered bridge, waterfall and overlook you pass is stamped here. Nothing leaves your phone.
          </p>
          <Link className="og-primary" href="/">Plan a ride</Link>
        </section>
      ) : null}

      {ready !== null ? (
        <>
          {planFailed ? <p className="og-library__reason" role="alert">Could not open the planner. Try again.</p> : null}
          <ul className="og-passport__collections" aria-label="Collections">
            {PASSPORT_COLLECTIONS.map((rule) => (
              <CollectionRow key={rule.id} id={rule.id} loaded={ready} planning={planning} home={home} onPlan={(place) => void plan(place)} onHunt={(tour, start) => void hunt(tour, start)} />
            ))}
          </ul>
          <p className="og-passport__credit">Places from OpenStreetMap contributors.</p>
        </>
      ) : null}
    </main>
  );
}
