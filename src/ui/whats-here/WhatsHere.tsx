"use client";

/**
 * "What's here?": everything we can find out about one spot, for a spot
 * nobody has made a page for. Each row asks for itself and fills in as its
 * source answers; one that can't be read says so and offers another try.
 */

import { useEffect, useId, useRef, useState } from "react";

import { HERE_PARTS, HERE_TITLES, type HereAnswer, type HerePartId } from "@/application/whats-here/types";
import type { Coordinate } from "@/domain/ride/types";
import { useDialogFocus } from "@/ui/hooks/use-dialog-focus";
import { MapSpotName, type SpotNames } from "@/ui/map/MapSpotName";
import { PlaceOpen } from "@/ui/place/PlaceOpen";
import { StreetPhotos } from "@/ui/place/StreetPhotos";

import "./whats-here.css";

export interface WhatsHereProps {
  readonly at: Coordinate;
  readonly name: string | undefined;
  readonly names: SpotNames | undefined;
  readonly onClose: () => void;
  /** Present when the host can ride to the spot. */
  readonly onRideHere?: () => void;
}

export function WhatsHere({ at, name, names, onClose, onRideHere }: WhatsHereProps) {
  const panel = useRef<HTMLDivElement>(null);
  const heading = useId();
  useDialogFocus(panel, onClose);
  return (
    <div className="og-here" data-testid="whats-here">
      <div className="og-here__scrim" aria-hidden="true" onClick={onClose} />
      <div ref={panel} className="og-here__panel" role="dialog" aria-modal="true" aria-labelledby={heading} tabIndex={-1}>
        <header className="og-here__head">
          <div>
            <h2 id={heading}>What&rsquo;s here</h2>
            {names === undefined ? name === undefined ? null : <p>{name}</p> : <MapSpotName at={at} name={name} names={names} />}
          </div>
          <button type="button" className="og-here__close" aria-label="Close" onClick={onClose}>
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>
        <div className="og-here__body">
          <StreetPhotos coordinate={at} name={name ?? "this spot"} />
          {HERE_PARTS.map((part) => <HerePart key={`${part}:${at.lat},${at.lon}`} part={part} at={at} />)}
        </div>
        {onRideHere === undefined ? null : <footer className="og-here__foot"><button type="button" onClick={onRideHere}>Ride here</button></footer>}
      </div>
    </div>
  );
}

function HerePart({ part, at }: { readonly part: HerePartId; readonly at: Coordinate }) {
  const [answer, setAnswer] = useState<HereAnswer | null>(null);
  const [turn, setTurn] = useState(0);
  const { lat, lon } = at;
  useEffect(() => {
    const controller = new AbortController();
    void fetch(`/api/whats-here?part=${part}&lat=${lat.toFixed(4)}&lon=${lon.toFixed(4)}`, { signal: controller.signal })
      .then(async (response) => (response.ok ? await response.json() as HereAnswer : null))
      .catch(() => null)
      .then((body) => { if (!controller.signal.aborted) setAnswer(body?.status === "ok" ? body : { status: "unavailable" }); });
    return () => controller.abort();
  }, [part, lat, lon, turn]);
  return (
    <section className="og-here__part" data-part={part} data-testid={`here-${part}`} aria-busy={answer === null}>
      <h3>{HERE_TITLES[part]}</h3>
      {answer === null ? <p className="og-here__wait">Looking…</p>
        : answer.status === "unavailable" ? <p className="og-here__wait">Couldn&rsquo;t check just now. <button type="button" onClick={() => { setAnswer(null); setTurn((last) => last + 1); }}>Try again</button></p>
        : <>
            {answer.headline === undefined ? null : <p className="og-here__headline" data-known={answer.known}>{answer.headline}</p>}
            {answer.items === undefined || answer.items.length === 0 ? null : (
              <ul>
                {answer.items.map((item) => (
                  <li key={`${item.name}:${item.note ?? ""}`}>
                    {item.href === undefined ? <span>{item.name}</span> : <a href={item.href} target="_blank" rel="noopener noreferrer">{item.name}</a>}
                    {item.note === undefined && item.hours === undefined ? null : <small>{item.hours === undefined ? null : <PlaceOpen place={{ hours: item.hours }} after=" · " />}{item.note}</small>}
                  </li>
                ))}
              </ul>
            )}
            {answer.detail === undefined || answer.detail === "" ? null : <p>{answer.detail}</p>}
            <a className="og-here__source" href={answer.source.href} target="_blank" rel="noopener noreferrer">{answer.source.name}</a>
          </>}
    </section>
  );
}
