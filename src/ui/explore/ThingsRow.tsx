import type { RiderOpportunity } from "@/application/discover/rider-opportunities";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { sourceName } from "@/ui/explore/OpportunityCard";

/**
 * One line of the Things list: when (or how far), the name, and one true fact.
 * Tapping the row opens the rest and the two actions.
 */

const POINTS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const;

function direction(from: Coordinate, to: Coordinate): string {
  const east = (to.lon - from.lon) * Math.cos((from.lat * Math.PI) / 180);
  const degrees = (Math.atan2(east, to.lat - from.lat) * 180) / Math.PI;
  return POINTS[Math.round((degrees + 360) / 45) % 8]!;
}

/** "2p", "5:30p": short enough for a narrow column. */
function clock(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(/\s?([AP])M$/, (_, half: string) => half.toLowerCase());
}

/** The left column of an event: "Now til 9 PM", or the day over the time. */
function when(item: RiderOpportunity, startsAt: string, now: Date): { readonly top: string; readonly main: string; readonly live: boolean } {
  const start = new Date(startsAt);
  const end = item.endsAt === null ? null : new Date(item.endsAt);
  if (start <= now && (end === null || end > now)) {
    const lasting = end !== null && end.getTime() - now.getTime() > 86_400_000;
    // A midnight end is how sources say "until the day is over".
    const main = end === null ? "On" : lasting ? `to ${end.getMonth() + 1}/${end.getDate()}` : end.getHours() === 0 && end.getMinutes() === 0 ? "tonight" : `til ${clock(end)}`;
    return { top: "Now", main, live: true };
  }
  const top = start.toDateString() === now.toDateString()
    ? "Today"
    : start.toLocaleDateString("en-US", { weekday: "short" });
  return { top, main: item.allDay === true ? "All day" : clock(start), live: false };
}

export function ThingsRow({ item, from, onRideThere, now = new Date() }: {
  readonly item: RiderOpportunity;
  readonly from: Coordinate;
  readonly onRideThere?: ((item: RiderOpportunity) => void) | undefined;
  readonly now?: Date;
}) {
  const miles = String(Math.max(1, Math.round(haversine(from, item.coordinate) / 1609.344)));
  const way = direction(from, item.coordinate);
  const post = item.startsAt === null
    ? { top: way, main: `${miles} mi`, live: false }
    : when(item, item.startsAt, now);
  const fact = [item.startsAt === null ? null : `${miles} mi ${way}`, item.note, item.reason].filter(Boolean).join(" · ");
  return (
    <li className="og-thing" data-live={post.live ? "true" : "false"}>
      <details>
        <summary>
          <span className="og-thing__when">
            <span>{post.top}</span>
            <strong>{post.main}</strong>
          </span>
          <span className="og-thing__what">
            <span className="og-thing__name">{item.name}</span>
            <span className="og-thing__fact">{fact}</span>
          </span>
          {item.imageUrl == null ? null : (
            // Provider photos are remote and decorative to the text beside them.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={item.imageUrl} alt="" width="44" height="44" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />
          )}
        </summary>
        <div className="og-thing__more">
          {item.description === null ? null : <p>{item.description}</p>}
          {item.approximatePin === true ? <p>The pin is the town centre, not the venue.</p> : null}
          <div>
            {onRideThere === undefined ? null : (
              <button type="button" className="og-secondary" onClick={() => onRideThere(item)}>
                {item.approximatePin === true ? "Ride to town" : "Ride there"}<span className="sr-only"> · {item.name}</span>
              </button>
            )}
            {item.url === null ? null : (
              <a href={item.url} target="_blank" rel="noreferrer">Details<span className="sr-only"> for {item.name}</span></a>
            )}
          </div>
          <small>{sourceName(item.sourceLabel)}{item.imageCredit == null ? "" : ` · Photo: ${item.imageCredit}`}</small>
        </div>
      </details>
    </li>
  );
}
