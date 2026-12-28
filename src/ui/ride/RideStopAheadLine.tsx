"use client";

/**
 * The one stop worth making ahead, twice over: a glance card on the map for a
 * moment, and a row in the menu with "Add stop" and "Not now". Silent: nothing
 * is spoken and nothing pops up. Both yield to a gas warning or a break offer
 * (the row by stylesheet, the card by looking for them in the menu).
 */

import { useEffect, useState } from "react";

import { glanceCard, stopAheadText, stopCardDetail, CARD_SHOWS_MS } from "@/application/ride-session/stops-ahead";
import type { Coordinate } from "@/domain/ride/types";
import type { ShownStop, StopAheadMemory } from "@/ui/ride/useStopAhead";

import "./ride-fuel.css";
import "./road-news.css";

export interface RideStopAheadLineProps {
  readonly shown: ShownStop | null;
  /** Something that matters more is on screen: a turn, a reroute, road news. */
  readonly held: boolean;
  readonly busy?: boolean;
  /** "Not now", or answered: never offered again this ride. */
  readonly onRetire: (id: string) => void;
  readonly onAddStop?: ((coordinate: Coordinate, name: string) => void) | undefined;
  /** What the button says: a free ride has no ride to add a stop to. */
  readonly addLabel?: string;
}

export function RideStopAheadLine({ shown, held, busy, onRetire, onAddStop, addLabel = "Add stop" }: RideStopAheadLineProps) {
  if (shown === null || held) return null;
  const { stop } = shown;
  return (
    <section className="og-ride-fuel og-ride-stop-ahead" data-testid="ride-stop-ahead" data-tone="next" aria-label="Worth a stop ahead">
      <p className="og-ride-fuel__line" data-testid="ride-stop-ahead-line">{stopAheadText(stop, shown.meters)}</p>
      <div className="og-ride-fuel__actions">
        {onAddStop === undefined ? null : (
          <button type="button" className="og-ride__action og-ride__action--primary" data-testid="ride-stop-ahead-add"
            disabled={busy} aria-busy={busy ? "true" : undefined}
            onClick={() => {
              onAddStop(stop.coordinate, stop.name);
              onRetire(stop.id);
            }}>
            {addLabel}
          </button>
        )}
        <button type="button" className="og-ride__action og-ride__action--link" data-testid="ride-stop-ahead-dismiss" onClick={() => onRetire(stop.id)}>
          Not now
        </button>
      </div>
    </section>
  );
}

/** A gas warning or a break offer in the menu: either one comes before a nice stop. */
const MATTERS_MORE = ".og-ride__sheet .og-ride-break, .og-ride__sheet .og-ride-fuel[data-tone='warn']";

/**
 * The glance on the map. The ride screen mounts it only when no other card
 * wants the spot; the rules for when and how long are `glanceCard`'s.
 */
export function RideStopAheadCard({ shown, memory, onOpen }: {
  readonly shown: ShownStop;
  readonly memory: StopAheadMemory;
  /** Opens the menu at the row, which has the two answers. */
  readonly onOpen: () => void;
}) {
  const { id } = shown.stop;
  const openAir = shown.stop.openAir === true;
  const { meters } = shown;
  const [onScreen, setOnScreen] = useState<string | null>(null);
  useEffect(() => {
    const look = (): void => {
      const nowMs = Date.now();
      const step = document.querySelector(MATTERS_MORE) !== null ? null
        : glanceCard({ nowMs, id, meters, last: memory.lastCard(), had: memory.hadCard(id), openAir, lastOpenAirMs: memory.lastOpenAirMs() });
      if (step === "start") memory.carded(id, nowMs, openAir);
      setOnScreen(step === null ? null : id);
    };
    const first = window.setTimeout(look, 0);
    const timer = window.setInterval(look, 1_000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [id, openAir, meters, memory]);
  if (onScreen !== id) return null;
  return (
    <button type="button" className="og-road-news og-road-news--stop" data-testid="ride-stop-card"
      onClick={() => {
        // Read: it does not come back when the menu shuts.
        memory.carded(id, Date.now() - CARD_SHOWS_MS, openAir);
        onOpen();
      }}>
      <strong>{shown.stop.name}</strong>
      <span>{stopCardDetail(shown.stop, meters)}</span>
    </button>
  );
}
