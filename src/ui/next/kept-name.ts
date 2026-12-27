/**
 * What the ride on screen was called, for when it comes back on its own.
 * Rides side by side are named after roads that tell them apart; the one ride
 * kept from last time has nobody beside it and would get another name, which
 * reads as another ride.
 */

const KEY = "og-ride-name";

/** Remembers the name of the ride with this line. */
export function keepName(line: string, name: string): void {
  try {
    const next = JSON.stringify([line, name]);
    if (localStorage.getItem(KEY) !== next) localStorage.setItem(KEY, next);
  } catch { /* Not kept: it is named after its own roads, as before. */ }
}

/** The name the ride with this line had, if it is the one remembered. */
export function keptName(line: string): string | null {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return Array.isArray(kept) && kept[0] === line && typeof kept[1] === "string" && kept[1] !== "" ? kept[1] : null;
  } catch { return null; }
}
