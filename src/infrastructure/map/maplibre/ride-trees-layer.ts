/**
 * Draws the trees beside a ride as one small shape repeated (`ride-trees.ts` says
 * where). It holds a few tiles around the rider and forgets the rest. Trees are
 * drawn far to near without touching the depth buffer, so they hide behind hills
 * but the road drawn after them is never hidden by a tree.
 */

import type { Coordinate } from "@/domain/ride/types";

import { IN_FULL_LEAF, leafSeason } from "@/application/map/leaf-season";
import type { BasemapLook } from "@/infrastructure/map/night-contrast-style";
import { groundAt, type GroundMap } from "./ride-ground";
import { TREE_PHOTO_TILES, TREE_ZOOM, clearOfRoad, colourOf, metersPerTile, readTrees, tileSpot, type Photo, type Rgb, type Tree, type TreeTile } from "./ride-trees";
import type { SunTone } from "./sun-lighting";

export const RIDE_TREES_LAYER_ID = "og-ride-trees";

/** Trees stand this far around a point ahead of the middle of the screen, and shrink into the photo at the edge. */
const REACH_METERS = 820;
/** This far past the middle of the screen a crown is a few dots high, and half the corners draw it. */
const PLAIN_FROM_METERS = 240;
/** Far off, this share of the trees, each a little wider, looks like all of them. */
const PLAIN_SHARE = 0.75;
const PLAIN_WIDER = 1.06;
/** Heights are read on a grid of this many points a side (19 m apart), a few a frame: each one asked costs time. */
const GRID = 25;
const HEIGHTS_A_FRAME = 40;
const FIRST_HEIGHTS_A_FRAME = 160;
const AHEAD_METERS = 60;
const SEEN_FROM_ZOOM = 14.2;
/** The trees are put in order again after the view turned this far. */
const RESORT_DEGREES = 10;
/** How far behind and beside the middle of the screen the picture still shows ground. */
const BEHIND_METERS = 420;
const SIDE_METERS = 260;
/** Leaves are drawn on the crowns nearer than this; past it they would only flicker. */
const LEAVES_TO_METERS = 330;
const FLOATS = 10;
const RETRY_MS = 15_000;

interface TreeMap extends GroundMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  getZoom(): number;
  getBearing?(): number;
  triggerRepaint?(): void;
}

export interface TreeLook { readonly shade: Rgb; readonly lit: Rgb; readonly sun: readonly [number, number, number]; /** What far crowns fade into. */ readonly air: Rgb; /** How dark a shadow lies. */ readonly shadow: number; /** The day of the year, or `null` for leaves as the photo shows them. */ readonly day: number | null; /** How far out of leaf the woods are, 0 to 1: their shadow goes with the leaves. */ readonly bare: number }

/** What winter does to a crown's colour: red and blue up against the green, which makes a green crown brown. */
export const BARE_WINTER_INK: Rgb = [1.34, 1.0, 1.32];

const LOOKS: Readonly<Record<"night" | "wet" | SunTone, readonly [Rgb, Rgb, Rgb, number]>> = {
  day: [[0.17, 0.23, 0.14], [0.45, 0.55, 0.35], [0.81, 0.87, 0.89], 0.42],
  unknown: [[0.17, 0.23, 0.14], [0.45, 0.55, 0.35], [0.81, 0.87, 0.89], 0.42],
  golden: [[0.16, 0.19, 0.13], [0.52, 0.52, 0.35], [0.89, 0.83, 0.75], 0.42],
  // Dusk crowns stay a green: out of leaf they are reddened and blued (the winter share below), and a grey one turned purple.
  dusk: [[0.15, 0.2, 0.13], [0.4, 0.47, 0.32], [0.74, 0.76, 0.78], 0.38],
  night: [[0.03, 0.06, 0.06], [0.12, 0.18, 0.18], [0.17, 0.24, 0.31], 0.28],
  wet: [[0.19, 0.23, 0.17], [0.43, 0.48, 0.35], [0.68, 0.73, 0.75], 0.24],
};

