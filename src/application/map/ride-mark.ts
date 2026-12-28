/**
 * What stands for the rider on the ride map: an arrow, or a bike seen from
 * behind. Kept on the device; whoever draws it is told when it changes.
 */

export interface RideMark {
  readonly id: string;
  readonly label: string;
  /** The picture, seen from behind and above; `null` is the arrow drawn in the map's own colour. */
  readonly image: string | null;
  /** Leans with the road, as a bike does. */
  readonly leans: boolean;
}

export const RIDE_MARKS: readonly RideMark[] = [
  { id: "dart", label: "Dart", image: "/ride-marks/dart.webp", leans: false },
  { id: "adv", label: "Adventure", image: "/ride-marks/adv.webp", leans: true },
  { id: "sport", label: "Sport", image: "/ride-marks/sport.webp", leans: true },
  { id: "cruiser", label: "Cruiser", image: "/ride-marks/cruiser.webp", leans: true },
  { id: "dirt", label: "Dirt", image: "/ride-marks/dirt.webp", leans: true },
  { id: "bike", label: "Naked", image: "/ride-marks/bike.webp", leans: true },
  { id: "arrow", label: "Plain", image: null, leans: false },
];

const KEY = "ogv.ride-mark.v1";
const listeners = new Set<() => void>();
let chosen: RideMark | null = null;

export function readRideMark(): RideMark {
  if (chosen === null) {
    let id: string | null = null;
    try { id = typeof window === "undefined" ? null : window.localStorage.getItem(KEY); } catch { /* A private window: the arrow. */ }
    chosen = RIDE_MARKS.find((mark) => mark.id === id) ?? RIDE_MARKS[0]!;
  }
  return chosen;
}

export function chooseRideMark(id: string): void {
  chosen = RIDE_MARKS.find((mark) => mark.id === id) ?? RIDE_MARKS[0]!;
  try { window.localStorage.setItem(KEY, chosen.id); } catch { /* Kept for this page. */ }
  for (const listener of listeners) listener();
}

export function watchRideMark(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
