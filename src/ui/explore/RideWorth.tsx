import "./ride-worth.css";
import Link from "next/link";

import type { RideDetail } from "@/application/route-library/types";
import { worthOf, type Worth, type WorthLine } from "@/application/route-library/worth";

/** "Standout · Twisty": the line above a library ride's name. */
export function worthEyebrow(worth: Worth): string {
  return [worth.quality, worth.type].filter((part): part is string => part !== null).join(" · ");
}

export function libraryWorth(detail: RideDetail | undefined): Worth | null {
  return detail === undefined ? null : worthOf(detail);
}

function Lines({ lines, testid }: { readonly lines: readonly WorthLine[]; readonly testid: string }) {
  if (lines.length === 0) return null;
  return (
    <dl className="og-worth__lines" data-testid={testid}>
      {lines.map((line) => (
        <div key={line.key} data-line={line.key}>
          <dt>{line.label}</dt>
          <dd>
            {line.text}
            {line.note === undefined ? null : <span className="og-worth__source">{line.note}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function when(date: string | null): string | null {
  if (date === null) return null;
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** What the source says about the ride, what riders wrote, the stops it lists and where else it appears. */
export function RideMore({ worth, detail, heading = "Good to know" }: { readonly worth: Worth; readonly detail: RideDetail; readonly heading?: string }) {
  const nothing = worth.goodToKnow.length === 0 && worth.stops.length === 0 && worth.notes.length === 0 && detail.partOf.length === 0;
  if (nothing) return null;
  return (
    <section className="og-worth og-worth--more" aria-labelledby="worth-more-title" data-testid="worth-more">
      <h2 id="worth-more-title">{heading}</h2>
      {worth.goodToKnow.length === 0 ? null : <p className="og-worth__fine">What the source says:</p>}
      <Lines lines={worth.goodToKnow} testid="worth-known" />
      {worth.stops.length === 0 ? null : (
        <dl className="og-worth__lines" data-testid="worth-stops">
          {worth.stops.map((stop) => (
            <div key={stop.key}>
              <dt>{stop.label} ({stop.names.length})</dt>
              <dd>{stop.names.join(", ")}</dd>
            </div>
          ))}
        </dl>
      )}
      {worth.notes.length === 0 ? null : (
        <div className="og-worth__notes" data-testid="worth-notes">
          <h3>Riders say</h3>
          <ul>
            {worth.notes.slice(0, 3).map((note) => (
              <li key={`${note.author}-${note.date ?? note.text.slice(0, 12)}`}>
                <q>{note.text}</q>
                <span className="og-worth__source">
                  {note.author}{when(note.date) === null ? "" : `, ${when(note.date)}`}
                  {note.url === null ? null : <> · <a href={note.url} target="_blank" rel="noopener noreferrer">on {detail.credit.sourceName}<span className="sr-only"> (opens the original in a new tab)</span></a></>}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {detail.partOf.length === 0 ? null : (
        <p className="og-worth__fine">Part of: {detail.partOf.map(([id, name], index) => <span key={id}>{index === 0 ? "" : ", "}<Link href={`/explore/${encodeURIComponent(id)}`}>{name}</Link></span>)}</p>
      )}
    </section>
  );
}