/** The crowns' colours by the hour, and where the light comes from (`sunAzimuth` in degrees; unknown is north-west). */
export function treeLook(look: BasemapLook, tone: SunTone, wetSky: boolean, sunAzimuth: number | null, day: number | null = null, bare = 0): TreeLook {
  const light = look !== "night" && tone !== "dusk" && tone !== "night";
  const [shade, lit, air, shadow] = LOOKS[look === "night" ? "night" : wetSky && light ? "wet" : tone];
  // Winter's warm greys turn purple under the night's blue.
  const own: Rgb = look === "night" ? [lit[0] * (1 - 0.2 * bare), lit[1], lit[2] * (1 - 0.2 * bare)] : lit;
  const from = ((sunAzimuth ?? 315) * Math.PI) / 180;
  const up = tone === "golden" ? 0.4 : 0.75;
  const flat = Math.sqrt(1 - up * up);
  return { shade, lit: own, air, shadow, day, bare, sun: [Math.sin(from) * flat, -Math.cos(from) * flat, up] };
}

const UNIFORMS = ["u_matrix", "u_middle", "u_tile", "u_reach", "u_shade", "u_lit", "u_sun", "u_air", "u_eye", "u_season"] as const;
type UniformName = (typeof UNIFORMS)[number];

const VERTEX = `#version 300 es
precision highp float;
in vec3 a_ring;
in vec4 a_tree;
in vec3 a_kind;
in vec3 a_tint;
uniform mat4 u_matrix;
uniform vec2 u_middle;
uniform float u_tile;
uniform float u_reach;
uniform vec3 u_eye;
uniform vec4 u_season;
out float v_cover;
out float v_bare;
out vec3 v_normal;
out vec3 v_leaf;
out vec3 v_look;
out vec3 v_round;
out float v_up;
out float v_light;
out vec3 v_tint;
out float v_far;
void main() {
  float up = a_ring.z;
  float point = a_kind.x;
  float away = distance(a_tree.xy, u_middle) * u_tile;
  // Trees at the edge thin out one by one: shrunk ones were a field of green dots.
  float grown = 1.0 - 0.18 * smoothstep(0.55, 1.0, away / u_reach);
  // A tall narrow crown is likely to keep its needles; a likely shape, not a known tree.
  // So is one the summer photo shows darker than the wood around it.
  float keep = max(mix(0.05, 0.75, point), 0.75 * (1.0 - smoothstep(0.62, 0.8, dot(a_tint, vec3(0.333)))));
  v_bare = u_season.x * (1.0 - keep);
  v_cover = 1.0 - smoothstep(0.53 + 0.25 * a_kind.z, 0.8 + 0.2 * a_kind.z, away / u_reach);
  float turn = a_kind.z * 6.2831;
  float angle = a_ring.x * 6.2831 + turn;
  float lump = 1.0 + 0.16 * sin(angle * 2.0 + turn * 7.0 + up * 5.0) * (1.0 - point);
  float wide = mix(a_ring.y, (1.0 - up) * 1.1, point) * a_tree.w * lump * grown;
  float tall = a_kind.y;
  vec2 around = vec2(cos(angle), sin(angle));
  vec3 spot = vec3(a_tree.xy + around * wide / u_tile, a_tree.z + mix(0.22, 1.0, up) * tall * grown - 0.6);
  gl_Position = u_matrix * vec4(spot, 1.0);
  // Metres round the trunk, and the way to the eye: the leaves are worked out from these.
  v_leaf = vec3(around * wide, up * tall * 0.78) + a_kind.z * vec3(91.0, 47.0, 23.0);
  v_look = (u_eye - spot) * vec3(u_tile, u_tile, 1.0);
  v_round = vec3(around * mix(sqrt(max(0.0, 1.0 - pow(up * 1.5 - 0.6, 2.0))), 0.9, point), mix(up * 1.5 - 0.6, 0.35, point));
  // Leaves are never smooth: every corner leans its own way a little, always the same way.
  vec3 lean = vec3(sin(angle * 5.0 + turn * 3.0 + up * 9.0), cos(angle * 4.0 + turn * 5.0 - up * 7.0), sin(angle * 3.0 + turn * 11.0)) * 0.2;
  v_normal = normalize(vec3(around * mix(1.0 - up * 0.75, 0.9, point), mix(up * 1.3 - 0.15, 0.4, point)) + lean);
  v_far = 0.14 * smoothstep(300.0, 820.0, away);
  v_up = up;
  v_light = fract(a_kind.z * 13.0);
  vec3 year = u_season.x * vec3(${BARE_WINTER_INK.join(", ")}) + u_season.y * vec3(1.09, 1.02, 0.9) + u_season.z * vec3(1.0)
    + u_season.w * mix(vec3(1.22, 0.93, 0.72), vec3(1.5, 0.74, 0.6), a_kind.z);
  v_tint = mix(a_tint, vec3(1.0), 0.85 * v_bare) * mix(year, vec3(0.94, 0.97, 1.03), mix(keep, 1.0, u_season.z));
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_normal;
in vec3 v_leaf;
in vec3 v_look;
in vec3 v_round;
in float v_up;
in float v_light;
in vec3 v_tint;
in float v_far;
in float v_cover;
in float v_bare;
uniform vec3 u_shade;
uniform vec3 u_lit;
uniform vec3 u_sun;
uniform vec3 u_air;
out vec4 color;
float chance(vec3 at) { at = fract(at * vec3(0.1031, 0.103, 0.0973)); at += dot(at, at.yxz + 33.33); return fract((at.x + at.y) * at.z); }
float clump(vec3 at) {
  vec3 cell = floor(at);
  vec3 in_ = at - cell;
  in_ = in_ * in_ * (3.0 - 2.0 * in_);
  vec2 step_ = vec2(0.0, 1.0);
  vec4 low = vec4(chance(cell), chance(cell + step_.yxx), chance(cell + step_.xyx), chance(cell + step_.yyx));
  vec4 high = vec4(chance(cell + step_.xxy), chance(cell + step_.yxy), chance(cell + step_.xyy), chance(cell + step_.yyy));
  vec4 mid = mix(low, high, in_.z);
  vec2 row = mix(mid.xz, mid.yw, in_.x);
  return mix(row.x, row.y, in_.y);
}
void main() {
  // Light goes into a crown and a little way round it.
  float sun = max(0.0, (dot(normalize(v_normal), u_sun) + 0.25) / 1.25);
  // The foot of a crown is in its neighbours' shade.
  float light = clamp(0.04 + 0.7 * sun + 0.3 * v_up, 0.0, 1.0) * mix(0.5, 1.0, smoothstep(0.0, 0.6, v_up)) * (0.72 + 0.5 * v_light);
  float away = length(v_look);
  float near = 1.0 - smoothstep(${LEAVES_TO_METERS - 90}.0, ${LEAVES_TO_METERS}.0, away);
  float whole = 1.0;
  if (near > 0.0) {
    // Boughs a metre or so wide with sprays of leaves on them: lit on the sun's side, dark in the gaps between.
    vec3 bough = v_leaf * 0.85;
    float full = clump(bough);
    float relief = full - clump(bough + u_sun * 0.6);
    // Sprays are crisp close up and go before they are too small to hold still.
    float dot_ = max(length(dFdx(v_leaf)), length(dFdy(v_leaf)));
    float fine = 1.0 - smoothstep(0.1, 0.26, dot_);
    float leaf = 0.5;
    if (fine > 0.0) leaf = mix(0.5, smoothstep(0.28, 0.72, 0.65 * clump(v_leaf * 3.1) + 0.35 * clump(v_leaf * 7.0 + 5.0)), fine);
    float gaps = smoothstep(0.2, 0.55, full + 0.35 * (leaf - 0.5));
    float dapple = (0.5 + 0.55 * gaps) * (0.72 + 0.56 * leaf) + 0.9 * relief;
    light = mix(light, light * clamp(dapple, 0.22, 1.7) * 1.12, near);
    // A crown has no clean edge: where it turns away from the eye, only its boughs are left.
    float facing = dot(normalize(v_round), v_look / away);
    float ragged = 0.62 * (1.0 - full) + 0.5 * (0.5 - leaf);
    float soft = max(0.03, fwidth(facing - ragged) * 0.7);
    whole = mix(1.0, smoothstep(-soft, soft, facing - ragged + 0.02), near);
  }
  if (v_bare > 0.0) {
    // Out of leaf a crown is a haze of twigs, thick in the middle and thin at its edge, with the limbs showing through.
    float out_ = length(v_round.xy);
    float wander = clump(v_leaf * 0.9 + 11.0) - 0.5;
    float spoke = abs(sin(atan(v_round.y, v_round.x) * 2.5 + wander * 2.5 + v_light * 6.0)) * max(out_, 0.15);
    float limb = 1.0 - smoothstep(0.08, 0.08 + max(0.1, fwidth(out_) * 1.5), spoke);
    float twig = smoothstep(0.25, 0.75, clump(v_leaf * 1.7));
    float edge = smoothstep(0.0, 0.62, dot(normalize(v_round), v_look / away));
    whole *= mix(1.0, (0.42 + 0.4 * twig) * edge, v_bare);
    light = mix(light, clamp((light - 0.35) * 1.5 + 0.35 + 0.3 * (twig - 0.5) - 0.16 * limb, 0.0, 1.0), v_bare);
  }
  color = vec4(mix(mix(u_shade, u_lit, light) * v_tint, u_air, v_far), 1.0) * (whole * v_cover);
}`;

