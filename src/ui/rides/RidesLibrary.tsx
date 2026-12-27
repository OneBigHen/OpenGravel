"use client";

import { RideCreditLine } from "@/ui/credit/RideCreditLine";
import type { RidePackService } from "@/application/offline/ride-pack";
import { KeepForNoSignal } from "@/ui/offline/KeepForNoSignal";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";

import { AppBar } from "@/ui/nav/AppBar";
import { LibraryTabs, RowMiles } from "@/ui/next/LibraryTabs";
import { clockLength } from "@/ui/next/ride-numbers";
import { riddenAt, riddenMonths, riddenTotals, type RiddenTotals } from "@/application/library/ridden-months";
import { useUiLayout } from "@/ui/stores/ui-layout";
import { AppMenu } from "@/ui/nav/AppMenu";
import { useResolvedTheme } from "@/ui/appearance/use-appearance";
import {
  type LibraryServicePort,
  type RideSummary,
  RideLineUnavailableError,
} from "@/application/library/library-service";
import { DRAFT_DIRTY_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import {
  buildPlannedRouteGpx,
  buildPlannedTrackGpx,
  buildTrackGpx,
  downloadExport,
  exportFilename,
  originalFileBytes,
  type ExportMode,
  type ExportTrack,
} from "@/application/export/gpx-export";
import type { ImportServicePort } from "@/application/import/import-service";
import { ImportPanel } from "./../import/ImportPanel";
import { SavedRideGroupShare } from "./SavedRideGroupShare";
import { formatDistance, formatDuration } from "@/application/planner/measurements";
import { RecordedTrackThumbnail } from "./RecordedTrackThumbnail";
import { staticPointsMapUrl, staticRouteMapUrl } from "@/application/map/static-map";
import type { RoadProgressReader } from "@/application/roads/explorable-roads";
import { RecordedRoadProgress, type RecordedRoadProgressState } from "./RecordedRoadProgress";
import { RideRowMenu } from "./RideRowMenu";
import { emitTelemetry } from "@/ui/telemetry/emit-telemetry";
import { approachLabel, distanceToRideStartMeters } from "@/application/ride-session/approach-request";
import { useRiderOrigin } from "@/ui/hooks/use-rider-origin";
import type { ApproachStyle } from "@/application/ride-session/approach-style";
import { useOpenSavedRide } from "@/ui/planner/hooks/useOpenCuratedRide";
import type { GeometryStore } from "@/application/geometry/geometry-store";
import type { BestMiles } from "@/application/ride-metrics/best-miles";
import type { MilesPort } from "@/ui/ride/BestMiles";
import { RideCard } from "@/ui/ride/RideCard";
import { RideFactLine, type RideLineFact } from "@/ui/ride/RideFactLine";
import { buildStoredRideCard } from "@/application/ride-metrics/ride-card";
import { RideNewStamps } from "@/ui/passport/RideNewStamps";
import { usePassport } from "@/ui/passport/usePassport";
import "@/ui/passport/passport.css";

const NO_EXPORT_CAPABILITIES = {
  plannedRoute: false,
  track: false,
  original: false,
  recordedRide: false,
} as const;

type RideSegment = "planned" | "recorded";

/** How long a deleted ride can be brought back before it is gone. */
const UNDO_DELETE_MS = 8000;

/** The day a ride last changed, in the rider's own words. */
function formatRideDate(value: string, now = new Date()): string {
  const date = new Date(value);
  if (date.toDateString() === now.toDateString()) return "Today";
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
}

/** "1:05" / "42:00": a recorded ride's moving or elapsed time. */
function formatRideTime(seconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const remainder = totalSeconds % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${minutes}:${String(remainder).padStart(2, "0")}`;
}

const PROVENANCE_LABELS: Readonly<Record<RideSummary["provenanceType"], string>> = {
  new: "Planned",
  import: "From a file",
  "recreated-from-track": "Rebuilt from a recording",
  recorded: "Recorded",
  catalog: "From Explore",
  derived: "Opened from My rides",
  shared: "Shared with you",
};

/** Where the ride came from, in words; internal ids stay out (RS-14). */
function sourceText(ride: RideSummary): string {
  const origin = PROVENANCE_LABELS[ride.provenanceType];
  return ride.sourceLabel === null || ride.sourceLabel === undefined ? origin : `${origin} · Source: ${ride.sourceLabel}`;
}

function isDraftDirty(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DRAFT_DIRTY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function originalExtension(filename: string | null, mime: string | null): string {
  const fromFilename = filename?.match(/\.([a-z0-9]{1,12})$/i)?.[1];
  if (fromFilename !== undefined) return fromFilename;
  if (mime === "application/vnd.google-earth.kmz" || mime === "application/zip") return "kmz";
  if (mime === "application/vnd.google-earth.kml+xml") return "kml";
  return "gpx";
}

/** The ride on a real map: its line when stored, else its pinned points. */
function rideMapUrl(ride: RideSummary, token: string | undefined, night: boolean): string | null {
  if (token === undefined || ride.mapPreview === undefined) return null;
  // The saved ride is the chosen route, so its line wears the route colour
  // token (plum Day, light plum Night), never the catalog's ember.
  const size = { token, width: 400, height: 225, night, color: night ? "b48ae0" : "7b4fa0" };
  return ride.mapPreview.line.length >= 2
    ? staticRouteMapUrl(ride.mapPreview.line, size)
    : staticPointsMapUrl(ride.mapPreview.pins, size);
}

/** A map image when a token exists, else the ride's own line drawn in the browser. */
function RideThumbnail({ ride, token, night }: { readonly ride: RideSummary; readonly token: string | undefined; readonly night: boolean }) {
  const mapUrl = rideMapUrl(ride, token, night);
  // No signal, no map image: the ride's own line stands in for a broken picture.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (mapUrl !== null && mapUrl !== failedUrl) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a remote static map; next/image would proxy it.
      <img
        className="og-rides__thumb-image"
        src={mapUrl}
        alt={`${ride.title} on a map`}
        onError={() => setFailedUrl(mapUrl)}
        loading="lazy"
        decoding="async"
        width={400}
        height={225}
      />
    );
  }
  const coordinates = ride.recordedTrack?.previewGeometry.length
    ? ride.recordedTrack.previewGeometry
    : ride.mapPreview?.line ?? [];
  if (coordinates.length >= 2) {
    return <RecordedTrackThumbnail coordinates={coordinates} title={ride.title} />;
  }
  return (
    <span className="og-rides__thumb-empty" aria-hidden="true">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d="M9 20 3 17V4l6 3 6-3 6 3v13l-6-3-6 3Z" />
        <path d="M9 7v13M15 4v13" />
      </svg>
    </span>
  );
}

function rideMeters(ride: RideSummary): number | null {
  const meters = ride.recordedTrack?.summary.distanceMeters ?? ride.distanceMeters;
  return meters !== null && meters > 0 ? meters : null;
}

/** Distance and time are the lead facts, as in Explore; the date follows. */
function rideMeta(ride: RideSummary): readonly RideLineFact[] {
  const facts: string[] = [];
  if (ride.recordedTrack !== undefined) {
    facts.push(
      formatDistance(ride.recordedTrack.summary.distanceMeters),
      `${formatRideTime(ride.recordedTrack.summary.movingSeconds)} moving`,
      `${formatRideTime(ride.recordedTrack.summary.elapsedSeconds)} total`,
    );
  } else {
    if (ride.distanceMeters !== null) facts.push(formatDistance(ride.distanceMeters));
    if (ride.durationSeconds !== null) facts.push(formatDuration(ride.durationSeconds));
    if (ride.miles === true) facts.push("A road to ride again");
  }
  facts.push(formatRideDate(ride.updatedAt));
  return facts.map((text) => ({ text }));
}

/** A ridden ride in its month's list: "2:33 h · Thu 24". Its miles stand beside it, its month above. */
function riddenMeta(ride: RideSummary, now: Date): readonly RideLineFact[] {
  const at = riddenAt(ride);
  const day = at.toDateString() === now.toDateString() ? "Today"
    : `${new Intl.DateTimeFormat(undefined, { weekday: "short" }).format(at)} ${at.getDate()}`;
  const time = clockLength(ride.recordedTrack?.summary.movingSeconds ?? 0);
  return [{ text: `${time.value} ${time.unit}` }, { text: day }];
}

/** "Ride to the start · 40 mi" for a saved or imported ride that starts away from the rider. */
function rideToStartLabel(ride: RideSummary, origin: readonly [number, number] | undefined): string | null {
  if (origin === undefined || ride.recordedTrack !== undefined || ride.miles === true) return null;
  const start = ride.mapPreview?.line[0] ?? ride.mapPreview?.pins[0];
  if (start === undefined) return null;
  return approachLabel(distanceToRideStartMeters({ lon: origin[0], lat: origin[1] }, start));
}

/** What this year adds up to, over the list it is the sum of. */
function RiddenYear({ year, totals }: { readonly year: number; readonly totals: RiddenTotals }) {
  const [miles, unit] = formatDistance(totals.meters).split(" ");
  const time = clockLength(totals.movingSeconds);
  return (
    <p className="og-ridden-year" data-testid="ridden-year">
      <span>{year}</span>
      <span><b>{miles}</b> {unit}</span>
      <span><b>{totals.rides}</b> rides</span>
      <span><b>{time.value}</b> {time.unit}</span>
    </p>
  );
}

export interface RidesLibraryProps {
  readonly service: LibraryServicePort;
  readonly onOpen?: (ride: RideSummary) => Promise<void> | void;
  readonly importService?: ImportServicePort;
  /** A public Mapbox token: each ride is then shown on a real map image. */
  readonly mapboxToken?: string;
  /** Local-only reader, invoked when a recorded ride's details are expanded. */
  readonly roadProgressReader?: RoadProgressReader;
  /** Where a ride's own line is handed to the planner from (R3-1). */
  readonly geometryStore?: GeometryStore;
  /** What a ridden ride's best miles can be used for. */
  readonly milesFor?: (rideId: RideSummary["rideId"], found: BestMiles | null | undefined) => MilesPort;
  /** The rider's unit system, so every distance on a card reads in it. */
  readonly units?: "imperial" | "metric";
  /** Keeps a saved ride for no signal (R3-7); absent, no switch is shown. */
  readonly ridePacks?: RidePackService;
  /** The ways to a far start the rider's bike may take (#533). */
  readonly bikeWays?: () => readonly ApproachStyle[];
}

interface RoadProgressCache {
  readonly reader: RoadProgressReader | undefined;
  readonly entries: Readonly<Record<string, RecordedRoadProgressState>>;
}

export function RidesLibrary({ service: library, onOpen, importService, mapboxToken, roadProgressReader, geometryStore, milesFor, units = "imperial", ridePacks, bikeWays }: RidesLibraryProps) {
  // Saved means exact (R3-1): a ride opens on its own kept line, not a new plan.
  const openSavedRide = useOpenSavedRide({ libraryService: library, geometryStore, bikeWays });
  const searchParams = useSearchParams();
  // `/rides?tab=ridden` is where a finished ride lands (R3-2): the tab the
  // rider asked for wins over the usual "whichever segment has rides" guess.
  const askedTab: RideSegment | null = searchParams?.get("tab") === "ridden" ? "recorded" : searchParams?.get("tab") === "saved" ? "planned" : null;
  const next = useUiLayout() === "next";
  const night = useResolvedTheme() === "night";
  const [openedAt] = useState(() => new Date());
  const [rides, setRides] = useState<readonly RideSummary[]>([]);
  const [segment, setSegment] = useState<RideSegment>(askedTab ?? "planned");
  const [search, setSearch] = useState("");
  const { origin: riderOrigin } = useRiderOrigin();
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");
  const [error, setError] = useState<string | null>(null);
  const [titles, setTitles] = useState<Record<string, string>>({});
  const [renaming, setRenaming] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [sharing, setSharing] = useState<string | null>(null);
  const [roadProgressCache, setRoadProgressCache] = useState<RoadProgressCache>(() => ({
    reader: roadProgressReader,
    entries: {},
  }));
  const roadProgress = roadProgressCache.reader === roadProgressReader ? roadProgressCache.entries : {};
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState<{ readonly rideId: string; readonly why: string } | null>(null);
  const [pendingOpen, setPendingOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // A deleted ride stays recoverable for a few seconds (RS-09): it leaves the
  // list at once and is removed from the library when the undo window closes.
  const [removed, setRemoved] = useState<RideSummary | null>(null);
  const removal = useRef<{ ride: RideSummary; timer: ReturnType<typeof setTimeout> } | null>(null);
  const expandedRef = useRef<ReadonlySet<string>>(new Set());
  // The passport reads only once a ridden ride's details are opened.
  const wantsStamps = rides.some((ride) => ride.recordedTrack !== undefined && expanded.has(ride.rideId));
  // Keyed on the recorded rides listed, so a ride added or deleted here re-reads the stamps.
  const recordedKey = rides.filter((ride) => ride.recordedTrack !== undefined).map((ride) => ride.rideId).join(",");
  const passport = usePassport(library, wantsStamps, recordedKey).state;
  const roadProgressRequests = useRef(new Map<string, { readonly controller: AbortController }>());
  // Until the rider picks a segment, the first non-empty load picks the one
  // that actually has rides, so a recorded-only library never opens empty.
  const segmentChosen = useRef(askedTab !== null);
  // The one ridden ride whose card is open under its row.
  const [cardRide, setCardRide] = useState<RideSummary["rideId"] | null>(null);
  const cardFound = rides.find((ride) => ride.rideId === cardRide)?.recordedTrack?.recap?.best;
  const cardMiles = useMemo(() => (milesFor === undefined || cardRide === null ? undefined : { ...milesFor(cardRide, cardFound), wouldReplace: isDraftDirty }), [milesFor, cardRide, cardFound]);
  // Closing the recap hands focus back to the Recap button that opened it.
  const recapOpener = useRef<HTMLButtonElement | null>(null);
  const closeCard = (): void => {
    setCardRide(null);
    requestAnimationFrame(() => recapOpener.current?.focus());
  };
  // A file picked from the page's one import control, handed to the import flow.
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const importFileInput = useRef<HTMLInputElement | null>(null);

  function cancelRoadProgress(rideId: RideSummary["rideId"]): void {
    roadProgressRequests.current.get(rideId)?.controller.abort();
    roadProgressRequests.current.delete(rideId);
    setRoadProgressCache((current) => {
      if (current.reader !== roadProgressReader || current.entries[rideId] === undefined) return current;
      const entries = { ...current.entries };
      delete entries[rideId];
      return { reader: current.reader, entries };
    });
  }

  async function readRoadProgress(rideId: RideSummary["rideId"]): Promise<void> {
    const reader = roadProgressReader;
    if (reader === undefined) return;
    const controller = new AbortController();
    const request = { controller };
    roadProgressRequests.current.set(rideId, request);
    setRoadProgressCache((current) => ({
      reader,
      entries: {
        ...(current.reader === reader ? current.entries : {}),
        [rideId]: { status: "loading" },
      },
    }));
    try {
      const projection = await reader.read(rideId, controller.signal);
      if (roadProgressRequests.current.get(rideId) !== request || !expandedRef.current.has(rideId)) return;
      roadProgressRequests.current.delete(rideId);
      setRoadProgressCache((current) => current.reader === reader
        ? { reader, entries: { ...current.entries, [rideId]: { status: "ready", projection } } }
        : current);
    } catch {
      if (roadProgressRequests.current.get(rideId) !== request || controller.signal.aborted || !expandedRef.current.has(rideId)) return;
      roadProgressRequests.current.delete(rideId);
      setRoadProgressCache((current) => current.reader === reader
        ? { reader, entries: { ...current.entries, [rideId]: { status: "error", message: "unavailable" } } }
        : current);
    }
  }

  useEffect(() => {
    const requests = roadProgressRequests.current;
    return () => {
      for (const request of requests.values()) request.controller.abort();
      requests.clear();
    };
  }, [roadProgressReader]);

  function toggleDetails(ride: RideSummary): void {
    const opening = !expandedRef.current.has(ride.rideId);
    const next = new Set(expandedRef.current);
    if (opening) next.add(ride.rideId);
    else next.delete(ride.rideId);
    expandedRef.current = next;
    setExpanded(next);
    if (!opening) cancelRoadProgress(ride.rideId);
    if (opening && ride.recordedTrack !== undefined && roadProgressReader !== undefined && roadProgress[ride.rideId] === undefined) {
      void readRoadProgress(ride.rideId);
    }
  }

  async function exportRide(ride: RideSummary, mode: ExportMode): Promise<void> {
    if (library.loadExportSource === undefined) throw new Error("Export is not available for this ride.");
    const source = await library.loadExportSource(ride.rideId);
    let bytes: Uint8Array;
    if (mode === "planned-route" || mode === "planned-track") {
      if (source.plannedRoute === null) throw new Error("This ride has no saved route line to export.");
      const planned = {
        ...source.plannedRoute,
        title: source.title,
        createdTime: ride.miles === true ? null : source.createdTime,
        ...(source.credit === undefined ? {} : { credit: source.credit }),
      };
      bytes = new TextEncoder().encode(
        mode === "planned-route" ? buildPlannedRouteGpx(planned) : buildPlannedTrackGpx(planned),
      );
    } else if (mode === "track") {
      const tracks: ExportTrack[] = source.tracks.map((track) => ({
        name: track.name,
        segments: track.segments.map((segment) => {
          const coordinates = source.trackGeometry[segment.geometryRef];
          if (coordinates === undefined) throw new Error("An imported track segment is unavailable.");
          return { coordinates, timestamps: segment.timestamps, elevation: segment.elevation };
        }),
      }));
      bytes = new TextEncoder().encode(buildTrackGpx({
        title: source.title,
        tracks,
        waypoints: source.waypoints,
        createdTime: source.createdTime,
        ...(source.credit === undefined ? {} : { credit: source.credit }),
      }));
    } else if (mode === "original") {
      if (source.originalBytes === null) throw new Error("The original file is not available.");
      bytes = originalFileBytes(source.originalBytes);
    } else {
      if (source.recordedTrack === null) throw new Error("The recorded track is not available.");
      bytes = new TextEncoder().encode(buildTrackGpx({
        title: source.title,
        createdTime: source.createdTime,
        ...(source.credit === undefined ? {} : { credit: source.credit }),
        tracks: [{
          name: source.title,
          segments: [{
            coordinates: source.recordedTrack.coordinates,
            timestamps: source.recordedTrack.timestamps,
          }],
        }],
      }));
    }
    const filename = exportFilename(
      source.title,
      mode,
      mode === "original" ? { extension: originalExtension(source.originalFilename, source.originalMime) } : undefined,
    );
    const outcome = await downloadExport(bytes, filename, undefined, mode === "original" ? (source.originalMime ?? undefined) : undefined);
    if (outcome !== "cancelled") emitTelemetry("export_completed");
  }

  const load = async (): Promise<void> => {
    setStatus("loading");
    setError(null);
    try {
      const next = await library.listRides({});
      setRides(next);
      if (!segmentChosen.current && next.length > 0) {
        segmentChosen.current = true;
        setSegment(next.some((ride) => ride.type !== "recorded") ? "planned" : "recorded");
      }
      setTitles((current) => {
        const merged: Record<string, string> = { ...current };
        for (const ride of next) merged[ride.rideId] = current[ride.rideId] ?? ride.title;
        return merged;
      });
      setStatus("ready");
    } catch {
      setStatus("error");
      setError("Could not load your rides. Try again.");
    }
  };

  useEffect(() => {
    void Promise.resolve().then(() => load());
    // `library` is the intentionally complete identity of this load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [library]);

  // One stable bound reader: the share form auto-loads once it is opened.
  const loadExportSource = useMemo(
    () => library.loadExportSource?.bind(library),
    [library],
  );

  const activeRides = useMemo(
    () => rides.filter((ride) => ride.rideId !== removed?.rideId),
    [rides, removed],
  );

  // Two segments, each newest first. A ride recorded on the road belongs under
  // Recorded; every plan, import and copy belongs under Planned.
  const segmentRides = useMemo(
    () => activeRides
      .filter((ride) => (segment === "recorded" ? ride.type === "recorded" : ride.type !== "recorded"))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
    [activeRides, segment],
  );

  const visibleRides = useMemo(() => {
    const term = search.trim().toLowerCase();
    return term === "" ? segmentRides : segmentRides.filter((ride) => ride.title.toLowerCase().includes(term));
  }, [segmentRides, search]);

  // The new look's Ridden list is read by month, as a rider remembers a ride.
  const byMonth = next && segment === "recorded";
  const rideGroups = useMemo(
    () => byMonth ? riddenMonths(visibleRides, openedAt) : [{ key: "all", label: null, totals: riddenTotals([]), rides: visibleRides }],
    [byMonth, visibleRides, openedAt],
  );
  const yearTotals = useMemo(
    () => riddenTotals(segmentRides.filter((ride) => ride.recordedTrack !== undefined && riddenAt(ride).getFullYear() === openedAt.getFullYear())),
    [segmentRides, openedAt],
  );

  async function rename(ride: RideSummary): Promise<void> {
    const title = titles[ride.rideId]?.trim() ?? "";
    if (title.length === 0) return;
    setBusy(ride.rideId);
    try {
      await library.renameRide(ride.rideId, title);
      setRenaming(null);
      await load();
    } catch {
      setError("Could not rename this ride.");
    } finally {
      setBusy(null);
    }
  }

  function startRename(ride: RideSummary): void {
    setTitles((current) => ({ ...current, [ride.rideId]: current[ride.rideId] ?? ride.title }));
    setPendingOpen(null);
    setPendingDelete(null);
    setRenaming(ride.rideId);
  }

  function cancelRename(ride: RideSummary): void {
    setTitles((current) => ({ ...current, [ride.rideId]: ride.title }));
    setRenaming(null);
  }

  async function commitRemoval(): Promise<void> {
    const current = removal.current;
    if (current === null) return;
    removal.current = null;
    clearTimeout(current.timer);
    cancelRoadProgress(current.ride.rideId);
    setRemoved(null);
    try {
      await library.deleteRide(current.ride.rideId);
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : "Could not delete this ride.");
    }
    await load();
  }

  async function deleteRide(ride: RideSummary): Promise<void> {
    await commitRemoval();
    const nextExpanded = new Set(expandedRef.current);
    nextExpanded.delete(ride.rideId);
    expandedRef.current = nextExpanded;
    setExpanded(nextExpanded);
    cancelRoadProgress(ride.rideId);
    setPendingDelete(null);
    if (sharing === ride.rideId) setSharing(null);
    removal.current = { ride, timer: setTimeout(() => void commitRemoval(), UNDO_DELETE_MS) };
    setRemoved(ride);
  }

  function undoDelete(): void {
    const current = removal.current;
    if (current === null) return;
    clearTimeout(current.timer);
    removal.current = null;
    setRemoved(null);
  }

  // Leaving the page ends the undo window: the delete the rider confirmed happens.
  useEffect(() => () => {
    const current = removal.current;
    if (current === null) return;
    clearTimeout(current.timer);
    removal.current = null;
    void library.deleteRide(current.ride.rideId).catch(() => undefined);
  }, [library]);

  /** Open the ride and let the ride screen plan the way from here to its start. */
  async function rideToStart(ride: RideSummary): Promise<void> {
    setOpenFailed(null);
    setBusy(ride.rideId);
    try {
      await openSavedRide(ride.rideId, { approach: true });
    } catch (error) {
      setOpenFailed({ rideId: ride.rideId, why: error instanceof RideLineUnavailableError ? error.message : "Could not open this ride. Try again." });
    } finally {
      setBusy(null);
    }
  }

  async function openRide(ride: RideSummary, again = false): Promise<void> {
    // A ridden ride opens as the same card the ride ended with, right here:
    // only "Ride again" puts its line back on the map, as a new ride.
    if (ride.recordedTrack !== undefined && !again) {
      setCardRide((current) => (current === ride.rideId ? null : ride.rideId));
      return;
    }
    if (isDraftDirty() && pendingOpen !== ride.rideId) {
      setPendingOpen(ride.rideId);
      return;
    }
    setOpenFailed(null);
    setBusy(ride.rideId);
    try {
      if (onOpen !== undefined) {
        await onOpen(ride);
      } else {
        await openSavedRide(ride.rideId);
      }
      setPendingOpen(null);
    } catch (error) {
      setOpenFailed({ rideId: ride.rideId, why: error instanceof RideLineUnavailableError ? error.message : "Could not open this ride. Try again." });
    } finally {
      setBusy(null);
    }
  }

  const libraryIsEmpty = status === "ready" && activeRides.length === 0;
  const segmentIsEmpty = status === "ready" && !libraryIsEmpty && segmentRides.length === 0;
  // A short segment needs no search box; a long one earns it.
  const showSearch = status === "ready" && !libraryIsEmpty && (segmentRides.length > 8 || search !== "");

  const importButton = (
    <button type="button" className="og-secondary og-rides__import" onClick={() => importFileInput.current?.click()}>
      Import GPX
    </button>
  );

  const rideRow = (ride: RideSummary): ReactNode => {
    const title = titles[ride.rideId] ?? ride.title;
    const emptyTitle = title.trim().length === 0;
    const isExpanded = expanded.has(ride.rideId);
    const isPendingDelete = pendingDelete === ride.rideId;
    const isPendingOpen = pendingOpen === ride.rideId;
    const isRenaming = renaming === ride.rideId;
    const isSharing = sharing === ride.rideId;
    const canShare = loadExportSource !== undefined &&
      (ride.exportCapabilities?.track === true || ride.exportCapabilities?.recordedRide === true);
    return (
      <li key={ride.rideId} className="og-library__row og-rides__row">
        {isRenaming ? (
          <form
            className="og-rides__rename"
            onSubmit={(event) => {
              event.preventDefault();
              void rename(ride);
            }}
          >
            <label className="og-rides__rename-field">
              <span>Name</span>
              <input
                aria-label={`Rename ${ride.title}`}
                value={title}
                autoFocus
                onChange={(event) =>
                  setTitles((current) => ({ ...current, [ride.rideId]: event.target.value }))
                }
                onKeyDown={(event) => {
                  if (event.key === "Escape") {
                    event.preventDefault();
                    cancelRename(ride);
                  }
                }}
              />
            </label>
            {emptyTitle ? <p className="og-library__reason">A title is required.</p> : null}
            <div className="og-rides__rename-actions">
              <button type="submit" className="og-primary" disabled={emptyTitle || busy === ride.rideId}>
                Save
              </button>
              <button type="button" className="og-secondary" onClick={() => cancelRename(ride)}>
                Cancel
              </button>
            </div>
          </form>
        ) : (
          <div className="og-rides__row-body">
            <button
              type="button"
              className="og-rides__row-open"
              aria-label={`Open ${title}`}
              aria-describedby={next ? `ride-miles-${ride.rideId} ride-meta-${ride.rideId}` : `ride-meta-${ride.rideId}`}
              disabled={busy === ride.rideId}
              onClick={() => void openRide(ride)}
            >
              <span className="og-rides__thumb">
                <RideThumbnail ride={ride} token={mapboxToken} night={night} />
              </span>
              <span className="og-rides__row-text">
                <span className="og-rides__row-title">{title.trim().length === 0 ? "Untitled ride" : title}</span>
                <RideFactLine
                  id={`ride-meta-${ride.rideId}`}
                  className="og-rides__meta"
                  testId={ride.recordedTrack === undefined ? `ride-facts-${ride.rideId}` : "recorded-ride-summary"}
                  facts={byMonth && ride.recordedTrack !== undefined ? riddenMeta(ride, openedAt) : next && rideMeters(ride) !== null ? rideMeta(ride).slice(1) : rideMeta(ride)}
                />
              </span>
              {next ? <RowMiles meters={rideMeters(ride)} id={`ride-miles-${ride.rideId}`} /> : null}
            </button>
            <RideRowMenu
              title={title}
              capabilities={ride.exportCapabilities ?? NO_EXPORT_CAPABILITIES}
              canShare={canShare}
              detailsExpanded={isExpanded}
              onToggleDetails={() => toggleDetails(ride)}
              onRename={() => startRename(ride)}
              onExport={(mode) => exportRide(ride, mode)}
              onShare={() => {
                setPendingOpen(null);
                setPendingDelete(null);
                setSharing(ride.rideId);
              }}
              onDelete={() => {
                setPendingOpen(null);
                setSharing(null);
                setPendingDelete(ride.rideId);
              }}
            />
          </div>
        )}

        {(() => {
          const label = rideToStartLabel(ride, riderOrigin);
          return label === null || isRenaming ? null : (
            <button
              type="button"
              className="og-secondary og-rides__to-start"
              data-testid={`ride-to-start-${ride.rideId}`}
              disabled={busy === ride.rideId}
              onClick={() => void rideToStart(ride)}
            >
              {busy === ride.rideId ? "Finding the way to the start…" : label}
            </button>
          );
        })()}

        {openFailed?.rideId === ride.rideId ? (
          <p className="og-library__reason" role="alert">{openFailed.why}</p>
        ) : null}

        {isPendingOpen ? (
          <div className="og-rides__confirm" role="status">
            <p>This takes the place of the ride on your map, which is not saved.</p>
            <div className="og-rides__confirm-actions">
              <button type="button" className="og-primary" onClick={() => void openRide(ride, true)}>
                Confirm open
              </button>
              <button type="button" className="og-secondary" onClick={() => setPendingOpen(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        {isPendingDelete ? (
          <div className="og-rides__confirm" role="alert">
            <p>Delete “{title}”?</p>
            <div className="og-rides__confirm-actions">
              <button
                type="button"
                className="og-secondary og-library__delete"
                aria-label={`Confirm delete ${title}`}
                disabled={busy === ride.rideId}
                onClick={() => void deleteRide(ride)}
              >
                Delete ride
              </button>
              <button type="button" className="og-secondary" onClick={() => setPendingDelete(null)}>
                Cancel
              </button>
            </div>
          </div>
        ) : null}

        {isExpanded ? (
          <div className="og-library__details">
            <p>{sourceText(ride)}</p>
            <RideCreditLine credit={ride.credit} />
            <p>Saved {formatRideDate(ride.savedAt)}</p>
            {ride.recordedTrack === undefined ? null : <RideNewStamps state={passport} rideId={ride.rideId} />}
            {/* R3-7: "offline" is said only by the switch, and only when every tile is kept. */}
            {ridePacks === undefined || ride.recordedTrack !== undefined || ride.exportCapabilities?.plannedRoute !== true ? null : (
              <KeepForNoSignal rideId={ride.rideId} service={ridePacks} />
            )}
            {ride.recordedTrack === undefined || roadProgressReader === undefined || roadProgress[ride.rideId] === undefined
              ? null
              : <RecordedRoadProgress state={roadProgress[ride.rideId]!} />}
            {(ride.importNotes ?? []).length === 0 ? null : (
              <ul aria-label={`Import notes for ${ride.title}`}>
                {(ride.importNotes ?? []).map((note) => <li key={note}>{note}</li>)}
              </ul>
            )}
          </div>
        ) : null}

        {ride.miles !== true || isRenaming ? null : (
          <button className="og-rides__again" type="button" data-testid={`ride-around-${ride.rideId}`}
            aria-label={`Build a ride around ${title}`} disabled={busy === ride.rideId} onClick={() => void openRide(ride, true)}>
            {busy === ride.rideId ? "Opening…" : "Build a ride around it"}
          </button>
        )}
        {/* On the new look the row itself opens the recap, so its button is the thing the recap cannot do. */}
        {ride.recordedTrack && !isRenaming && next ? (
          <button className="og-rides__again" type="button" data-testid={`ride-again-${ride.rideId}`}
            aria-label={`Ride ${title} again`} disabled={busy === ride.rideId} onClick={() => void openRide(ride, true)}>
            {busy === ride.rideId ? "Opening…" : "Ride again"}
          </button>
        ) : null}
        {ride.recordedTrack && !isRenaming && !next && (
          <button className="og-secondary og-recap-open" type="button" data-testid="ride-recap"
            aria-label={`Recap for ${title}`} onClick={(event) => { recapOpener.current = event.currentTarget; void openRide(ride); }}>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="4" y="2" width="16" height="20" rx="3"/><path d="m4 14 5-6 5 6 3-3 3 3M8 18h8"/>
            </svg> Recap
          </button>
        )}
        {cardRide !== ride.rideId || ride.recordedTrack === undefined ? null : (
          <dialog className="og-rides__card" data-testid="ride-card-panel" aria-label="Ride recap"
            ref={node => { if (node && !node.open) node.showModal?.(); }}
            onCancel={(event) => { event.preventDefault(); closeCard(); }}
            onClick={(event) => { if (event.target === event.currentTarget) closeCard(); }}>
            <RideCard
              card={buildStoredRideCard({
                title,
                savedAt: ride.savedAt,
                summary: ride.recordedTrack.summary,
                recap: ride.recordedTrack.recap,
                startedAt: ride.recordedTrack.startedAt,
                line: ride.recordedTrack.previewGeometry,
                units,
              })}
              miles={cardMiles}
              onDone={closeCard}
              onGpx={() => {
                void exportRide(ride, "recorded-ride").catch(() => setError("Could not make the GPX file."));
              }}
            />
          </dialog>
        )}

        {isSharing && loadExportSource !== undefined ? (
          <div className="og-rides__share">
            <div className="og-rides__share-head">
              <h3>Share “{title}”</h3>
              <button type="button" className="og-rides__details" onClick={() => setSharing(null)}>
                Close
              </button>
            </div>
            <SavedRideGroupShare
              ride={ride}
              loadSource={loadExportSource}
              autoStart
            />
          </div>
        ) : null}
      </li>
    );
  };

  return (
    <main id="main" className="og-library og-rides" data-layout={next ? "next" : undefined}>
      <AppBar current="/rides" />
      <header className="og-library__header og-rides__header">
        {next ? null : <Link href="/" className="og-rides__back" data-testid="rides-back-to-map" aria-label="Back to map">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>
          Map
        </Link>}
        {next ? <><h1 className="og-visually-hidden">Library</h1>
          <LibraryTabs current={segment} here={["planned", "recorded"]} onSelect={(tab) => { segmentChosen.current = true; setSegment(tab === "recorded" ? "recorded" : "planned"); setCardRide(null); setSearch(""); }} /></> : <div>
          <h1>My rides</h1>
          <p className="og-library__intro">Saved rides stay in this browser until you share them.</p>
        </div>}
        {libraryIsEmpty || next ? null : importButton}
        <AppMenu className="og-page-menu" />
        <input
          ref={importFileInput}
          className="sr-only"
          type="file"
          aria-label="Import GPX, KML, or KMZ"
          accept=".gpx,.kml,.kmz"
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = "";
            if (picked !== undefined) setDroppedFile(picked);
          }}
        />
      </header>
      {status !== "loading" && searchParams?.get("catalog") === "offline" ? (
        <p className="og-explore-status" role="status">Couldn’t load the library rides. <Link className="og-secondary" href="/explore" prefetch={false}>Try again</Link></p>
      ) : null}

      {byMonth && status === "ready" && search === "" && yearTotals.rides > 1 ? <RiddenYear year={openedAt.getFullYear()} totals={yearTotals} /> : null}

      {/* The passport is about roads already ridden, so the redesign keeps it with them. */}
      {next && segment !== "recorded" ? null : <Link className="og-passport-link" href="/rides/passport" data-testid="passport-link">
        <span>Ride Passport</span>
        <span className="og-passport-link__hint">Places you have ridden past</span>
      </Link>}

      {/* An empty library is one line and one way out. Dropping a file on it
          still starts the import flow without competing with the button. */}
      {libraryIsEmpty ? (
        <section
          className="og-library__empty og-rides__empty"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const dropped = event.dataTransfer.files[0];
            if (dropped !== undefined) setDroppedFile(dropped);
          }}
        >
          {/* A drawn ride on contour lines: the page's one picture, tokens only. */}
          <svg className="og-rides__empty-art" viewBox="0 0 240 120" aria-hidden="true" focusable="false">
            <g className="og-rides__empty-contours" fill="none" strokeWidth="1.2">
              <path d="M8 96c30-22 62-30 98-18s70 14 126-20" />
              <path d="M8 76c34-24 70-34 106-22s64 10 118-24" />
              <path d="M30 50c26-18 54-24 82-14s48 8 84-14" />
              <path d="M60 28c18-10 36-12 54-6s34 4 54-8" />
            </g>
            <path className="og-rides__empty-line" d="M36 92c14-2 22-14 34-26s22-8 30 2 20 14 34 2 18-30 34-34 24 6 36-2" fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            <circle className="og-rides__empty-start" cx="36" cy="92" r="7" />
            <circle className="og-rides__empty-finish" cx="204" cy="32" r="7" />
          </svg>
          <h2>{next && segment === "recorded" ? "No ridden rides yet" : "No saved rides yet"}</h2>
          <p className="og-library__empty-hint og-rides__empty-lede">
            {next && segment === "recorded" ? "Every ride you start is recorded and kept here." : "Plan a route and save it here for later, or import a GPX from another app."}
          </p>
          <div className="og-library__empty-actions">
            <Link className="og-primary" href="/">Plan a ride</Link>
            <button type="button" className="og-secondary" onClick={() => importFileInput.current?.click()}>
              Import a GPX
            </button>
          </div>
          {/* The third way in is a plain link: a toggle that opened one link
              sat right above the import panel's own "More import options". */}
          <Link className="og-rides__empty-link" href="/explore">{next ? "Or pick a ready-made ride" : "Or find a ride in Explore"}</Link>
        </section>
      ) : null}

      {status === "ready" && !libraryIsEmpty && !next ? (
        <div className="og-rides__segments" role="group" aria-label="Ride type">
          <button
            type="button"
            className="og-rides__segment"
            aria-pressed={segment === "planned"}
            onClick={() => { segmentChosen.current = true; setSegment("planned"); setCardRide(null); setSearch(""); }}
          >
            Saved
          </button>
          <button
            type="button"
            className="og-rides__segment"
            aria-pressed={segment === "recorded"}
            onClick={() => { segmentChosen.current = true; setSegment("recorded"); setCardRide(null); setSearch(""); }}
          >
            Ridden
          </button>
        </div>
      ) : null}

      {next && status === "ready" && !libraryIsEmpty && segment === "planned" ? (
        <div className="og-library-count">
          <span>{segmentRides.length} saved {segmentRides.length === 1 ? "ride" : "rides"}</span>
          {importButton}
        </div>
      ) : null}

      {showSearch ? (
        <div className="og-rides__search">
          <input
            type="search"
            aria-label="Search rides"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search rides"
          />
        </div>
      ) : null}

      {removed === null ? null : (
        <div className="og-library__undo" role="status">
          <span>Deleted “{removed.title}”.</span>
          <button type="button" className="og-secondary" onClick={undoDelete}>
            Undo
          </button>
        </div>
      )}
      {status === "loading" ? (
        <section className="og-library__state og-library__state--notice" role="status">
          <h2>Opening your library</h2>
          <p>Your saved rides will appear here in a moment.</p>
        </section>
      ) : null}
      {status === "error" ? (
        <section className="og-library__state og-library__state--notice" role="alert">
          <h2>We couldn’t open your rides.</h2>
          <p>{error}</p>
          <button type="button" className="og-secondary" onClick={() => void load()}>
            Try again
          </button>
        </section>
      ) : null}

      {status === "ready" && !libraryIsEmpty && visibleRides.length === 0 ? (
        <section className="og-library__state og-rides__state" role="status">
          <h2>{segmentIsEmpty ? (segment === "recorded" ? "No ridden rides yet." : "No saved rides yet.") : "No rides match this search."}</h2>
          {segmentIsEmpty ? null : (
            <button type="button" className="og-primary og-library__cta" onClick={() => setSearch("")}>
              Clear search
            </button>
          )}
        </section>
      ) : null}

      {status === "ready" && visibleRides.length > 0 ? rideGroups.map((group) => (
        <Fragment key={group.key}>
          {group.label === null ? null : (
            <h2 className="og-ridden-month" data-testid="ridden-month">
              {group.label}
              {group.rides.length < 2 ? null : <span>{group.rides.length} rides · {formatDistance(group.totals.meters)}</span>}
            </h2>
          )}
          <ul className="og-library__list og-rides__list" aria-label={group.label === null ? "Saved rides" : `Rides in ${group.label}`}>
            {group.rides.map(rideRow)}
          </ul>
        </Fragment>
      )) : null}
      {status === "ready" && activeRides.length > 0 && mapboxToken !== undefined ? (
        <p className="og-explore__attribution">Map images © Mapbox © OpenStreetMap</p>
      ) : null}
      {next ? <p className="og-library__intro">Saved rides stay in this browser until you share them.</p> : null}

      {importService !== undefined ? (
        <div className="og-library__imports">
          <ImportPanel
            service={importService}
            chrome="quiet"
            {...(droppedFile === null ? {} : { initialFile: droppedFile, onInitialFileHandled: () => setDroppedFile(null) })}
            onImported={() => load()}
            onOpenInPlanner={async (outcome, announcement) => {
              // An imported track opens as its own line, never as a new plan.
              await openSavedRide(
                outcome.namedRide.document.rideId,
                announcement === undefined ? {} : { announcement },
              );
            }}
          />
        </div>
      ) : null}
    </main>
  );
}
