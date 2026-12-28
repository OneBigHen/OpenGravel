/**
 * The rider's mark while they ride, laid over the map instead of drawn in it: an
 * arrow, or the bike the rider picked, seen from behind.
 *
 * A mark drawn in the map takes a trip through the map's worker and lands a
 * frame or two after the camera: at 60 mph the arrow shook under the rider. This
 * one is placed in the same frame the camera moves, so it stands still while the
 * road goes by. The map keeps an unseen one, for names to stay clear of.
 */

import { readRideMark, watchRideMark, type RideMark } from "@/application/map/ride-mark";

import { createPuckImage } from "./puck-image";
import { emphasisOf, type MapPalette } from "./style";

/**
 * On screen, measured: the tilted map drew its nearer half, where the rider
 * stands, larger than its own numbers (48.6 and 26). These keep the arrow and its
 * halo the size riders had.
 */
const ARROW_PX = 60;
const HALO_RADIUS_PX = 30;
/** A bike is taller than it is wide: this square holds one the width of the road line. */
const BIKE_PX = 104;
/** Where the tyres stand in that square, from its top. */
const TYRES = 0.88;
/** A bike is a picture from behind: seen flatter, or turned further than this from up the screen, it would be wrong, so the arrow stands in. */
const BIKE_LEAST_PITCH = 30;
const BIKE_MOST_TURN = 60;
/** The bike turns into a bend a moment before the map does; that lead, drawn as lean. */
const LEAN_PER_DEGREE = 1.1;
const MOST_LEAN = 24;

export interface PuckMarker {
  paint(palette: MapPalette): void;
  /** `turn` is clockwise from the top of the screen; `pitch` lays the halo on the ground. */
  place(at: { readonly x: number; readonly y: number; readonly turn: number; readonly pitch: number; readonly strong: boolean }): void;
  hide(): void;
  remove(): void;
}

const wrapped = (degrees: number): number => ((((degrees + 180) % 360) + 360) % 360) - 180;

export function createPuckMarker(parent: HTMLElement): PuckMarker {
  const root = document.createElement("div");
  root.setAttribute("aria-hidden", "true");
  root.dataset.riderArrow = "";
  root.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;will-change:transform;visibility:hidden";
  const halo = document.createElement("div");
  const arrow = document.createElement("canvas");
  const picture = document.createElement("img");
  const box = (width: number, height: number, top: number): string => `position:absolute;left:${-width / 2}px;top:${top}px;width:${width}px;height:${height}px;max-width:none;`;
  arrow.style.cssText = box(ARROW_PX, ARROW_PX, -ARROW_PX / 2);
  picture.alt = "";
  picture.decoding = "async";
  picture.style.display = "none";
  root.append(halo, arrow, picture);
  parent.appendChild(root);

  let mark: RideMark | null = null;
  let last: Parameters<PuckMarker["place"]>[0] | null = null;
  const pictured = (): boolean => mark !== null && mark.image !== null && picture.complete && picture.naturalWidth > 0;
  const load = (): void => {
    mark = readRideMark();
    if (mark.image !== null) picture.src = mark.image;
    if (last !== null) draw(last);
  };
  // Until the picture is here, or if it never comes, the arrow stands.
  picture.addEventListener("load", () => { if (last !== null) draw(last); });

  function draw({ x, y, turn, pitch, strong }: Parameters<PuckMarker["place"]>[0]): void {
    const off = wrapped(turn);
    const bike = pictured() && pitch >= BIKE_LEAST_PITCH && (!mark!.leans || Math.abs(off) <= BIKE_MOST_TURN);
    root.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`;
    arrow.style.display = bike ? "none" : "";
    picture.style.display = bike ? "" : "none";
    const shown = bike ? picture : arrow;
    if (bike && mark!.leans) {
      picture.style.cssText = `${box(BIKE_PX, BIKE_PX, -BIKE_PX * TYRES)}transform-origin:50% ${TYRES * 100}%`;
      const lean = Math.max(-MOST_LEAN, Math.min(MOST_LEAN, off * LEAN_PER_DEGREE));
      picture.style.transform = `rotate(${lean.toFixed(2)}deg)`;
    } else {
      if (bike) picture.style.cssText = box(BIKE_PX * 0.75, BIKE_PX * 0.75, -BIKE_PX * 0.375);
      shown.style.transform = `rotate(${turn.toFixed(2)}deg)`;
    }
    // A weak fix greys the mark. See-through, the ride line showed inside it and it read as broken.
    shown.style.filter = strong ? "none" : "grayscale(0.75)";
    halo.style.transform = `scaleY(${Math.cos((pitch * Math.PI) / 180).toFixed(3)})`;
    halo.style.opacity = strong ? "0.18" : "0.08";
  }

  load();
  const unwatch = watchRideMark(load);
  return {
    paint(palette): void {
      const { data } = createPuckImage(palette);
      arrow.width = data.width;
      arrow.height = data.height;
      const context = arrow.getContext("2d");
      if (context !== null) {
        const pixels = context.createImageData(data.width, data.height);
        pixels.data.set(data.data);
        context.putImageData(pixels, 0, 0);
      }
      halo.style.cssText = `${box(HALO_RADIUS_PX * 2 * emphasisOf(palette), HALO_RADIUS_PX * 2 * emphasisOf(palette), -HALO_RADIUS_PX * emphasisOf(palette))}border-radius:50%;background:${palette.signalBlue}`;
    },
    place(at): void {
      last = at;
      root.style.visibility = "visible";
      draw(at);
    },
    hide(): void { last = null; root.style.visibility = "hidden"; },
    remove(): void { unwatch(); root.remove(); },
  };
}
