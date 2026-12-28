/**
 * A pitched roof for a house: the tightest rectangle around its outline, a ridge
 * along the long way. The map only knows outlines, so this is what a house of
 * that size usually has, never a claim about one; a shop, a barn-sized hall or a
 * crooked outline keeps its flat top. Pure, so the rule is tested without a map.
 */

export type Spot = readonly [number, number];

const LEAST_AREA = 45;
const MOST_AREA = 330;
/** A rectangle this full of house is one block; an L of two wings is not. */
const LEAST_FILL = 0.66;
const EAVES = 0.35;
/** Seven in twelve, a usual American pitch, over half the short side. */
const PITCH = 0.55;
const MOST_RISE = 3.6;
/** Nearly square houses have four slopes. */
const SQUARE = 1.18;

export interface RoofShape {
  /** Corners of the eaves, going round, the first two along the ridge. Metres. */
  readonly eaves: readonly [Spot, Spot, Spot, Spot];
  readonly ridge: readonly [Spot, Spot];
  readonly rise: number;
}

const areaOf = (ring: readonly Spot[]): number => Math.abs(ring.reduce((sum, [x, y], at) => {
  const [nextX, nextY] = ring[(at + 1) % ring.length]!;
  return sum + x * nextY - nextX * y;
}, 0)) / 2;

/** `ring` is an outline in metres; `null` for one that keeps its flat top. */
export function roofShape(ring: readonly Spot[]): RoofShape | null {
  const area = areaOf(ring);
  if (ring.length < 4 || area < LEAST_AREA || area > MOST_AREA) return null;
  let best: { readonly box: number; readonly angle: number; readonly low: Spot; readonly high: Spot } | null = null;
  for (let at = 0; at < ring.length; at += 1) {
    const [[ax, ay], [bx, by]] = [ring[at]!, ring[(at + 1) % ring.length]!];
    if (Math.hypot(bx - ax, by - ay) < 1) continue;
    const angle = Math.atan2(by - ay, bx - ax);
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    const turned = ring.map(([x, y]): Spot => [x * cos + y * sin, y * cos - x * sin]);
    const low: Spot = [Math.min(...turned.map(([x]) => x)), Math.min(...turned.map(([, y]) => y))];
    const high: Spot = [Math.max(...turned.map(([x]) => x)), Math.max(...turned.map(([, y]) => y))];
    const box = (high[0] - low[0]) * (high[1] - low[1]);
    if (best === null || box < best.box - 0.01) best = { box, angle, low, high };
  }
  if (best === null || area / best.box < LEAST_FILL) return null;
  const { angle, low, high } = best;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const back = (x: number, y: number): Spot => [x * cos - y * sin, x * sin + y * cos];
  const [wide, deep] = [high[0] - low[0], high[1] - low[1]];
  const along = wide >= deep;
  const [long, short] = along ? [wide, deep] : [deep, wide];
  if (short < 4) return null;
  const [x0, y0, x1, y1] = [low[0] - EAVES, low[1] - EAVES, high[0] + EAVES, high[1] + EAVES];
  const hip = long / short < SQUARE ? short * 0.38 : 0;
  const [middleX, middleY] = [(x0 + x1) / 2, (y0 + y1) / 2];
  return {
    eaves: along ? [back(x0, y0), back(x1, y0), back(x1, y1), back(x0, y1)] : [back(x1, y0), back(x1, y1), back(x0, y1), back(x0, y0)],
    ridge: along ? [back(x0 + hip, middleY), back(x1 - hip, middleY)] : [back(middleX, y0 + hip), back(middleX, y1 - hip)],
    rise: Math.min(MOST_RISE, (short / 2) * PITCH),
  };
}

/** Six flat pieces, eighteen corners: each `[x, y, height above the walls, normal x, y, z]`. */
export function roofCorners({ eaves: [a, b, c, d], ridge: [r, s], rise }: RoofShape): readonly (readonly number[])[] {
  const up = ([x, y]: Spot, height: number): readonly [number, number, number] => [x, y, height];
  const [A, B, C, D, R, S] = [up(a, -0.2), up(b, -0.2), up(c, -0.2), up(d, -0.2), up(r, rise), up(s, rise)];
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
