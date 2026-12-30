/**
 * The road as a rider sees it, close up: its real number of lanes, the paint
 * between them, turn arrows, marked crossings, traffic lights and stop signs.
 *
 * All of it is OpenStreetMap's, from our own small tile build
 * (`infra/maps/road-detail.yml`). Nothing is guessed: lane paint only where the
 * lanes are recorded, asphalt only where the surface is, a zebra only where the
 * crossing is recorded as marked.
 */

import { ROADS_BOX } from "@/application/map/road-tiles";
import type { BasemapLook } from "@/infrastructure/map/night-contrast-style";

import { rideRoadInk } from "./ride-scenery";
import type { SunTone } from "./sun-lighting";

export const ROAD_DETAIL_SOURCE_ID = "og-road-detail";

export function roadDetailSourceSpec(tiles: string): Readonly<Record<string, unknown>> {
  return { type: "vector", tiles: [tiles], minzoom: 14, maxzoom: 14, bounds: [ROADS_BOX.west, ROADS_BOX.south, ROADS_BOX.east, ROADS_BOX.north] };
}

/** Screen points to a metre at zoom 14 and 40° north; each zoom doubles it. */
const PER_METRE = 0.2733;
const LANE_M = 3.4;
const PAVED = ["paved", "asphalt", "concrete", "concrete:plates", "concrete:lanes", "chipseal"];
const UNPAVED = ["unpaved", "gravel", "fine_gravel", "compacted", "dirt", "earth", "ground", "grass", "sand", "mud", "pebblestone"];

type Expression = readonly unknown[] | number;

const LANES: Expression = ["coalesce", ["get", "lanes"], ["case", ["in", ["coalesce", ["get", "oneway"], "no"], ["literal", ["yes", "-1"]]], 1, 2]];
/** Lanes against the way the line is drawn; unrecorded on a two-way road, half of them. */
const BACK: Expression = ["coalesce", ["get", "back"], ["floor", ["/", LANES, 2]]];
/** Travel against the way the line is drawn (`oneway=-1`): left and right change places. */
const AGAINST: Expression = ["==", ["get", "oneway"], "-1"];
const ONE_WAY: Expression = ["in", ["coalesce", ["get", "oneway"], "no"], ["literal", ["yes", "-1"]]];
const TWO_WAY: Expression = ["!", ONE_WAY];
const OPEN_AIR: Expression = ["!", ["has", "tunnel"]];
const UNMARKED: Expression = ["==", ["coalesce", ["get", "marks"], ""], "no"];
/**
 * Paint is claimed only where somebody counted the lanes, never on dirt, and on
 * a minor road only where the pavement or the paint itself is recorded.
 */
const MARKED: Expression = ["all", OPEN_AIR, ["has", "lanes"], ["!", UNMARKED], ["!", ["in", ["coalesce", ["get", "surface"], ""], ["literal", UNPAVED]]],
  ["any",
    ["in", ["get", "class"], ["literal", ["motorway", "motorway_link", "trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link"]]],
    ["in", ["coalesce", ["get", "surface"], ""], ["literal", PAVED]],
    ["==", ["coalesce", ["get", "marks"], ""], "yes"]]];

/** A length on the ground as screen points at every zoom, never thinner than `least`. */
function metres(length: Expression, least?: number): Expression {
  const at = (zoom: number): Expression => {
    const points = ["*", length, PER_METRE * 2 ** (zoom - 14)];
    return least === undefined ? points : ["max", least, points];
  };
  return ["interpolate", ["exponential", 2], ["zoom"], ...[14, 16, 18, 20, 22].flatMap((zoom) => [zoom, at(zoom)])];
}

function paint(id: string, filter: Expression, color: unknown, width: number, offset: Expression, more: Record<string, unknown> = {}): Readonly<Record<string, unknown>> {
  return {
    id, type: "line", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "road", minzoom: 15, filter,
    paint: { "line-color": color, "line-width": metres(width, 0.8), "line-offset": metres(offset), ...more },
  };
}

const LANE_LINES = [1, 2, 3, 4, 5] as const;
const TURN_IDS = ["og-detail-turn", "og-detail-turn-forward", "og-detail-turn-back"] as const;

export const ROAD_DETAIL_LAYER_IDS: readonly string[] = [
  "og-detail-shoulder", "og-detail-surface", "og-detail-centre", "og-detail-edge-left", "og-detail-edge-right",
  ...LANE_LINES.map((nth) => `og-detail-lane-${nth}`), "og-detail-crossing", ...TURN_IDS, "og-detail-control",
];

