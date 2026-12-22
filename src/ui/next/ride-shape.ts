import type { SurfaceRun, SurfaceRunKind } from "@/application/roads/engine-road-evidence";
import type { Coordinate } from "@/domain/ride/types";

export interface ShapePiece {
  readonly kind: SurfaceRunKind;
  readonly path: string;
}

const SIZE = 100;
const PAD = 5;

/**
 * A ride's outline in a 100 by 100 box, cut where its surface changes. A line
 * with no surface answer is one `unknown` piece: it never reads as paved.
 */
export function rideShape(line: readonly Coordinate[], runs: readonly SurfaceRun[] | undefined): readonly ShapePiece[] {
  const first = line[0];
  if (first === undefined || line.length < 2) return [];
  const squeeze = Math.cos((first.lat * Math.PI) / 180);
  const flat = line.map((point) => [point.lon * squeeze, -point.lat] as const);
  const xs = flat.map(([x]) => x);
  const ys = flat.map(([, y]) => y);
  // reduce, not spread: a long ride has more points than a call takes arguments.
  const low = (values: readonly number[]): number => values.reduce((a, b) => Math.min(a, b), Infinity);
  const high = (values: readonly number[]): number => values.reduce((a, b) => Math.max(a, b), -Infinity);
  const [left, top, width, height] = [low(xs), low(ys), high(xs) - low(xs), high(ys) - low(ys)];
  const scale = (SIZE - PAD * 2) / Math.max(width, height, 1e-9);
  const dx = (SIZE - width * scale) / 2;
  const dy = (SIZE - height * scale) / 2;
  const points = flat.map(([x, y]) => [(x - left) * scale + dx, (y - top) * scale + dy] as const);
  const along = [0];
  for (let i = 1; i < points.length; i += 1) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const total = along.at(-1)!;
  const at = (share: number): { readonly point: readonly [number, number]; readonly index: number } => {
    const target = Math.max(0, Math.min(1, share)) * total;
    let index = 1;
    while (index < along.length - 1 && along[index]! < target) index += 1;
    const span = along[index]! - along[index - 1]!;
    const t = span === 0 ? 0 : (target - along[index - 1]!) / span;
    const [a, b] = [points[index - 1]!, points[index]!];
    return { point: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], index };
  };
  const pieces = runs === undefined || runs.length === 0 ? [{ kind: "unknown" as const, from: 0, to: 1 }] : runs;
  return pieces.filter((run) => run.to > run.from).map((run) => {
    const start = at(run.from);
    const end = at(run.to);
    let last = start.point;
    let path = `M${last[0].toFixed(1)} ${last[1].toFixed(1)}`;
    for (const point of [...points.slice(start.index, end.index), end.point]) {
      // Under a unit apart is invisible at card size and only makes the page heavier.
      if (point !== end.point && Math.hypot(point[0] - last[0], point[1] - last[1]) < 1) continue;
      path += `L${point[0].toFixed(1)} ${point[1].toFixed(1)}`;
      last = point;
    }
    return { kind: run.kind, path };
  });
}