export interface Crown { readonly spots: Float32Array; readonly corners: Uint16Array }

/** A crown as rings of `[width, height]` (0 to 1) from the foot up, closed on top; each spot is angle, width, height. */
export function crownShape(sides: number, rings: readonly (readonly [number, number])[]): Crown {
  const spots = rings.flatMap(([width, height], ring) => Array.from({ length: sides }, (_, side) => [side / sides + ring * 0.08, width, height])).flat();
  spots.push(0, 0, 1);
  const top = rings.length * sides;
  const corners = rings.flatMap((_, ring) => Array.from({ length: sides }, (_side, side) => {
    const [a, b] = [ring * sides + side, ring * sides + ((side + 1) % sides)];
    return ring + 1 < rings.length ? [a, b, b + sides, a, b + sides, a + sides] : [a, b, top];
  })).flat();
  return { spots: new Float32Array(spots), corners: new Uint16Array(corners) };
}
const CROWNS: readonly Crown[] = [
  crownShape(9, [[0.45, 0], [0.92, 0.2], [1.04, 0.45], [0.9, 0.7], [0.52, 0.91]]),
  crownShape(5, [[0.95, 0.15], [0.84, 0.68]]),
];

interface Wood {
  readonly tile: TreeTile;
  readonly found: readonly Tree[];
  trees: readonly Tree[];
  /** Heights on the grid, how many of this round are read, and whether every one was ever known. */
  readonly grid: Float32Array;
  read: number;
  moved: boolean;
  grounded: boolean;
  /** Drawn with the plain crown when it was last put in order. */
  plain: boolean;
  buffer: WebGLBuffer | null;
  /** The same trees read with the full crown and with the plain one. */
  arrays: readonly [WebGLVertexArrayObject, WebGLVertexArrayObject] | null;
  sortedAt: number | null;
  /** The leaves on this tile, and the day they were worked out for. */
  leaves: { readonly day: number; readonly season: Float32Array } | null;
  /** Trees the buffer has room for. */
  room: number;
  count: number;
}

