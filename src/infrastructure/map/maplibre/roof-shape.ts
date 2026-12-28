/**
 * Pitched roofs for a house: its outline cut into the one, two or three blocks it
 * is built of, a ridge along each, a wing's ridge running into the main one. The
 * map only knows outlines, so this is what a house of that shape usually has,
 * never a claim about one; a shop, a hall or a crooked outline keeps its flat top.
 * Pure, so the rule is tested without a map.
 */

export type Spot = readonly [number, number];

const LEAST_AREA = 45;
const MOST_AREA = 420;
/** A rectangle this full of house is one block. */
const ONE_BLOCK = 0.88;
/** The blocks must be nearly all of the house, or it has a shape this does not know. */
const LEAST_COVER = 0.82;
const MOST_BLOCKS = 3;
const LEAST_WING = 9;
const EAVES = 0.35;
/** Seven in twelve, a usual American pitch, over half the short side. */
const PITCH = 0.55;
/** The eaves hang this far under the walls' top, and the roof is clear of it where the wall stands. */
const LIP = -0.08;
const MOST_RISE = 3.6;
/** Nearly square houses have four slopes. */
const SQUARE = 1.18;
/** Outline corners closer than this in a line are one line of the plan. */
const SAME_LINE = 0.5;
const MOST_LINES = 14;

export interface RoofShape {
  /** Corners of the eaves, going round, the first two along the ridge. Metres. */
  readonly eaves: readonly [Spot, Spot, Spot, Spot];
  readonly ridge: readonly [Spot, Spot];
  readonly rise: number;
}
/** `[left, top, right, bottom]` in the turned plan. */
type Rect = readonly [number, number, number, number];
/** The blocks of a building, the largest first, in a plan turned by `angle`. */
export interface Plan { readonly angle: number; readonly area: number; readonly blocks: readonly Rect[]; /** How much of the building the blocks are. */ readonly cover: number }

export const areaOf = (ring: readonly Spot[]): number => Math.abs(ring.reduce((sum, [x, y], at) => {
  const [nextX, nextY] = ring[(at + 1) % ring.length]!;
  return sum + x * nextY - nextX * y;
}, 0)) / 2;
const sizeOf = ([left, top, right, bottom]: Rect): number => (right - left) * (bottom - top);

const linesOf = (values: readonly number[]): readonly number[] =>
  [...values].sort((a, b) => a - b).reduce<number[]>((lines, value) => (lines.length === 0 || value - lines.at(-1)! > SAME_LINE ? [...lines, value] : lines), []);

