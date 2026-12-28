/**
 * The nearest hospitals with an emergency room, from a list the app carries
 * (`infra/places/build-emergency-rooms.py`), so it answers with no signal.
 * The list can be behind the world: 911 knows which one is open and best.
 */

import { haversine } from "@/domain/geometry/analysis";
import { bearingDegrees, compassDirection } from "@/domain/geometry/nearest-road";
import type { Coordinate } from "@/domain/ride/types";
import { formatRoadDistance } from "./emergency-card";

type ListedRoom = readonly [name: string, lat: number, lon: number, phone: string];
export interface EmergencyRoomList { readonly asOf: string; readonly rooms: readonly ListedRoom[] }

export interface EmergencyRoom {
  readonly name: string;
  readonly coordinate: Coordinate;
  /** "14 mi northeast", in a straight line. */
  readonly away: string;
  /** Ten digits, or `null` when nobody has written it down. */
  readonly phone: string | null;
}

/** Further than this, a name on a list helps nobody. */
export const EMERGENCY_ROOM_MILES = 150;
const REACH_METERS = EMERGENCY_ROOM_MILES * 1609.344;

/** The app's own list, loaded when a card first asks. */
export async function loadEmergencyRooms(): Promise<EmergencyRoomList> {
  return (await import("./emergency-rooms.data.json")).default as unknown as EmergencyRoomList;
}

export function nearestEmergencyRooms(at: Coordinate, { rooms }: EmergencyRoomList, most = 2): readonly EmergencyRoom[] {
  return rooms
    .map((room) => ({ room, meters: haversine(at, { lat: room[1], lon: room[2] }) }))
    .filter(({ meters }) => meters <= REACH_METERS)
    .sort((a, b) => a.meters - b.meters)
    .slice(0, most)
    .map(({ room: [name, lat, lon, phone], meters }) => ({
      name, coordinate: { lat, lon }, phone: phone === "" ? null : phone,
      away: `${formatRoadDistance(meters)} ${compassDirection(bearingDegrees(at, { lat, lon }))}`,
    }));
}