/** One small canvas for every photo: a new one each time is memory the phone gives back late. */
let reader: CanvasRenderingContext2D | null = null;
async function readPhoto({ x, y }: TreeTile, signal: AbortSignal): Promise<Photo | null> {
  const response = await fetch(TREE_PHOTO_TILES.replace("{z}", String(TREE_ZOOM)).replace("{x}", String(x)).replace("{y}", String(y)), { signal });
  if (!response.ok) return null;
  const image = await createImageBitmap(await response.blob());
  reader ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (reader === null) return null;
  if (reader.canvas.width !== image.width) { reader.canvas.width = image.width; reader.canvas.height = image.height; }
  reader.drawImage(image, 0, 0);
  image.close();
  return { rgba: reader.getImageData(0, 0, reader.canvas.width, reader.canvas.height).data, size: reader.canvas.width };
}

async function readMeasured({ x, y }: TreeTile, signal: AbortSignal): Promise<ArrayBuffer> {
  const response = await fetch(`/api/ride-trees?x=${x}&y=${y}`, { signal });
  if (!response.ok) throw new Error(`the trees answered ${response.status}`);
  return response.arrayBuffer();
}

export interface RideTreesLayer {
  readonly id: string;
  readonly type: "custom";
  readonly renderingMode: "3d";
  setRoutes(routes: readonly (readonly Coordinate[])[]): void;
  setLook(look: TreeLook): void;
  /** The aerial photo's colour at a spot near the ride; `null` where no photo is held. */
  colourAt(spot: Coordinate): Rgb | null;
  /** Goes up with every new photo. */
  readonly photos: () => number;
  /** Every tree known to stand, for its shadow: `visit` gets its square, the tree, the ground under it and how that ground leans (metres up for one metre east, south). */
  eachTree(visit: (tile: TreeTile, tree: Tree, ground: number, lean: readonly [number, number]) => void): void;
  /** How the ground leans at a spot; level where it is not known. */
  leanAt(spot: Coordinate): readonly [number, number];
  /** Goes up when a tree comes, goes or moves. */
  readonly version: () => number;
  onAdd(map: unknown, gl: WebGL2RenderingContext): void;
  onRemove(): void;
  render(gl: WebGL2RenderingContext, options: { readonly defaultProjectionData: { readonly mainMatrix: ArrayLike<number> } }): void;
}

