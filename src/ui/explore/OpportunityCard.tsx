import type { RiderOpportunity } from "@/application/discover/rider-opportunities";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";

/**
 * One thing worth stopping for, read like a mileage post: the left column is
 * when (an event) or how far (a place), then why it is worth it, its name and
 * where. Used by Explore > Things and by "Along this ride".
 */

const KIND_LABEL: Readonly<Record<RiderOpportunity["kind"], string>> = {
  event: "Event",
  "happy-hour": "Food & drink",
  place: "Destination",
};

const FIT_COPY: Readonly<Record<RiderOpportunity["timingFit"], string | null>> = {
  fits: "On when you get there",
  wait: "You’d arrive before it starts",
  misses: "Over before you get there",
  unknown: null,
};

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

function direction(from: Coordinate, to: Coordinate): string {
  const east = (to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180);
  const degrees = (Math.atan2(east, to.lat - from.lat) * 180) / Math.PI;
  return POINTS[Math.round((degrees + 360) / 45) % 8]!;
}

function time(iso: string): string {
  return new Date(iso)
    .toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    .replace(":00", "");
}

interface Post {
  readonly top: string;
  readonly main: string;
  readonly live: boolean;
}

/** "Now" while it is on, "Today" or the day plus a time otherwise. */
function when(item: RiderOpportunity, now: Date): Post | null {
  if (item.startsAt === null) return null;
  const start = new Date(item.startsAt);
  const end = item.endsAt === null ? null : new Date(item.endsAt);
  const days = (start.getTime() - now.getTime()) / 86_400_000;
  if (start <= now && (end === null || end > now)) {
    const lasting = end !== null && end.getTime() - now.getTime() > 86_400_000;
    return { top: "Now", main: end === null ? "On" : lasting ? `to ${end.getMonth() + 1}/${end.getDate()}` : `til ${time(end.toISOString())}`, live: true };
  }
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const top = start.toDateString() === now.toDateString()
    ? "Today"
    : start.toDateString() === tomorrow.toDateString()
      ? "Tmrw"
      : `${start.toLocaleDateString("en-US", { weekday: "short" })}${days > 6 ? ` ${start.getDate()}` : ""}`;
  return { top, main: item.allDay === true ? "All day" : time(start.toISOString()), live: false };
}

/** "Mile 7 · On route · arrive 3:57 PM", or where it is and how far. */
function facts(item: RiderOpportunity, from: Coordinate | undefined, showDistance: boolean): string {
  const parts: string[] = [];
  if (from !== undefined && item.kind === "event" && item.description !== null) parts.push(item.description);
  if (item.routeMile !== null) parts.push(`Mile ${Math.round(item.routeMile)}`);
  if (item.detourMinutes !== null) {
    parts.push(item.detourMinutes <= 1 ? "On route" : `${item.detourMinutes} min detour`);
  } else if (showDistance && item.distanceMeters !== null) {
    parts.push(`${miles(item.distanceMeters)} mi ${from === undefined ? "away" : direction(from, item.coordinate)}`);
  }
  if (item.estimatedArrivalAt !== null) parts.push(`arrive ${time(item.estimatedArrivalAt)}`);
  return parts.join(" · ");
}

function miles(meters: number): number {
  return Math.max(1, Math.round(meters / 1609.344));
}

/** "events.henning.rodeo" out of "Things to do — Philly suburbs (events.henning.rodeo)". */
function sourceName(label: string): string {
  const inParens = /\(([^)]+)\)\s*$/.exec(label);
  return inParens?.[1] ?? label;
}

export function OpportunityCard({
  item,
  from,
  onRideThere,
  onAddStop,
  added = false,
  now = new Date(),
}: {
  readonly item: RiderOpportunity;
  /** The spot distances are measured from; given by the Things list. */
  readonly from?: Coordinate | undefined;
  readonly onRideThere?: ((item: RiderOpportunity) => void) | undefined;
  readonly onAddStop?: ((item: RiderOpportunity) => void) | undefined;
  readonly added?: boolean;
  readonly now?: Date;
}) {
  const badge = when(item, now);
  // A place has no time, so its distance takes the post.
  const away = from === undefined ? item.distanceMeters : haversine(from, item.coordinate);
  const post: Post | null = badge ?? (from === undefined || away === null ? null : { top: `${direction(from, item.coordinate)} · mi`, main: String(miles(away)), live: false });
  const line = facts(item, from, badge !== null || from === undefined);
  const fit = item.startsAt === null ? null : FIT_COPY[item.timingFit];
  // An event's description is its venue, already part of the facts line in Things.
  const description = from !== undefined && item.kind === "event" ? null : item.description;
  return (
    <li className="og-opp" data-kind={item.kind} data-live={badge?.live === true ? "true" : "false"}>
      <div className="og-opp__when" aria-hidden={post === null ? "true" : undefined}>
        {post === null ? (
          <span className="og-opp__glyph" />
        ) : (
          <>
            <span className="og-opp__when-main">{post.main}</span>
            <span className="og-opp__when-top">{post.top}</span>
          </>
        )}
      </div>
      <div className="og-opp__body">
        <div className="og-opp__head">
          <div>
            <p className="og-opp__reason">
              {/* Along a ride the kinds are mixed, so each says which it is. */}
              {from === undefined || item.reason.length === 0 ? <span>{KIND_LABEL[item.kind]}</span> : null}
              {from === undefined && item.reason.length > 0 ? " · " : null}
              {item.reason.length > 0 ? <span>{item.reason}</span> : null}
            </p>
            <h4 className="og-opp__title">{item.name}</h4>
          </div>
          {item.imageUrl == null ? null : (
            // Provider photos are remote and decorative to the text beside them.
            // eslint-disable-next-line @next/next/no-img-element
            <img className="og-opp__photo" src={item.imageUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />
          )}
        </div>
        {line.length > 0 ? <p className="og-opp__facts">{line}</p> : null}
        {item.note == null ? null : <p className="og-opp__fit" data-fit="misses">{item.note}</p>}
        {item.approximatePin === true ? <p className="og-opp__fit">The pin is the town centre, not the venue.</p> : null}
        {fit === null ? null : <p className="og-opp__fit" data-fit={item.timingFit}>{fit}</p>}
        {description !== null && description.length > 0 && !(badge?.live === true && /^happening now\.?$/i.test(description.trim())) ? (
          <p className="og-opp__desc">{description}</p>
        ) : null}
        <div className="og-opp__foot">
          {onRideThere === undefined ? null : (
            <button type="button" className="og-opp__go" onClick={() => onRideThere(item)}>
              {item.approximatePin === true ? "Ride to town" : "Ride there"}<span className="sr-only"> · {item.name}</span>
            </button>
          )}
          {onAddStop === undefined ? null : (
            <button type="button" className="og-opp__add" data-added={added ? "true" : "false"} disabled={added} onClick={() => onAddStop(item)}>
              {added ? "Added" : "Add stop"}<span className="sr-only"> · {item.name}</span>
            </button>
          )}
          {item.url === null ? null : (
            <a className="og-opp__link" href={item.url} target="_blank" rel="noreferrer">
              Details<span className="sr-only"> for {item.name}</span>
            </a>
          )}
          {/* Things comes from one events app; naming it on every row says nothing. */}
          {from !== undefined && item.kind === "event" ? null : (
            <span className="og-opp__source" title={item.sourceLabel}>
              {sourceName(item.sourceLabel)}{item.imageCredit == null ? "" : ` · Photo: ${item.imageCredit}`}
            </span>
          )}
        </div>
      </div>
    </li>
  );
}