function inside(ring: readonly Spot[], x: number, y: number): boolean {
  let odd = false;
  ring.forEach(([ax, ay], at) => {
    const [bx, by] = ring[(at + 1) % ring.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  });
  return odd;
}

/** The largest rectangles that fit in the outline, one after the other. */
function blocksIn(ring: readonly Spot[]): readonly Rect[] {
  const [across, down] = [linesOf(ring.map(([x]) => x)), linesOf(ring.map(([, y]) => y))];
  if (across.length > MOST_LINES || down.length > MOST_LINES) return [];
  const free = down.slice(1).map((bottom, row) => across.slice(1).map((right, column) => inside(ring, (across[column]! + right) / 2, (down[row]! + bottom) / 2)));
  const blocks: Rect[] = [];
  while (blocks.length < MOST_BLOCKS) {
    let best: { readonly rect: Rect; readonly cells: readonly [number, number, number, number] } | null = null;
    for (let top = 0; top < free.length; top += 1) {
      for (let left = 0; left < across.length - 1; left += 1) {
        let widest = across.length - 1;
        for (let bottom = top; bottom < free.length; bottom += 1) {
          let right = left;
          while (right < widest && free[bottom]![right]) right += 1;
          widest = right;
          if (widest === left) break;
          const rect: Rect = [across[left]!, down[top]!, across[widest]!, down[bottom + 1]!];
          if (best === null || sizeOf(rect) > sizeOf(best.rect)) best = { rect, cells: [left, top, widest, bottom] };
        }
      }
    }
    if (best === null || sizeOf(best.rect) < LEAST_WING) break;
    blocks.push(best.rect);
    const [left, top, right, bottom] = best.cells;
    for (let row = top; row <= bottom; row += 1) for (let column = left; column < right; column += 1) free[row]![column] = false;
  }
  return blocks;
}

/** `ring` is an outline in metres. */
export function planOf(ring: readonly Spot[]): Plan | null {
  const area = areaOf(ring);
  if (ring.length < 4 || area < 1) return null;
  let best: { readonly angle: number; readonly rect: Rect; readonly turned: readonly Spot[] } | null = null;
  for (let at = 0; at < ring.length; at += 1) {
    const [[ax, ay], [bx, by]] = [ring[at]!, ring[(at + 1) % ring.length]!];
    if (Math.hypot(bx - ax, by - ay) < 1) continue;
    const angle = Math.atan2(by - ay, bx - ax);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = ring.map(([x, y]): Spot => [x * cos + y * sin, y * cos - x * sin]);
    const [xs, ys] = [turned.map(([x]) => x), turned.map(([, y]) => y)];
    const rect: Rect = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
    if (best === null || sizeOf(rect) < sizeOf(best.rect) - 0.01) best = { angle, rect, turned };
  }
  if (best === null) return null;
  if (area / sizeOf(best.rect) >= ONE_BLOCK) return { angle: best.angle, area, blocks: [best.rect], cover: 1 };
  const blocks = blocksIn(best.turned);
  return { angle: best.angle, area, blocks, cover: blocks.reduce((sum, rect) => sum + sizeOf(rect), 0) / area };
}

/** One roof over `rect`, its ridge along x when `along`. */
function roofOver([left, top, right, bottom]: Rect, along: boolean, hipped: boolean, most: number, angle: number): RoofShape {
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const back = (x: number, y: number): Spot => [x * cos - y * sin, x * sin + y * cos];
  const short = along ? bottom - top : right - left;
  const [x0, y0, x1, y1] = [left - EAVES, top - EAVES, right + EAVES, bottom + EAVES];
  const hip = hipped ? short * 0.38 : 0;
  const [middleX, middleY] = [(x0 + x1) / 2, (y0 + y1) / 2];
  return {
    eaves: along ? [back(x0, y0), back(x1, y0), back(x1, y1), back(x0, y1)] : [back(x1, y0), back(x1, y1), back(x0, y1), back(x0, y0)],
    ridge: along ? [back(x0 + hip, middleY), back(x1 - hip, middleY)] : [back(middleX, y0 + hip), back(middleX, y1 - hip)],
    rise: Math.min(most, (short / 2) * PITCH),
  };
}

/** A wing against the long side of the main block, its roof run in under the main ridge; any other wing stays its own size. */
function runIn(wing: Rect, main: Rect, mainAlong: boolean): { readonly rect: Rect; readonly along: boolean } {
  const [left, top, right, bottom] = wing;
  const touches = (a: number, b: number): boolean => Math.abs(a - b) < SAME_LINE * 2;
  // Past the end of the main block there is no roof to run in under.
  const within = (from: number, to: number, low: number, high: number): boolean => from > low - SAME_LINE && to < high + SAME_LINE;
  if (mainAlong && within(left, right, main[0], main[2])) {
    const ridge = (main[1] + main[3]) / 2;
    if (touches(top, main[3])) return { rect: [left, ridge, right, bottom], along: false };
    if (touches(bottom, main[1])) return { rect: [left, top, right, ridge], along: false };
  } else if (!mainAlong && within(top, bottom, main[1], main[3])) {
    const ridge = (main[0] + main[2]) / 2;
    if (touches(left, main[2])) return { rect: [ridge, top, right, bottom], along: true };
    if (touches(right, main[0])) return { rect: [left, top, ridge, bottom], along: true };
  }
  return { rect: wing, along: right - left >= bottom - top };
}

/** The roofs of a house, the main one first; none for a building that keeps its flat top. */
export function roofsOf(plan: Plan): readonly RoofShape[] {
  const { angle, area, blocks, cover } = plan;
  const main = blocks[0];
  if (main === undefined || area < LEAST_AREA || area > MOST_AREA || cover < LEAST_COVER) return [];
  const [wide, deep] = [main[2] - main[0], main[3] - main[1]];
  const along = wide >= deep;
  const [long, short] = along ? [wide, deep] : [deep, wide];
  if (short < 4) return [];
  const first = roofOver(main, along, blocks.length === 1 && long / short < SQUARE, MOST_RISE, angle);
  return [first, ...blocks.slice(1).map((wing) => {
    const { rect, along: own } = runIn(wing, main, along);
    return roofOver(rect, own, false, first.rise * 0.94, angle);
  })];
}

/** Six flat pieces, eighteen corners: each `[x, y, height above the walls, normal x, y, z]`. */
export function roofCorners({ eaves: [a, b, c, d], ridge: [r, s], rise }: RoofShape): readonly (readonly number[])[] {
  const up = ([x, y]: Spot, height: number): readonly [number, number, number] => [x, y, height];
  const [A, B, C, D, R, S] = [up(a, LIP), up(b, LIP), up(c, LIP), up(d, LIP), up(r, rise), up(s, rise)];
  return ([[A, B, S], [A, S, R], [C, D, R], [C, R, S], [B, C, S], [D, A, R]] as const).flatMap(([one, two, three]) => {
    const [ux, uy, uz] = [two[0] - one[0], two[1] - one[1], two[2] - one[2]];
    const [vx, vy, vz] = [three[0] - one[0], three[1] - one[1], three[2] - one[2]];
    const cross = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx] as const;
    const long = Math.hypot(...cross) || 1;
    // Outward is up, and for an upright gable end away from the middle of the house.
    const middle = [(r[0] + s[0]) / 2, (r[1] + s[1]) / 2] as const;
    const facing = cross[2] / long + 0.001 * (cross[0] * (one[0] - middle[0]) + cross[1] * (one[1] - middle[1])) / long;
    const turn = (facing < 0 ? -1 : 1) / long;
    return [one, two, three].map((corner) => [...corner, cross[0] * turn, cross[1] * turn, cross[2] * turn]);
  });
}
