import type { RouteScene } from "@/application/map/types";

interface Pixel { x: number; y: number }
interface Frame { left: number; top: number; right: number; bottom: number }

/** Place names on actual route vertices inside the uncovered map. Run only at rest. */
export function layoutOpening(
  routes: readonly RouteScene[],
  project: (coordinate: readonly [number, number]) => Pixel,
  frame: Frame,
  zoom: number,
): readonly RouteScene[] {
  const compact = zoom < 7.5 && frame.right - frame.left < 700;
  const occupied: Pixel[] = [];
  const labels = new Map<RouteScene, RouteScene["label"]>();
  // The catalogue sends every road before the first gravel ride. Interleave
  // without disturbing proximity order within either group or line hit order.
  const roads = routes.filter(r => r.tint !== 1);
  const gravel = routes.filter(r => r.tint === 1);
  for (let i = 0; i < Math.max(roads.length, gravel.length); i++) {
    for (const route of [roads[i], gravel[i]]) {
      if (!route?.label) continue;
      const text = compact ? route.label.text.split("\n")[1] || route.label.text : route.label.text;
      const halfWidth = compact ? 60 : 100;
      const halfHeight = compact ? 18 : 29;
      const fits = ({ x, y }: Pixel) =>
        x >= frame.left + halfWidth && x <= frame.right - halfWidth &&
        y >= frame.top + halfHeight && y <= frame.bottom - halfHeight &&
        occupied.every(p => Math.abs(x - p.x) > halfWidth * 2 + 12 || Math.abs(y - p.y) > halfHeight * 2 + 24);
      const pixel = (p: { lon: number; lat: number }) => project([p.lon, p.lat]);
      const at = fits(pixel(route.label.at)) ? route.label.at : route.geometry.find(point => fits(pixel(point)));
      if (!at) continue;
      occupied.push(pixel(at));
      labels.set(route, { text, at });
    }
  }
  return routes.map(route => {
    const { label, ...line } = route;
    const placed = labels.get(route);
    return placed ? { ...line, label: placed } : label ? line : route;
  });
}
