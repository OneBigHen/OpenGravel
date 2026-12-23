/**
 * Heights on the map in feet, like every other height in the app. The tiles
 * carry metres and the hosted style prints them as metres, so "250 m" sat on a
 * map whose turns are in feet and miles. To the nearest ten: the contour itself
 * is no finer than that.
 */

const FEET_PER_METER = 3.28084;
const FEET: unknown = ["concat",
  ["to-string", ["*", 10, ["round", ["/", ["*", ["to-number", ["get", "ele"]], FEET_PER_METER], 10]]]],
  " ft"];

export function contoursInFeet<L extends { id: string; layout?: Record<string, unknown> }>(layers: readonly L[]): L[] {
  return layers.map((layer) => layer.id === "contour-label"
    ? { ...layer, layout: { ...layer.layout, "text-field": FEET } }
    : layer);
}