export function createRideTrees(initial: TreeLook): RideTreesLayer {
  let look = initial;
  let routes: readonly (readonly Coordinate[])[] = [];
  let map: TreeMap | null = null;
  let context: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let shapes: readonly { readonly spots: WebGLBuffer; readonly corners: WebGLBuffer }[] = [];
  let uniforms: Partial<Record<UniformName, WebGLUniformLocation | null>> = {};
  let turn = 0;
  let seenPhotos = 0;
  /** Kept between sorts: a tile is put in order many times a minute. */
  let scratch = { far: new Float32Array(0), order: new Uint32Array(0), data: new Float32Array(0) };
  const woods = new Map<string, Wood>();
  const photoOf = new Map<string, Photo>();
  let changed = 0;
  const asking = new Map<string, AbortController>();

  const drop = (wood: Wood): void => {
    if (context === null) return;
    context.deleteBuffer(wood.buffer);
    for (const array of wood.arrays ?? []) context.deleteVertexArray(array);
  };

  function plant(wood: Wood): void {
    wood.trees = clearOfRoad(wood.tile, wood.found, routes);
    wood.sortedAt = null;
    changed += 1;
  }

  function ask(tile: TreeTile, key: string): void {
    const controller = new AbortController();
    asking.set(key, controller);
    const photo = photoOf.has(key) ? Promise.resolve(photoOf.get(key)!) : readPhoto(tile, controller.signal).catch(() => null).then((seen) => {
      // The photo colours the roofs even where the tree heights could not be read.
      if (seen !== null && !controller.signal.aborted) { photoOf.set(key, seen); seenPhotos += 1; map?.triggerRepaint?.(); }
      return seen;
    });
    Promise.all([readMeasured(tile, controller.signal), photo]).then(([measured, seen]) => {
      if (controller.signal.aborted) return;
      asking.delete(key);
      const wood: Wood = { tile, found: readTrees(measured, seen), trees: [], grid: new Float32Array(GRID * GRID), read: 0, moved: false, grounded: false, plain: false, buffer: null, arrays: null, sortedAt: null, leaves: null, room: 0, count: 0 };
      plant(wood);
      woods.set(key, wood);
      changed += 1;
      map?.triggerRepaint?.();
    }).catch(() => {
      // The square is asked again, but not at every frame.
      if (!controller.signal.aborted) setTimeout(() => { if (asking.get(key) === controller) asking.delete(key); }, RETRY_MS);
    });
  }

  /** Reads the next few heights of a tile from the terrain as it is drawn now; at the end of a round the trees move to them. */
  function stand(wood: Wood, count: number): void {
    const scale = 2 ** TREE_ZOOM;
    for (const end = Math.min(GRID * GRID, wood.read + count); wood.read < end; wood.read += 1) {
      const [x, y] = [(wood.read % GRID) / (GRID - 1), Math.floor(wood.read / GRID) / (GRID - 1)];
      const lon = ((wood.tile.x + x) / scale) * 360 - 180;
      const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (wood.tile.y + y)) / scale))) * 180) / Math.PI;
      const height = map === null ? null : groundAt(map, lon, lat);
      // Not there yet: this same spot is asked again next frame.
      if (height === null) return;
      if (Math.abs(height - wood.grid[wood.read]!) > 0.4) { wood.grid[wood.read] = height; wood.moved = true; }
    }
    if (wood.read < GRID * GRID) return;
    wood.read = 0;
    if (wood.moved || !wood.grounded) { wood.sortedAt = null; changed += 1; }
    wood.moved = false;
    wood.grounded = true;
  }

  function upload(gl: WebGL2RenderingContext, wood: Wood, bearing: number, plain: boolean): void {
    const facing = (bearing * Math.PI) / 180;
    const [fx, fy] = [Math.sin(facing), -Math.cos(facing)];
    const trees = plain ? wood.trees.filter(({ turn: own }) => own < PLAIN_SHARE) : wood.trees;
    if (scratch.far.length < trees.length) scratch = { far: new Float32Array(trees.length * 1.5), order: new Uint32Array(trees.length * 1.5), data: new Float32Array(Math.ceil(trees.length * 1.5) * FLOATS) };
    const { far, data } = scratch;
    trees.forEach((tree, at) => { far[at] = tree.x * fx + tree.y * fy; });
    const order = scratch.order.subarray(0, trees.length);
    for (let at = 0; at < order.length; at += 1) order[at] = at;
    order.sort((a, b) => far[b]! - far[a]!);
    order.forEach((at, nth) => {
      const tree = trees[at]!;
      const to = nth * FLOATS;
      data[to] = tree.x; data[to + 1] = tree.y; data[to + 2] = heightAt(wood.grid, tree.x, tree.y); data[to + 3] = tree.radius * (plain ? PLAIN_WIDER : 1);
      data[to + 4] = tree.point; data[to + 5] = tree.height; data[to + 6] = tree.turn;
      data[to + 7] = tree.tint[0]; data[to + 8] = tree.tint[1]; data[to + 9] = tree.tint[2];
    });
    if (wood.arrays === null) {
      const buffer = gl.createBuffer();
      const read = ({ spots, corners }: (typeof shapes)[number]): WebGLVertexArrayObject => {
        const array = gl.createVertexArray();
        gl.bindVertexArray(array);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, corners);
        gl.bindBuffer(gl.ARRAY_BUFFER, spots);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
        for (const [slot, size, offset] of [[1, 4, 0], [2, 3, 16], [3, 3, 28]] as const) {
          gl.enableVertexAttribArray(slot);
          gl.vertexAttribPointer(slot, size, gl.FLOAT, false, FLOATS * 4, offset);
          gl.vertexAttribDivisor(slot, 1);
        }
        return array;
      };
      wood.buffer = buffer;
      wood.arrays = [read(shapes[0]!), read(shapes[1]!)];
      gl.bindVertexArray(null);
    }
    wood.sortedAt = bearing;
    wood.plain = plain;
    wood.count = trees.length;
    // Writing nothing would write everything: zero means "the rest of the list" there.
    if (trees.length === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, wood.buffer);
    // Room for every tree of the tile once, then written over: new room each time is memory the phone gives back late.
    if (wood.room < wood.trees.length) { wood.room = wood.trees.length; gl.bufferData(gl.ARRAY_BUFFER, wood.room * FLOATS * 4, gl.DYNAMIC_DRAW); }
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, trees.length * FLOATS);
  }

  return {
    id: RIDE_TREES_LAYER_ID,
    type: "custom",
    renderingMode: "3d",
    setRoutes(next) {
      routes = next;
      for (const wood of woods.values()) plant(wood);
      map?.triggerRepaint?.();
    },
    setLook(next) { look = next; },
    colourAt(spot) {
      const at = tileSpot(spot);
      const [x, y] = [Math.floor(at.x), Math.floor(at.y)];
      const photo = photoOf.get(`${x}/${y}`) ?? null;
      return photo === null ? null : colourOf(photo, at.x - x, at.y - y, 1);
    },
    photos: () => seenPhotos,
    eachTree(visit) {
      for (const { tile, trees, grid, grounded } of woods.values()) {
        if (!grounded) continue;
        const wide = metersPerTile(tile);
        for (const tree of trees) visit(tile, tree, heightAt(grid, tree.x, tree.y), leanOf(grid, tree.x, tree.y, wide));
      }
    },
    leanAt(spot) {
      const at = tileSpot(spot);
      const wood = woods.get(`${Math.floor(at.x)}/${Math.floor(at.y)}`);
      return wood?.grounded === true ? leanOf(wood.grid, at.x % 1, at.y % 1, metersPerTile(wood.tile)) : [0, 0];
    },
    version: () => changed,
    onAdd(added, gl) {
      map = added as TreeMap;
      context = gl;
      const made = gl.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
        const shader = gl.createShader(kind);
        if (shader === null) return;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(made, shader);
      }
      ["a_ring", "a_tree", "a_kind", "a_tint"].forEach((name, slot) => gl.bindAttribLocation(made, slot, name));
      gl.linkProgram(made);
      if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) return;
      program = made;
      uniforms = Object.fromEntries(UNIFORMS.map((name) => [name, gl.getUniformLocation(made, name)]));
      gl.bindVertexArray(null);
      shapes = CROWNS.map((crown) => {
        const [spots, corners] = [gl.createBuffer(), gl.createBuffer()];
        gl.bindBuffer(gl.ARRAY_BUFFER, spots);
        gl.bufferData(gl.ARRAY_BUFFER, crown.spots, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, corners);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, crown.corners, gl.STATIC_DRAW);
        return { spots, corners };
      });
    },
    onRemove() {
      for (const controller of asking.values()) controller.abort();
      for (const wood of woods.values()) drop(wood);
      asking.clear();
      woods.clear();
      photoOf.clear();
      if (context !== null) { for (const { spots, corners } of shapes) { context.deleteBuffer(spots); context.deleteBuffer(corners); } context.deleteProgram(program); }
      program = null;
      context = null;
      map = null;
    },
    render(gl, { defaultProjectionData: { mainMatrix } }) {
      if (program === null || map === null || map.getZoom() < SEEN_FROM_ZOOM) return;
      const bearing = map.getBearing?.() ?? 0;
      const facing = (bearing * Math.PI) / 180;
      const { lng, lat } = map.getCenter();
      const here = tileSpot({ lon: lng, lat });
      const wide = metersPerTile({ x: Math.floor(here.x), y: Math.floor(here.y) });
      const middle = { x: here.x + (Math.sin(facing) * AHEAD_METERS) / wide, y: here.y - (Math.cos(facing) * AHEAD_METERS) / wide };
      const reach = REACH_METERS / wide;
      const wanted = new Set<string>();
      for (let x = Math.floor(middle.x - reach); x <= Math.floor(middle.x + reach); x += 1) {
        for (let y = Math.floor(middle.y - reach); y <= Math.floor(middle.y + reach); y += 1) {
          if (Math.hypot(middle.x - Math.min(x + 1, Math.max(x, middle.x)), middle.y - Math.min(y + 1, Math.max(y, middle.y))) > reach) continue;
          const key = `${x}/${y}`;
          wanted.add(key);
          if (!woods.has(key) && !asking.has(key)) ask({ x, y }, key);
        }
      }
      for (const [key, wood] of woods) if (!wanted.has(key)) { drop(wood); woods.delete(key); }
      for (const key of photoOf.keys()) if (!wanted.has(key)) photoOf.delete(key);
      for (const [key, controller] of asking) if (!wanted.has(key)) { controller.abort(); asking.delete(key); }

      const forward = ({ tile }: Wood): number => tile.x * Math.sin(facing) - tile.y * Math.cos(facing);
      // What lies behind the rider or far to the side is off the screen.
      const seen = ({ tile }: Wood): boolean => {
        const [dx, dy] = [(tile.x + 0.5 - here.x) * wide, (tile.y + 0.5 - here.y) * wide];
        const along = dx * Math.sin(facing) - dy * Math.cos(facing);
        const aside = Math.abs(dx * Math.cos(facing) + dy * Math.sin(facing));
        return along > -BEHIND_METERS - wide * 0.7 && aside < SIDE_METERS + Math.max(0, along) * 0.45 + wide * 0.7;
      };
      const drawn = [...woods.values()].filter((wood) => wood.trees.length > 0 && seen(wood)).sort((a, b) => forward(b) - forward(a));
      // One tile a frame: the terrain sharpens under the trees as the rider comes near.
      const waiting = drawn.filter(({ grounded }) => !grounded);
      if (waiting.length > 0) { stand(waiting[turn % waiting.length]!, FIRST_HEIGHTS_A_FRAME); map.triggerRepaint?.(); }
      else if (drawn.length > 0) stand(drawn[Math.floor(turn / 16) % drawn.length]!, HEIGHTS_A_FRAME);
      turn += 1;

      gl.useProgram(program);
      let sorts = 0;
      gl.uniform3fv(uniforms.u_shade ?? null, look.shade);
      gl.uniform3fv(uniforms.u_lit ?? null, look.lit);
      gl.uniform3fv(uniforms.u_sun ?? null, look.sun);
      gl.uniform3fv(uniforms.u_air ?? null, look.air);
      gl.uniform1f(uniforms.u_reach ?? null, REACH_METERS);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.enable(gl.CULL_FACE);
      gl.cullFace(gl.BACK);
      gl.frontFace(gl.CW);
      let again = false;
      for (const wood of drawn) {
        if (!wood.grounded) continue;
        const plain = ((wood.tile.x + 0.5 - here.x) * Math.sin(facing) - (wood.tile.y + 0.5 - here.y) * Math.cos(facing)) * wide > PLAIN_FROM_METERS;
        const turned = wood.sortedAt === null || wood.plain !== plain ? 360 : Math.abs(((bearing - wood.sortedAt + 540) % 360) - 180);
        // Two tiles a frame are put in order again; one never drawn before goes first in line.
        if (wood.arrays === null || (turned > RESORT_DEGREES && sorts < 2)) { upload(gl, wood, bearing, plain); sorts += 1; }
        else if (turned > RESORT_DEGREES) again = true;
        const matrix = tileMatrix(mainMatrix, wood.tile);
        gl.uniformMatrix4fv(uniforms.u_matrix ?? null, false, matrix);
        gl.uniform3fv(uniforms.u_eye ?? null, eyeOf(matrix));
        gl.uniform2f(uniforms.u_middle ?? null, middle.x - wood.tile.x, middle.y - wood.tile.y);
        gl.uniform1f(uniforms.u_tile ?? null, metersPerTile(wood.tile));
        gl.uniform4fv(uniforms.u_season ?? null, look.day === null ? FULL_LEAF : seasonOf(wood, look.day));
        const crown = wood.plain ? 1 : 0;
        gl.bindVertexArray(wood.arrays![crown]);
        gl.drawElementsInstanced(gl.TRIANGLES, CROWNS[crown]!.corners.length, gl.UNSIGNED_SHORT, 0, wood.count);
      }
      if (again) map.triggerRepaint?.();
      gl.bindVertexArray(null);
      gl.depthMask(true);
      gl.disable(gl.CULL_FACE);
    },
  };
}