export function roadDetailLayerSpecs(look: BasemapLook, tone: SunTone): readonly Readonly<Record<string, unknown>>[] {
  const ink = rideRoadInk(look, tone);
  const night = look === "night";
  const white = night ? "#aab4b8" : "#ffffff";
  const yellow = night ? "#a8892f" : "#f2b825";
  const surface = ["match", ["coalesce", ["get", "surface"], ""], PAVED, ink.asphalt, UNPAVED, ink.gravel, ink.road];
  const wide = (extra: Expression): Expression => metres(["+", ["*", LANES, LANE_M], extra]);
  const half: Expression = ["*", LANES, LANE_M / 2];
  const turn = (id: string, tag: string, filter: Expression, rotate: unknown): Readonly<Record<string, unknown>> => ({
    id, type: "symbol", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "road", minzoom: 16,
    filter: ["all", OPEN_AIR, ["!", UNMARKED], ["has", tag], filter],
    layout: {
      "symbol-placement": "line-center",
      "icon-image": ["concat", "og-turn|", ["to-string", LANES], "|", ["get", tag]],
      // Drawn pointing up; turned to point along the line.
      "icon-rotate": rotate, "icon-rotation-alignment": "map", "icon-pitch-alignment": "map",
      "icon-allow-overlap": true, "icon-ignore-placement": true,
      // One lane of the picture is 24 points: scaled to a lane of the road.
      "icon-size": ["interpolate", ["exponential", 2], ["zoom"], 14, (LANE_M * PER_METRE) / 24, 22, (LANE_M * PER_METRE * 256) / 24],
    },
    paint: { "icon-opacity": night ? 0.6 : 0.92 },
  });
  const layout = { "line-cap": "round", "line-join": "round" };
  return [
    { id: "og-detail-shoulder", type: "line", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "road", minzoom: 15, filter: OPEN_AIR, layout, paint: { "line-color": ink.shoulder, "line-width": wide(["match", ["get", "class"], ["motorway", "trunk"], 4, ["primary", "secondary"], 2, 1.2]) } },
    { id: "og-detail-surface", type: "line", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "road", minzoom: 15, filter: OPEN_AIR, layout, paint: { "line-color": surface, "line-width": wide(0) } },
    paint("og-detail-centre", ["all", MARKED, TWO_WAY, [">=", LANES, 2]], yellow, 0.3, ["*", ["-", BACK, ["/", LANES, 2]], LANE_M]),
    // A one-way road has its yellow line on the driver's left and white on the right.
    paint("og-detail-edge-left", MARKED, ["case", ["==", ["get", "oneway"], "yes"], yellow, white], 0.2, ["-", 0.2, half]),
    paint("og-detail-edge-right", MARKED, ["case", AGAINST, yellow, white], 0.2, ["-", half, 0.2]),
    ...LANE_LINES.map((nth) => paint(`og-detail-lane-${nth}`, ["all", MARKED, [">", LANES, nth], ["any", ONE_WAY, ["!=", BACK, nth]]], white, 0.18, ["*", ["-", nth, ["/", LANES, 2]], LANE_M], { "line-dasharray": [16, 40], "line-opacity": 0.9 })),
    { id: "og-detail-crossing", type: "line", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "crossing", minzoom: 16, filter: ["any", ["has", "markings"], ["in", ["coalesce", ["get", "kind"], ""], ["literal", ["marked", "zebra", "uncontrolled"]]]], paint: { "line-color": white, "line-width": metres(3), "line-dasharray": [0.18, 0.18], "line-opacity": 0.85 } },
    turn("og-detail-turn", "turn", ONE_WAY, ["case", AGAINST, -90, 90]),
    turn("og-detail-turn-forward", "turn_forward", TWO_WAY, 90),
    turn("og-detail-turn-back", "turn_backward", TWO_WAY, -90),
    {
      // Mapped one per approach: where they would pile on each other, a junction shows one.
      id: "og-detail-control", type: "symbol", source: ROAD_DETAIL_SOURCE_ID, "source-layer": "control", minzoom: 15,
      layout: { "icon-image": ["match", ["get", "kind"], "stop", "og-stop", "og-signal"], "icon-size": ["interpolate", ["linear"], ["zoom"], 15, 0.55, 17, 0.9, 19, 1.15], "icon-anchor": "bottom", "icon-padding": 8, "icon-allow-overlap": false },
    },
  ];
}

export interface DetailImage { readonly width: number; readonly height: number; readonly data: Uint8ClampedArray; readonly pixelRatio: number }
type Canvas = (width: number, height: number) => CanvasRenderingContext2D | null;

const onPage: Canvas = (width, height) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d", { willReadFrequently: true });
};

