/**
 * What the walls of a building beside a ride look like: how many floors, how wide a
 * window stands apart, in what paint. The map knows an outline, a height and
 * sometimes a kind; this is what such a building usually has, kept quiet enough
 * never to be a claim about one. The same building always gets the same walls.
 */

import type { Rgb } from "./ride-trees";
import type { Plan, Spot } from "./roof-shape";

/** 0 bare, 1 windows, 2 a shop front under windows, 3 bands of glass. The wall shader knows these numbers. */
export type FacadeMode = 0 | 1 | 2 | 3;
export interface Facade {
  readonly mode: Exclude<FacadeMode, 2>;
  readonly floors: number;
  /** Metres from one window to the next. */
  readonly bay: number;
  readonly tint: Rgb;
  /** 0 to 1, the same every time for one building. */
  readonly seed: number;
}

const BARE = /industrial|warehouse|garage|parking|hangar|shed|barn|silo|tower|storage_tank|greenhouse|farm|roof|carport|static_caravan|water|chimney|service/;
const PALE_STONE = /church|chapel|cathedral|school|university|college|hospital|public|civic|government/;
const OFFICES = /office|hospital|hotel|commercial/;
const SMALL_AREA = 28;
/** Halls this wide and low are blank inside and out. */
const HALL_AREA = 1_500;
const HALL_HEIGHT = 7;

/** Siding as houses here are painted: nearly all pale. */
const SIDING: readonly Rgb[] = [[0.86, 0.85, 0.81], [0.82, 0.8, 0.74], [0.76, 0.78, 0.78], [0.87, 0.83, 0.74], [0.72, 0.75, 0.77], [0.84, 0.84, 0.83]];
/** Main street: brick, stone, plaster. */
const TOWN: readonly Rgb[] = [[0.64, 0.5, 0.44], [0.71, 0.67, 0.61], [0.76, 0.71, 0.63], [0.58, 0.45, 0.4], [0.74, 0.73, 0.7], [0.68, 0.6, 0.52]];
const STONE: Rgb = [0.72, 0.68, 0.62];
const METAL: Rgb = [0.66, 0.69, 0.7];

const blend = (from: Rgb, to: Rgb, share: number): Rgb => [0, 1, 2].map((at) => from[at]! + (to[at]! - from[at]!) * share) as unknown as Rgb;

export function seedOf(id: string | number): number {
  let mixed = 2_166_136_261;
  for (const letter of String(id)) mixed = Math.imul(mixed ^ letter.charCodeAt(0), 16_777_619);
  mixed = Math.imul(mixed ^ (mixed >>> 15), 2_246_822_519);
  return ((mixed ^ (mixed >>> 13)) >>> 0) / 2 ** 32;
}

export function facadeOf(type: string, plan: Pick<Plan, "area">, walls: number, pitched: boolean, roof: Rgb, id: string | number): Facade {
  const seed = seedOf(id);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(seed * list.length)]!;
  const shade = 0.94 + 0.12 * ((seed * 977) % 1);
  const painted = (tint: Rgb, ofRoof: number): Rgb => blend(tint, roof, ofRoof).map((part) => Math.min(1, part * shade)) as unknown as Rgb;
  if (plan.area < SMALL_AREA || BARE.test(type)) return { mode: 0, floors: 1, bay: 6, tint: painted(pitched ? pick(SIDING) : METAL, 0.2), seed };
  if (pitched) return { mode: 1, floors: walls > 4.3 ? 2 : 1, bay: 2.9 + 0.7 * seed, tint: painted(pick(SIDING), 0.12), seed };
  if (plan.area > HALL_AREA && walls < HALL_HEIGHT) return { mode: 0, floors: 1, bay: 6, tint: painted(STONE, 0.15), seed };
  const floors = Math.min(12, Math.max(1, Math.round(walls / 3.4)));
  if (OFFICES.test(type) || floors > 3) return { mode: 3, floors, bay: 3 + 0.5 * seed, tint: painted(PALE_STONE.test(type) ? STONE : pick(TOWN), 0.08), seed };
  return { mode: 1, floors, bay: 2.9 + 0.7 * seed, tint: painted(PALE_STONE.test(type) ? STONE : pick(TOWN), 0.08), seed };
}

export interface Wall { readonly from: Spot; readonly to: Spot; readonly long: number }
/** Corners closer than this, or this little out of line, are the map's noise. */
const SAME_CORNER = 0.08;
const IN_LINE = 0.12;

/** The walls round an outline, each once and facing out: standing outside, `from` is on the left. */
export function wallsOf(ring: readonly Spot[]): readonly Wall[] {
  let spots = ring.filter(([x, y], at) => { const [px, py] = ring[(at + ring.length - 1) % ring.length]!; return Math.hypot(x - px, y - py) > SAME_CORNER; });
  spots = spots.filter(([x, y], at) => {
    const [[ax, ay], [bx, by]] = [spots[(at + spots.length - 1) % spots.length]!, spots[(at + 1) % spots.length]!];
    return Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / (Math.hypot(bx - ax, by - ay) || 1) > IN_LINE;
  });
  if (spots.length < 3) return [];
  const turned = spots.reduce((sum, [x, y], at) => { const [nx, ny] = spots[(at + 1) % spots.length]!; return sum + x * ny - nx * y; }, 0);
  if (turned > 0) spots = [...spots].reverse();
  return spots.map((from, at) => { const to = spots[(at + 1) % spots.length]!; return { from, to, long: Math.hypot(to[0] - from[0], to[1] - from[1]) }; });
}

export function insideOf(ring: readonly Spot[], x: number, y: number): boolean {
  let odd = false;
  ring.forEach(([ax, ay], at) => {
    const [bx, by] = ring[(at + 1) % ring.length]!;
    if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  });
  return odd;
}

const LEAST_FRONT = 5;
const FROM_ROAD = 60;
/** The wall a shop's window is in: the one that faces the road being ridden, or none when no road is near. */
export function frontOf(walls: readonly Wall[], road: readonly Spot[]): number | null {
  let best: { readonly at: number; readonly away: number } | null = null;
  walls.forEach(({ from, to, long }, at) => {
    if (long < LEAST_FRONT) return;
    const [mx, my] = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
    const [nx, ny] = [(from[1] - to[1]) / long, (to[0] - from[0]) / long];
    for (let nth = 1; nth < road.length; nth += 1) {
      const [[ax, ay], [bx, by]] = [road[nth - 1]!, road[nth]!];
      const along = Math.max(0, Math.min(1, ((mx - ax) * (bx - ax) + (my - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1)));
      const [dx, dy] = [ax + along * (bx - ax) - mx, ay + along * (by - ay) - my];
      const away = Math.hypot(dx, dy);
      if (away < FROM_ROAD && dx * nx + dy * ny > away * 0.6 && (best === null || away < best.away)) best = { at, away };
    }
  });
  return (best as { readonly at: number } | null)?.at ?? null;
}