const FULL_LEAF = new Float32Array(IN_FULL_LEAF);
function seasonOf(wood: Wood, day: number): Float32Array {
  if (wood.leaves?.day !== day) {
    const scale = 2 ** TREE_ZOOM;
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (wood.tile.y + 0.5)) / scale))) * 180) / Math.PI;
    wood.leaves = { day, season: new Float32Array(leafSeason(day, { lat, lon: ((wood.tile.x + 0.5) / scale) * 360 - 180 }, heightAt(wood.grid, 0.5, 0.5))) };
  }
  return wood.leaves.season;
}

/** The height between the four grid points around a spot. */
export function heightAt(grid: Float32Array, x: number, y: number): number {
  const [gx, gy] = [Math.min(0.999_99, x) * (GRID - 1), Math.min(0.999_99, y) * (GRID - 1)];
  const [column, row] = [Math.floor(gx), Math.floor(gy)];
  const [right, down] = [gx - column, gy - row];
  const at = row * GRID + column;
  return (grid[at]! * (1 - right) + grid[at + 1]! * right) * (1 - down) + (grid[at + GRID]! * (1 - right) + grid[at + GRID + 1]! * right) * down;
}

/** How the ground leans around a spot: metres up for one metre east and one south. */
export function leanOf(grid: Float32Array, x: number, y: number, wide: number): readonly [number, number] {
  const step = 0.5 / (GRID - 1);
  const [west, east, north, south] = [Math.max(0, x - step), Math.min(1, x + step), Math.max(0, y - step), Math.min(1, y + step)];
  return [(heightAt(grid, east, y) - heightAt(grid, west, y)) / ((east - west) * wide), (heightAt(grid, x, south) - heightAt(grid, x, north)) / ((south - north) * wide)];
}

