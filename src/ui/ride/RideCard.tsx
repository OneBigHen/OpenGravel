"use client";

/**
 * The ride card (R3-2): one solid card that ends a ride and lives on in My rides.
 *
 * The rider sees the line they rode, drawn in plum on the real map, the
 * ride's name and day, and the recording's stats: miles,
 * moving time, dirt miles and climb. A number the ride never recorded is an em
 * dash, never a zero — the same rule as everywhere else.
 *
 * Three ways on, in the order a rider reaches for them:
 * - **Done** leaves for My rides, Ridden tab, where the ride is kept.
 * - **Share** draws the same card as a 1080×1350 PNG on a canvas in the browser
 *   and hands it to the phone's share sheet; where the browser cannot share a
 *   file the button says "Save picture" and downloads it instead.
 * - **GPX** writes the line as a track the rider can keep anywhere.
 *
 * Solid, not glass (DESIGN.md §2, 2026-11-10): this card sits on the ride sheet
 * and on a page, and a picture of the ride must not depend on what is behind it.
 */

import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";

import { downloadExport } from "@/application/export/gpx-export";
import type { RideCard as RideCardModel } from "@/application/ride-metrics/ride-card";
import { useResolvedTheme } from "@/ui/appearance/use-appearance";
import { milesLine } from "@/application/ride-metrics/best-miles";
import { BestMiles, BestMilesRow, useBestMiles, type MilesPort } from "./BestMiles";
import { RecapPoster, renderCardPng, useRecapMap } from "./RecapPoster";

export interface RideCardProps {
  readonly card: RideCardModel;
  /** "Ride finished" on the surface that just ended the ride; absent in My rides. */
  readonly headline?: string | null;
  /** Where Done goes. `/rides?tab=ridden` keeps a finished ride in one tap. */
  readonly doneHref?: string;
  /** A Done that stays on the page (the card opened from a ride's row). */
  readonly onDone?: () => void;
  readonly doneLabel?: string;
  /** "Export GPX" for the line on this card; absent hides the button. */
  readonly onGpx?: () => void;
  /** A quiet way back to the planner, on the surface that ended the ride. */
  readonly exitHref?: string;
  /** The part of this ride worth riding again; absent where there is nothing to keep it with. */
  readonly miles?: MilesPort | undefined;
  readonly className?: string;
}

function cardFilename(card: RideCardModel): string {
  const slug = card.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return `opengravel-${slug.length === 0 ? "ride" : slug}.png`;
}

export function RideCard({
  card,
  headline = null,
  doneHref,
  onDone,
  doneLabel = "Done",
  onGpx,
  exitHref,
  miles,
  className,
}: RideCardProps) {
  const [shareMessage, setShareMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const night = useResolvedTheme() === "night";
  const map = useMemo(() => ({ token: process.env.NEXT_PUBLIC_MAPBOX_TOKEN || undefined, night }), [night]);
  const mapImage = useRecapMap(card.line, map);
  const best = useBestMiles(miles);
  const [keeping, setKeeping] = useState(false);
  // A server render cannot know whether this browser shares a file, so the
  // button's label comes from the browser's own answer, read once on the client
  // (the capability never changes while the card is open).
  const canShareFile = useSyncExternalStore(
    () => () => undefined,
    () => typeof navigator !== "undefined" && typeof navigator.share === "function" && typeof navigator.canShare === "function",
    () => false,
  );

  const share = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setShareMessage(null);
    try {
      const blob = await renderCardPng(card, map, mapImage);
      if (blob === null) {
        setShareMessage("This browser cannot make the picture.");
        return;
      }
      const file = typeof File === "function" ? new File([blob], cardFilename(card), { type: "image/png" }) : null;
      const data = file === null ? null : { files: [file], title: card.title };
      if (data !== null && typeof navigator.canShare === "function" && navigator.canShare(data) && typeof navigator.share === "function") {
        try {
          await navigator.share(data);
          return;
        } catch (error) {
          // The rider changed their mind: nothing to say, nothing to save.
          if (error instanceof Error && error.name === "AbortError") return;
        }
      }
      await downloadExport(new Uint8Array(await blob.arrayBuffer()), cardFilename(card), undefined, "image/png");
    } catch {
      setShareMessage("The picture could not be made.");
    } finally {
      setBusy(false);
    }
  }, [busy, card, map, mapImage]);

  let done: ReactNode;
  if (onDone === undefined && doneHref !== undefined) {
    done = (
      <Link className="og-ride__action og-ride__action--primary" data-testid="ride-summary-rides" href={doneHref}>
        {doneLabel}
      </Link>
    );
  } else if (onDone === undefined) {
    done = null;
  } else {
    done = (
      <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-summary-rides" onClick={onDone}>
        {doneLabel}
      </button>
    );
  }

  // One thing at a time: while its best miles are being looked at, the card is about them.
  if (keeping && best !== null && miles !== undefined) return <BestMiles best={best} port={miles} rideLine={card.line} map={map} onClose={() => setKeeping(false)} />;

  return (
    <section
      className={className === undefined ? "og-ride-card" : `og-ride-card ${className}`}
      data-testid="ride-card"
      aria-label="Ride card"
    >
      {headline && <h2 className="og-ride-card__headline" data-testid="ride-card-headline" role="status">{headline}</h2>}
      <RecapPoster card={card} map={map} image={mapImage} best={best === null ? null : milesLine(best)} />
      {best === null ? null : <BestMilesRow best={best} onOpen={() => setKeeping(true)} />}
      <div className="og-ride-card__actions">
        {done}
        <button type="button" className="og-ride__action" data-testid="ride-card-share" disabled={busy} onClick={() => void share()}>
          {busy ? "Making picture…" : canShareFile ? "Share" : "Save picture"}
        </button>
        {onGpx === undefined ? null : (
          <button type="button" className="og-ride__action" data-testid="ride-summary-export" onClick={onGpx}>
            GPX
          </button>
        )}
      </div>
      {shareMessage === null ? null : (
        <p className="og-ride-card__message" role="alert" data-testid="ride-card-message">{shareMessage}</p>
      )}
      {exitHref === undefined ? null : (
        <a className="og-ride__action og-ride__action--link" data-testid="ride-exit" href={exitHref}>
          Back to the planner
        </a>
      )}
    </section>
  );
}
