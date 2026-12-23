/**
 * The County Atlas's engravings: tree crowns for woods and furrows for fields.
 * Drawn as pixels (no canvas, no asset) like the ride's pins, and tiling at every
 * edge. The marks are see-through ink, so one image works on any ground colour.
 */
import { ATLAS_FIELDS_IMAGE_ID, ATLAS_WOODS_IMAGE_ID } from "@/infrastructure/map/day-terrain-style";
import type { MarkerImage } from "./marker-images";

const PIXEL_RATIO = 2;
type Ink = readonly [number, number, number, number];

/** The same small numbers every time: a map must not reshuffle its trees between loads. */
function scatter(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

function sheet(size: number): { readonly data: Uint8Array; readonly put: (x: number, y: number, ink: Ink) => void } {
  const data = new Uint8Array(size * size * 4);
  const put = (x: number, y: number, [r, g, b, a]: Ink): void => {
    const at = ((((Math.round(y) % size) + size) % size) * size + (((Math.round(x) % size) + size) % size)) * 4;
    const under = data[at + 3]! / 255;
    const over = a / 255;
    const alpha = over + under * (1 - over);
    if (alpha === 0) return;
    [r, g, b].forEach((value, channel) => { data[at + channel] = Math.round((value * over + data[at + channel]! * under * (1 - over)) / alpha); });
    data[at + 3] = Math.round(alpha * 255);
  };
  return { data, put };
}

function woods(night: boolean): MarkerImage {
  const size = 144;
  const { data, put } = sheet(size);
  const next = scatter(night ? 7 : 11);
  const shade: Ink = night ? [6, 18, 13, 150] : [38, 66, 34, 150];
  const leaf: Ink = night ? [44, 84, 62, 255] : [104, 139, 72, 255];
  const light: Ink = night ? [72, 116, 86, 255] : [158, 184, 104, 255];
  const crowns = Array.from({ length: 95 }, () => ({ x: next() * size, y: next() * size, r: 4.5 + next() * 3.5 })).sort((a, b) => a.y - b.y);
  for (const { x, y, r } of crowns) {
    const reach = Math.ceil(r) + 4;
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        // A crown's edge is leafy, not round.
        const edge = r * (1 + 0.13 * Math.sin(Math.atan2(dy, dx) * 6 + x));
        const cast = Math.hypot(dx - 2.2, dy - 2.6);
        if (cast < edge) put(x + dx, y + dy, shade);
      }
    }
    for (let dy = -reach; dy <= reach; dy += 1) {
      for (let dx = -reach; dx <= reach; dx += 1) {
        const edge = r * (1 + 0.13 * Math.sin(Math.atan2(dy, dx) * 6 + x));
        const far = Math.hypot(dx, dy);
        if (far >= edge) continue;
        put(x + dx, y + dy, far > edge - 1.1 ? [shade[0], shade[1], shade[2], 200] : Math.hypot(dx + r * 0.32, dy + r * 0.36) < r * 0.5 ? light : leaf);
      }
    }
  }
  return { id: ATLAS_WOODS_IMAGE_ID, data: { width: size, height: size, data }, options: { pixelRatio: PIXEL_RATIO } };
}

function fields(night: boolean): MarkerImage {
  const size = 96;
  const { data, put } = sheet(size);
  const ink: Ink = night ? [120, 150, 108, 46] : [150, 132, 52, 74];
  for (let x = 0; x < size; x += 1) {
    for (let row = 0; row < size; row += 8) {
      // Slanted furrows: one step down for every two across, so the tile still meets itself.
      put(x, row + x / 2 + Math.sin((x / size) * Math.PI * 2) * 1.2, ink);
    }
  }
  return { id: ATLAS_FIELDS_IMAGE_ID, data: { width: size, height: size, data }, options: { pixelRatio: PIXEL_RATIO } };
}

export function createAtlasImages(night: boolean): readonly MarkerImage[] {
  return [woods(night), fields(night)];
}