/** Where the eye is, in the matrix's own measure: the one spot that lands nowhere on the screen. */
export function eyeOf(matrix: ArrayLike<number>): [number, number, number] {
  const row = (nth: number): [number, number, number, number] => [matrix[nth]!, matrix[4 + nth]!, matrix[8 + nth]!, -matrix[12 + nth]!];
  const [a, b, c] = [row(0), row(1), row(3)];
  const det = (i: number, j: number, k: number): number => a[i]! * (b[j]! * c[k]! - b[k]! * c[j]!) - a[j]! * (b[i]! * c[k]! - b[k]! * c[i]!) + a[k]! * (b[i]! * c[j]! - b[j]! * c[i]!);
  const whole = det(0, 1, 2) || 1;
  return [det(3, 1, 2) / whole, det(0, 3, 2) / whole, det(0, 1, 3) / whole];
}

/** The map's matrix for spots given in one tile (0 to 1) and heights in metres. Worked out in full precision: a tree must not jitter. */
export function tileMatrix(main: ArrayLike<number>, tile: TreeTile): Float32Array {
  const scale = 1 / 2 ** TREE_ZOOM;
  const [ox, oy] = [tile.x * scale, tile.y * scale];
  const up = 1 / (metersPerTile(tile) * 2 ** TREE_ZOOM);
  const out = new Float32Array(16);
  for (let row = 0; row < 4; row += 1) {
    out[row] = main[row]! * scale;
    out[4 + row] = main[4 + row]! * scale;
    out[8 + row] = main[8 + row]! * up;
    out[12 + row] = main[row]! * ox + main[4 + row]! * oy + main[12 + row]!;
  }
  return out;
}