/** Where each arrow's head ends up and the bend on the way, from the foot of a 48 by 160 lane. */
const ARROWS: Readonly<Record<string, readonly [bend: readonly [number, number], tip: readonly [number, number]]>> = {
  through: [[24, 90], [24, 14]],
  left: [[24, 62], [6, 62]], right: [[24, 62], [42, 62]],
  slight_left: [[24, 76], [9, 40]], slight_right: [[24, 76], [39, 40]],
  sharp_left: [[24, 56], [8, 86]], sharp_right: [[24, 56], [40, 86]],
  merge_to_left: [[24, 90], [10, 36]], merge_to_right: [[24, 90], [38, 36]],
  slide_left: [[24, 90], [10, 36]], slide_right: [[24, 90], [38, 36]],
  reverse: [[10, 20], [10, 90]],
};

function arrow(context: CanvasRenderingContext2D, left: number, [bend, tip]: (typeof ARROWS)[string]): void {
  const [foot, turnAt, end] = [[left + 24, 150], [left + bend[0], bend[1]], [left + tip[0], tip[1]]] as const;
  const way = Math.atan2(end[1]! - turnAt[1]!, end[0]! - turnAt[0]!);
  const HEAD = 20;
  context.beginPath();
  context.moveTo(foot[0], foot[1]);
  context.quadraticCurveTo(turnAt[0]!, turnAt[1]!, end[0]! - Math.cos(way) * HEAD * 0.7, end[1]! - Math.sin(way) * HEAD * 0.7);
  context.stroke();
  context.beginPath();
  context.moveTo(end[0]!, end[1]!);
  for (const side of [-1, 1]) context.lineTo(end[0]! - Math.cos(way) * HEAD + Math.cos(way + (side * Math.PI) / 2) * HEAD * 0.6, end[1]! - Math.sin(way) * HEAD + Math.sin(way + (side * Math.PI) / 2) * HEAD * 0.6);
  context.closePath();
  context.fill();
}

function picture(context: CanvasRenderingContext2D, width: number, height: number, pixelRatio: number): DetailImage {
  return { width, height, data: context.getImageData(0, 0, width, height).data, pixelRatio };
}

/** The whole road's width, the arrows in the lanes on the side that travels this way (the right). */
function turnImage(total: number, turns: string, canvas: Canvas): DetailImage | null {
  const lanes = turns.split("|");
  const wide = Math.min(8, Math.max(total, lanes.length));
  // Half size: an arrow is never more than a few points wide, and every picture stays for the ride.
  const context = canvas(wide * 24, 80);
  if (context === null) return null;
  context.scale(0.5, 0.5);
  context.strokeStyle = context.fillStyle = "#ffffff";
  context.lineWidth = 7;
  lanes.slice(0, wide).forEach((lane, nth) => {
    for (const word of lane.split(";")) {
      const shape = ARROWS[word];
      if (shape !== undefined) arrow(context, (wide - lanes.length + nth) * 48, shape);
    }
  });
  return picture(context, wide * 24, 80, 1);
}

function controlImage(kind: "og-signal" | "og-stop", canvas: Canvas): DetailImage | null {
  const [width, height] = kind === "og-signal" ? [26, 58] : [40, 40];
  const context = canvas(width, height);
  if (context === null) return null;
  if (kind === "og-signal") {
    context.fillStyle = "#1c2126";
    context.strokeStyle = "#ffffff";
    context.lineWidth = 2;
    context.beginPath();
    context.roundRect(1, 1, 24, 56, 9);
    context.fill();
    context.stroke();
    [["#ff4d42", 13], ["#ffc21f", 29], ["#32d26a", 45]].forEach(([color, at]) => {
      context.fillStyle = String(color);
      context.beginPath();
      context.arc(13, Number(at), 6.5, 0, Math.PI * 2);
      context.fill();
    });
  } else {
    context.beginPath();
    for (let corner = 0; corner < 8; corner += 1) {
      const angle = Math.PI / 8 + (corner * Math.PI) / 4;
      context.lineTo(20 + 18 * Math.cos(angle), 20 + 18 * Math.sin(angle));
    }
    context.closePath();
    context.fillStyle = "#d1322b";
    context.fill();
    context.strokeStyle = "#ffffff";
    context.lineWidth = 3;
    context.stroke();
    context.fillStyle = "#ffffff";
    context.font = "700 12px system-ui, sans-serif";
    context.textAlign = "center";
    context.textBaseline = "middle";
    context.fillText("STOP", 20, 21);
  }
  return picture(context, width, height, 2);
}

/** The picture a detail layer asked for by name, or `null` when the name is not ours. */
export function roadDetailImage(id: string, canvas: Canvas = onPage): DetailImage | null {
  if (id === "og-signal" || id === "og-stop") return controlImage(id, canvas);
  const [kind, total, turns] = [id.slice(0, id.indexOf("|")), Number(id.split("|")[1]), id.split("|").slice(2).join("|")];
  return kind === "og-turn" && total > 0 ? turnImage(total, turns, canvas) : null;
}
