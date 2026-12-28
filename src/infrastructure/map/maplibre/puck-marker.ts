/**
 * The rider's arrow while they ride, laid over the map instead of drawn in it.
 *
 * A mark drawn in the map takes a trip through the map's worker and lands a
 * frame or two after the camera: at 60 mph the arrow shook under the rider. This
 * one is placed in the same frame the camera moves, so it stands still while the
 * road goes by. The map keeps an unseen one, for names to stay clear of.
 */

import { createPuckImage } from "./puck-image";
import { emphasisOf, type MapPalette } from "./style";

/**
 * On screen, measured: the tilted map drew its nearer half, where the rider
 * stands, larger than its own numbers (48.6 and 26). These keep the arrow and its
 * halo the size riders had.
 */
const ARROW_PX = 60;
const HALO_RADIUS_PX = 30;

export interface PuckMarker {
  paint(palette: MapPalette): void;
  /** `turn` is clockwise from the top of the screen; `pitch` lays the halo on the ground. */
  place(at: { readonly x: number; readonly y: number; readonly turn: number; readonly pitch: number; readonly strong: boolean }): void;
  hide(): void;
  remove(): void;
}

export function createPuckMarker(parent: HTMLElement): PuckMarker {
  const root = document.createElement("div");
  root.setAttribute("aria-hidden", "true");
  root.dataset.riderArrow = "";
  root.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;pointer-events:none;will-change:transform;visibility:hidden";
  const halo = document.createElement("div");
  const arrow = document.createElement("canvas");
  const centred = (size: number): string => `position:absolute;left:${-size / 2}px;top:${-size / 2}px;width:${size}px;height:${size}px;`;
  arrow.style.cssText = centred(ARROW_PX);
  root.append(halo, arrow);
  parent.appendChild(root);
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
      halo.style.cssText = `${centred(HALO_RADIUS_PX * 2 * emphasisOf(palette))}border-radius:50%;background:${palette.signalBlue}`;
    },
    place({ x, y, turn, pitch, strong }): void {
      root.style.transform = `translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,0)`;
      root.style.visibility = "visible";
      arrow.style.transform = `rotate(${turn.toFixed(2)}deg)`;
      // A weak fix greys the arrow. See-through, the ride line showed inside it and it read as broken.
      arrow.style.filter = strong ? "none" : "grayscale(0.75)";
      halo.style.transform = `scaleY(${Math.cos((pitch * Math.PI) / 180).toFixed(3)})`;
      halo.style.opacity = strong ? "0.18" : "0.08";
    },
    hide(): void { root.style.visibility = "hidden"; },
    remove(): void { root.remove(); },
  };
}
