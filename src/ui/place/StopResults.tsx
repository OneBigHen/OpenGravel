import type { PlaceMatch } from "@/application/geocoding/place-search";
import type { StopRow } from "./stop-ranking";
import "./place-open.css";

function arrivalTime(instant: number, timeZone: string | undefined) {
  const at = new Date(instant);
  const options = { hour: "numeric", minute: "2-digit", hour12: true } as const;
  try {
    return at.toLocaleTimeString("en-US", { ...options, ...(timeZone ? { timeZone } : {}) }).toLowerCase();
  } catch {
    return at.toLocaleTimeString("en-US", options).toLowerCase();
  }
}

function arrivalLabel(row: StopRow) {
  const at = row.arrival === null ? null : arrivalTime(row.arrival, row.place.hours?.zone);
  return [row.mile < 0.5 ? "Near the start" : `Mile ${Math.round(row.mile)}`, at && `about ${at}`].filter(Boolean).join(" · ");
}

function nearbyLabel(row: StopRow) {
  const distance = row.mile < 10 ? row.mile.toFixed(1) : Math.round(row.mile);
  const street = row.place.context.split(" · ").find(part => !/^\d+(\.\d+)? mi$/.test(part))?.split(",")[0];
  return [`${distance} mi`, street].filter(Boolean).join(" · ");
}

export function StopResults({ rows, along, gas, onOpen, onAdd, onDirections, onEvening, eveningLabel = "Make an evening of it" }: {
  rows: readonly StopRow[];
  along: boolean;
  gas: boolean;
  onOpen: (place: PlaceMatch) => void;
  onAdd: ((place: PlaceMatch) => void) | null;
  onDirections: (place: PlaceMatch) => void;
  /** A sun run's overlook with a place to ride on to: plan the whole evening (or morning) in one tap. */
  onEvening?: ((row: StopRow) => void) | undefined;
  eveningLabel?: string;
}) {
  return <ul className="og-stop-list">{rows.map((row, index) => {
    const { place, extra } = row;
    const best = index === 0 && row.open !== false && !row.beyondRange && !row.onwardOutOfRange;
    const evening = onEvening !== undefined && row.thenPlace !== undefined && row.open === true;
    return <li key={place.id} className="og-result-row" data-best={best || undefined} data-evening={evening || undefined}>
      <button type="button" className="og-result-row__main" data-testid="category-result" data-place-result={place.id} onClick={() => onOpen(place)}>
        {best && <span className="og-stop-best" data-testid="best-stop">Best stop</span>}
        <strong>{place.name}</strong>
        <span>{along ? arrivalLabel(row) : nearbyLabel(row)}</span>
        <span className="og-stop-timing">
          {extra !== null && <b data-testid="stop-detour">{extra ? `+${extra} min` : "On route"}</b>}
          <span className="og-place-open" data-open={row.open}>{row.hours}</span>
        </span>
        {best || (gas && along && row.open !== false) ? <span className="og-stop-why" data-testid="stop-reason">{row.reason}</span> : null}
        {row.note ? <span className="og-stop-why" data-testid="stop-note">{row.note}</span> : null}
        {row.then ? <span className="og-stop-why" data-testid="stop-then">{row.then}</span> : null}
      </button>
      {onAdd ? <button type="button" className="og-stop-add" data-testid="category-add-stop" aria-label={`Add ${place.name} as a stop`} onClick={() => onAdd(place)}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M5 12h14M12 5v14"/></svg>
        Add stop
      </button> : <button type="button" className="og-result-row__go" data-testid="category-result-directions" aria-label={`Directions to ${place.name}`} title="Directions" onClick={() => onDirections(place)}>
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M4 20v-6a4 4 0 0 1 4-4h10M14 6l4 4-4 4"/></svg>
      </button>}
      {evening ? <button type="button" className="og-secondary og-stop-evening" data-testid="stop-evening"
        aria-label={`${eveningLabel}: ${place.name}, then ${row.thenPlace!.name}`} onClick={() => onEvening!(row)}>{eveningLabel}</button> : null}
    </li>;
  })}</ul>;
}
