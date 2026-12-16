import type { PlaceMatch } from "@/application/geocoding/place-search";
import { METERS_PER_MILE as MI, type AlongStop } from "@/application/map-layers";
import { openingAt } from "@/application/places/opening-hours";
import { haversine } from "@/domain/geometry/analysis";
import type { Coordinate } from "@/domain/ride/types";
import { detourMinutes, remainingPaceMetersPerSecond } from "@/ui/ride/along-ride-places";

interface Trip {
  readonly departure: number;
  readonly meters: number;
  readonly seconds: number;
  readonly range: number | null;
  readonly sunset: number | null;
}

export interface StopRow {
  place: PlaceMatch;
  mile: number;
  extra: number | null;
  arrival: number | null;
  open: boolean | undefined;
  hours: string;
  reason: string;
  beyondRange?: boolean;
  onwardOutOfRange?: boolean;
  /** One extra line under the row (a food run's happy-hour specials). */
  note?: string;
  /** Where to ride on to afterwards (a sunset run's happy hour). */
  then?: string;
  /** The place `then` names: "Make an evening of it" rides there by way of this one. */
  thenPlace?: PlaceMatch;
  /** A sun run's overlook: when the show is over and the rider leaves it (epoch ms). */
  doneMs?: number;
  /** When to leave for it (a sunset run's "leave by", epoch ms): Directions plans the ride for then. */
  leaveAtMs?: number;
  /** A sun run's overlook: when to be there (epoch ms); Directions plans the ride to arrive then. */
  arriveByMs?: number;
}

function availability(open: boolean | undefined) {
  return open === false ? 2 : open === undefined ? 1 : 0;
}

export function rankNearby(places: readonly PlaceMatch[], at: Coordinate, now: number): StopRow[] {
  return places.map((place) => {
    const open = openingAt(place.hours, now)?.open ?? place.openNow;
    return {
      place, mile: haversine(place.coordinate, at) / MI, extra: null, arrival: null, open,
      hours: open === undefined ? "Hours unknown" : open ? "Open now" : "Closed now",
      reason: open ? "Closest open spot" : open === false ? "" : "Closest with unconfirmed hours",
    };
  }).sort((a, b) => availability(a.open) - availability(b.open) || a.mile - b.mile);
}

export function rankAlong(stops: readonly AlongStop[], category: string, trip: Trip): StopRow[] {
  const pace = remainingPaceMetersPerSecond(trip.meters, trip.seconds);
  const dusk = trip.sunset !== null && trip.sunset > trip.departure && trip.sunset < trip.departure + trip.seconds * 1000
    ? trip.sunset : null;
  const target = dusk ?? trip.departure + trip.seconds * 1000;
  const rows = stops.flatMap(({ feature, alongMeters, offMeters }) => {
    if (feature.geometry.type !== "Point") return [];
    const [lon, lat] = feature.geometry.coordinates;
    const place = { id: feature.id, name: feature.name, label: feature.name, coordinate: { lon, lat },
      context: feature.detail ?? "", provider: "places", ...(feature.hours ? { hours: feature.hours } : {}) };
    const extra = detourMinutes(offMeters, pace);
    const arrival = pace === null ? null : trip.departure + (alongMeters + offMeters) / pace * 1000;
    const schedule = arrival === null ? null : openingAt(feature.hours, arrival);
    const open = schedule?.open;
    const hours = schedule === null ? "Hours unknown" : !open ? "Closed by then"
      : schedule.until ? `Open till ${schedule.until}` : "Open on arrival";
    const mile = alongMeters / MI;
    const lodging = category === "lodging";
    const reason = lodging ? (dusk ? "Best fit for sunset" : "Best fit for the finish")
      : extra === 0 ? "Right on your route" : open ? "Short detour and open when you arrive" : "Smallest detour";
    // Compare minutes off the line, or minutes from the end of the riding day.
    const score = (extra ?? offMeters / MI) + (lodging
      ? (arrival === null ? (trip.meters - alongMeters) / MI : Math.abs(target - arrival) / 60_000)
      : 0);
    return [{ place, mile, extra, arrival, hours, open, reason, score, beyondRange: false, onwardOutOfRange: false, access: offMeters / MI, reach: mile + offMeters / MI, priority: 0 }];
  }).sort((a, b) => a.mile - b.mile);

  const range = trip.range;
  if (category === "gas" && range !== null) {
    // Assume a full tank at departure. A listed pump is never a guarantee of supply.
    const candidates = rows.filter(row => row.open !== false);
    const finish = trip.meters / MI;
    // Work backwards so a pump counts only if it can reach the finish or a pump
    // that can. A rider can skip a listed pump with a long access leg.
    for (let index = candidates.length - 1; index >= 0; index--) {
      const row = candidates[index]!;
      const next = candidates.slice(index + 1).find(candidate =>
        !candidate.onwardOutOfRange && row.access + candidate.reach - row.mile <= range);
      row.onwardOutOfRange = !next && row.access + finish - row.mile > range;

      const listed = next ?? (row.onwardOutOfRange ? candidates[index + 1] : undefined);
      const routeGap = Math.max(0, (listed?.mile ?? finish) - row.mile);
      const gap = routeGap < 0.5 ? "under 1" : Math.round(routeGap);
      const leg = listed ? `${next ? "Reachable gas" : "Next listed gas"} in ${gap} mi` : `${gap} mi to finish`;
      if (row.reach > range) {
        row.beyondRange = true;
        row.priority = 2;
        row.reason = `Beyond your ${range} mi range from the start`;
      } else if (row.onwardOutOfRange) {
        row.priority = 1;
        row.reason = row.access + (listed?.reach ?? finish) - row.mile > range
          ? `${leg}. With detours, that’s beyond your ${range} mi range even after a fill.`
          : `No listed fuel plan reaches the finish within your ${range} mi range.`;
      } else if ((next?.reach ?? finish) > range) {
        row.priority = -1;
        row.reason = `${row.open ? "Fill here." : "Check hours before filling here."} ${leg}, past your ${range} mi range from the start`;
      } else {
        row.reason = `${leg} · ${range} mi range`;
      }
    }
  }
  return rows.sort((a, b) => Number(a.open === false) - Number(b.open === false)
    || a.priority - b.priority || a.score + availability(a.open) * 3 - b.score - availability(b.open) * 3
    || a.mile - b.mile);
}
