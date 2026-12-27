"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { buildPlannedTrackGpx, downloadExport, exportFilename, type PlannedRouteExportInput } from "@/application/export/gpx-export";
import { METERS_PER_MILE } from "@/application/planner/measurements";
import type { ShareServicePort } from "@/application/sharing/share-commands";
import { newCommandId } from "@/domain/ride/ids";
import type { ShareId } from "@/domain/sharing/ids";
import { HIDE_ZONE_METERS, defaultPrivacyTrim } from "@/domain/sharing/privacy";
import { SHARE_SNAPSHOT_MAX_BYTES, buildShareSnapshot, serializeShareSnapshot, snapshotBytes } from "@/domain/sharing/snapshot";
import type { ShareSnapshot, ShareSource } from "@/domain/sharing/types";
import { Icon } from "@/ui/next/icons";
import { clockLength } from "@/ui/next/ride-numbers";
import { rideShape } from "@/ui/next/ride-shape";
import { canShareNatively, shareNatively } from "@/ui/sharing/native-share";

const never = (): (() => void) => () => undefined;

interface Made { readonly key: string; readonly shareId: ShareId; readonly link: string }

/** What the link would hold, from the one shared privacy rule. Its outline and miles are the ones on the card. */
function prepare(source: ShareSource, title: string, ends: boolean, blur: boolean): { readonly snapshot: ShareSnapshot | null; readonly problem: string | null } {
  if (title.trim() === "") return { snapshot: null, problem: "Give the ride a name to share it." };
  try {
    const snapshot = buildShareSnapshot({ ...source, title: title.trim() }, { ...defaultPrivacyTrim(), hideStart: ends, hideFinish: ends, blurCoordinates: blur });
    return snapshotBytes(serializeShareSnapshot(snapshot)) > SHARE_SNAPSHOT_MAX_BYTES
      ? { snapshot: null, problem: "This ride is too long for a link. Send the GPX file instead." } : { snapshot, problem: null };
  } catch {
    return { snapshot: null, problem: ends ? "This ride is too short to hide its ends. Turn that off to share it." : "This ride has no line to share yet." };
  }
}

function Switch({ label, note, on, onChange, testId }: {
  readonly label: string; readonly note: string; readonly on: boolean; readonly onChange: (on: boolean) => void; readonly testId: string;
}) {
  return (
    <label className="og-next__switch">
      <span><strong>{label}</strong>{note}</span>
      <span className="og-style__switch"><input type="checkbox" role="switch" data-testid={testId} checked={on} onChange={(event) => onChange(event.target.checked)} /></span>
    </label>
  );
}

/** Share a ride in one tap: what a friend will get, two privacy switches, one button. */
export function SharePanel({ service, source, waypoints, onPhone, onClose }: {
  readonly service: ShareServicePort;
  readonly source: ShareSource;
  readonly waypoints: PlannedRouteExportInput["waypoints"];
  /** Shows a code for the rider's own phone; absent on a phone. */
  readonly onPhone: (() => void) | undefined;
  readonly onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState(source.title);
  // A stretch is already clear of where the ride began and ended, and a blurred road cannot be ridden.
  const miles = source.miles === true;
  const [ends, setEnds] = useState(!miles);
  const [blur, setBlur] = useState(!miles);
  const [made, setMade] = useState<readonly Made[]>([]);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const native = useSyncExternalStore(never, canShareNatively, () => false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) return;
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
  }, []);

  const { snapshot, problem } = useMemo(() => prepare(source, title, ends, blur), [source, title, ends, blur]);
  const shape = useMemo(() => (snapshot === null ? [] : rideShape(snapshot.route.segments.flat(), undefined)), [snapshot]);
  const key = JSON.stringify([title.trim(), ends, blur]);
  const ready = made.find((entry) => entry.key === key);
  const length = (source.summary?.distanceMeters ?? snapshot?.distanceMeters ?? 0) / METERS_PER_MILE;
  const seconds = source.summary?.durationSeconds ?? null;
  const time = seconds === null ? null : clockLength(seconds);

  // One link for one set of choices: tapping again sends the same one.
  const makeLink = async (): Promise<string | null> => {
    if (ready !== undefined) return ready.link;
    if (snapshot === null) return null;
    const result = await service.dispatch({ type: "share.publish", commandId: newCommandId(), source: "rider", label: "Create the share link", payload: { snapshot } });
    if (!result.ok) throw new Error(result.message);
    if (result.kind !== "published") return null;
    const { shareId } = result.record;
    setMade((before) => [...before, { key, shareId, link: result.link }]);
    return result.link;
  };
  const run = async (work: () => Promise<string | null>): Promise<void> => {
    setBusy(true);
    setNote(null);
    try { setNote(await work()); }
    catch (error) { setNote(error instanceof Error && error.message !== "" ? error.message : "The link could not be made. Try again when you have signal."); }
    finally { setBusy(false); }
  };
  const send = (): Promise<void> => run(async () => {
    const link = await makeLink();
    if (link === null) return null;
    const outcome = await shareNatively({ title: title.trim(), url: link });
    // A phone opens its share sheet only right after a tap; making the link can take longer than that.
    return outcome === "failed" ? "The link is ready. Tap Share again to send it." : null;
  });
  const copy = (): Promise<void> => run(async () => {
    const link = await makeLink();
    if (link === null) return null;
    try { await navigator.clipboard.writeText(link); return "Link copied."; }
    catch { return "The link is ready. Tap Copy link again."; }
  });
  const remove = (): Promise<void> => run(async () => {
    for (const { shareId } of made) {
      const result = await service.dispatch({ type: "share.revoke", commandId: newCommandId(), source: "rider", label: "Remove the share link", payload: { shareId } });
      if (!result.ok) throw new Error(result.message);
      setMade((before) => before.filter((entry) => entry.shareId !== shareId));
    }
    return "Link removed. It no longer opens this ride.";
  });
  const saveFile = async (): Promise<void> => {
    try {
      const name = title.trim() === "" ? source.title : title.trim();
      const xml = buildPlannedTrackGpx({
        title: name, geometry: source.route.segments.flat(), createdTime: miles ? null : new Date().toISOString(),
        ...(waypoints === undefined ? {} : { waypoints }), ...(source.credit === undefined ? {} : { credit: source.credit }),
      });
      const outcome = await downloadExport(new TextEncoder().encode(xml), exportFilename(name, "planned-track"));
      setNote(outcome !== "cancelled" && (ends || blur) ? "The file is the whole ride, with its exact start and finish." : null);
    } catch { setNote("The GPX file could not be made."); }
  };

  return (
    <dialog ref={ref} className="og-next__ask" aria-labelledby="og-next-share-title" data-testid="next-share-panel"
      onClose={onClose} onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="og-next__ask-body">
        <h2 id="og-next-share-title" tabIndex={-1} autoFocus>{miles ? "Share these miles" : "Share this ride"}</h2>
        <div className="og-next__card og-next__sending">
          <label className="og-next__card-text"><span>Name</span>
            <input type="text" value={title} maxLength={200} data-testid="next-share-name" enterKeyHint="done" onChange={(event) => setTitle(event.target.value)} /></label>
          {shape.length === 0 ? null : <svg className="og-next__shape" viewBox="0 0 100 100" aria-hidden="true">{shape.map((piece, index) => <path key={index} d={piece.path} />)}</svg>}
          <p className="og-next__nums">
            {time === null ? null : <span><b>{time.value}</b> {time.unit}</span>}
            <span><b>{length >= 10 ? Math.round(length) : length.toFixed(1)}</b> mi</span>
          </p>
        </div>
        {miles ? <p className="og-next__told" data-testid="next-share-only">Only this road is sent. Not the rest of your ride, where you started, or when you rode it.</p> : <>
        <Switch testId="next-share-ends" label="Hide where it starts and ends" note={`Leaves off the first and last ${(HIDE_ZONE_METERS / METERS_PER_MILE).toFixed(1)} mi`} on={ends} onChange={setEnds} />
        <Switch testId="next-share-blur" label="Blur the exact road" note={blur ? "Good for showing it. Turn off if they will ride it" : "They can follow it turn by turn"} on={blur} onChange={setBlur} /></>}
        {problem === null ? null : <p className="og-next__problem" role="alert">{problem}</p>}
        <button type="button" className="og-next__go" data-testid="next-share-go" disabled={busy || snapshot === null} onClick={() => void (native ? send() : copy())}>
          {busy ? "One moment…" : native ? "Share" : "Copy link"}</button>
        <p className="og-next__told" role="status" data-testid="next-share-note">{note ?? `Anyone with the link can open ${miles ? "it" : "this ride"} for about six months.`}</p>
        <div className="og-next__also">
          {native ? <button type="button" data-testid="next-share-copy" disabled={busy || snapshot === null} onClick={() => void copy()}><Icon name="link" />Copy link</button> : null}
          <button type="button" data-testid="next-share-gpx" onClick={() => void saveFile()}><Icon name="file" />Save as GPX</button>
          {onPhone === undefined ? null : <button type="button" data-testid="next-share-phone" onClick={onPhone}><Icon name="phone" />Send to my phone</button>}
          {made.length === 0 ? null : <button type="button" data-testid="next-share-remove" disabled={busy} onClick={() => void remove()}><Icon name="remove" />Remove link</button>}
          <button type="button" onClick={onClose}><Icon name="back" />Back to the ride</button>
        </div>
      </div>
    </dialog>
  );
}
