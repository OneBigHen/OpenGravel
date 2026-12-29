/**
 * Walls with windows on the buildings beside a ride (`ride-facade.ts` says which).
 * Each wall is one flat piece laid on the map's own building, and its windows,
 * floors and shop front are worked out dot by dot: no pictures to load, nothing to
 * stretch, and a window too small to see fades out before it can flicker. The map's
 * own walls stay under it, so a building this knows nothing about still stands.
 */

import type { Coordinate } from "@/domain/ride/types";

import { facadeOf, frontOf, insideOf, wallsOf } from "./ride-facade";
import type { House, RideRoofsLayer, Standing } from "./ride-roofs-layer";
import { metersPerTile, tileSpot, type Rgb, type TreeTile } from "./ride-trees";
import { tileMatrix, type TreeLook } from "./ride-trees-layer";
import type { Spot } from "./roof-shape";

export const RIDE_WALLS_LAYER_ID = "og-ride-walls";

const FLOATS = 14;
const MOST_WALLS = 9_000;
/** Past this a window is less than a dot wide. */
const REACH_METERS = 430;
const AHEAD_METERS = 130;
const REBUILD_MS = 900;
const REBUILD_METERS = 60;
/** The walls rise between these zooms, with the map's own (`buildingExtrusionLayerSpec`). */
const [RISE_FROM, RISE_TO] = [14, 15.5];
/** On the map's own wall, not in it. */
const PROUD_METERS = 0.06;
/** Down into the slope the building stands on. */
const FOOT_METERS = 6;

const VERTEX = `#version 300 es
precision highp float;
in vec4 a_line;
in vec4 a_size;
in vec4 a_tint;
in vec2 a_kind;
uniform mat4 u_matrix;
uniform float u_up;
uniform float u_tile;
uniform vec2 u_middle;
out vec2 v_at;
flat out vec4 v_size;
flat out vec4 v_tint;
flat out float v_mode;
flat out vec2 v_out;
flat out float v_away;
void main() {
  float end = float(gl_VertexID & 1);
  float top = float(gl_VertexID >> 1);
  float height = mix(-${FOOT_METERS}.0, a_size.y, top);
  vec2 along = normalize(a_line.zw - a_line.xy);
  v_out = vec2(-along.y, along.x);
  vec2 spot = mix(a_line.xy, a_line.zw, end) + v_out * ${PROUD_METERS} / u_tile;
  gl_Position = u_matrix * vec4(spot, a_size.x + height * u_up, 1.0);
  v_at = vec2(end * a_size.z, height);
  v_size = vec4(a_size.z, a_size.y, a_kind.y, a_size.w);
  v_tint = a_tint;
  v_mode = a_kind.x;
  v_away = distance((a_line.xy + a_line.zw) * 0.5, u_middle) * u_tile;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_at;
flat in vec4 v_size;
flat in vec4 v_tint;
flat in float v_mode;
flat in vec2 v_out;
flat in float v_away;
uniform vec3 u_sun;
uniform vec3 u_light;
uniform float u_night;
out vec4 color;
float chance(vec3 key) { return fract(sin(dot(key, vec3(12.9898, 78.233, 37.719))) * 43758.5453); }
float box(vec2 at, vec2 half_, vec2 soft) {
  vec2 share = 1.0 - smoothstep(half_ - soft, half_ + soft, abs(at));
  return share.x * share.y;
}
void main() {
  float wide = v_size.x;
  float high = v_size.y;
  float bays = v_size.z;
  float floors = v_size.w;
  vec2 dx = dFdx(v_at);
  vec2 dy = dFdy(v_at);
  vec2 soft = max(vec2(0.001), 0.55 * (abs(dx) + abs(dy)));
  // How many dots a metre has here, across and up: a wall seen from the side has few across.
  vec2 dots = 1.0 / max(vec2(1e-4), sqrt(dx * dx + dy * dy));
  float near = 1.0 - smoothstep(230.0, ${REACH_METERS - 20}.0, v_away);
  float margin = clamp(0.08 * wide, 0.35, 0.75);
  vec2 bay = vec2((wide - 2.0 * margin) / max(1.0, bays), high / floors);
  vec2 q = (v_at - vec2(margin, 0.0)) / bay;
  vec2 cell = clamp(floor(q), vec2(0.0), vec2(max(1.0, bays), floors) - 1.0);
  vec2 at = (q - cell - 0.5) * bay;
  bool shop = v_mode > 1.5 && v_mode < 2.5 && cell.y < 0.5;
  bool office = v_mode > 2.5;
  vec2 pane = 0.5 * bay * (shop ? vec2(0.82, 0.66) : office ? vec2(0.74, 0.46) : vec2(0.38, 0.45));
  if (!shop && !office) pane = min(pane, vec2(0.62, 0.8));
  at.y -= (shop ? -0.05 : 0.04) * bay.y;
  vec2 seen = smoothstep(vec2(1.1), vec2(3.2), 2.0 * pane * dots);
  float reveal = v_mode < 0.5 || bays < 0.5 ? 0.0 : near * seen.x * seen.y;
  float glass = box(at, pane, soft) * reveal;
  float frame = max(0.0, box(at, pane + 0.13, soft) * reveal - glass);
  float luck = chance(vec3(cell, v_tint.a * 255.0));
  float sun = max(0.0, dot(v_out, u_sun.xy));
  float foot = (1.0 - smoothstep(0.0, 1.1, v_at.y)) * 0.2;
  float eaves = (1.0 - smoothstep(0.0, 0.5, high - v_at.y)) * 0.15 * near;
  float shade = (0.7 + 0.42 * sun) * (1.0 - foot - eaves);
  // The pane holds a little of the sky, more of it toward the top.
  vec3 pale = mix(vec3(0.24, 0.31, 0.37), vec3(0.46, 0.56, 0.63), 0.35 * luck + 0.4 * clamp(at.y / max(0.1, pane.y) * 0.5 + 0.5, 0.0, 1.0));
  vec3 wall = v_tint.rgb + 0.09 * frame;
  // A line of shade over the shop window.
  if (shop) wall *= 1.0 - 0.3 * near * smoothstep(0.78, 0.86, fract(clamp(q.y, 0.0, 0.999))) * smoothstep(1.0, 3.0, 0.4 * dots.y);
  vec3 lit = mix(wall, pale, glass) * shade * u_light;
  // Shops and offices leave some light on; a home's windows only hold the sky, because nobody knows who is in.
  float warm = (shop ? step(0.45, luck) : office ? step(0.82, luck) : 0.0) * u_night * glass;
  color = vec4(min(vec3(1.0), mix(lit, vec3(0.72, 0.56, 0.34), 0.7 * warm)), 1.0);
}`;

interface WallMap { getCenter(): { readonly lng: number; readonly lat: number }; getZoom(): number; getBearing?(): number; triggerRepaint?(): void }
export interface RideWallsLayer {
  readonly id: string;
  readonly type: "custom";
  readonly renderingMode: "3d";
  setLook(look: TreeLook, light: Rgb, night: boolean): void;
  onAdd(map: unknown, gl: WebGL2RenderingContext): void;
  onRemove(): void;
  render(gl: WebGL2RenderingContext, options: { readonly defaultProjectionData: { readonly mainMatrix: ArrayLike<number> } }): void;
}
/** What the map around knows: where shops are, and the road being ridden. */
export interface Street { shops(): readonly Coordinate[]; road(): readonly Coordinate[] }

const metersFrom = (house: Pick<House, "lon" | "lat">): ((spot: Coordinate) => Spot) => {
  const east = 111_320 * Math.cos((house.lat * Math.PI) / 180);
  return ({ lon, lat }) => [(lon - house.lon) * east, (house.lat - lat) * 111_320];
};
const WINDOWLESS = 2.4;
const SHOP_BAY = 3.4;
const LARGEST_SHOP = 30;

/** Writes the walls near `middle` into `data`, in shares of the tile `from`; answers how many. */
export function writeWalls(data: Float32Array, houses: Iterable<Standing>, street: { readonly shops: readonly Coordinate[]; readonly road: readonly Coordinate[] }, middle: { readonly x: number; readonly y: number }, from: TreeTile): number {
  const wide = metersPerTile(from);
  const most = Math.floor(data.length / FLOATS);
  let count = 0;
  for (const { house, ground } of houses) {
    if (ground === null) continue;
    const spot = tileSpot(house);
    if (Math.hypot(spot.x - middle.x, spot.y - middle.y) * wide > REACH_METERS) continue;
    const walls = wallsOf(house.ring);
    const facade = facadeOf(house.type, house.plan, house.walls, house.roofs.length > 0, house.colour, house.id);
    const here = metersFrom(house);
    const reach = LARGEST_SHOP + Math.sqrt(house.plan.area);
    const isShop = facade.mode !== 0 && street.shops.some((shop) => { const [x, y] = here(shop); return Math.abs(x) < reach && Math.abs(y) < reach && insideOf(house.ring, x, y); });
    const front = isShop ? frontOf(walls, street.road.map(here).filter(([x, y]) => Math.hypot(x, y) < 400)) : null;
    for (const [nth, { from: a, to: b, long }] of walls.entries()) {
      if (count >= most) return count;
      const mode = nth === front ? 2 : facade.mode;
      const bays = long < WINDOWLESS ? 0 : Math.max(1, Math.round((long - 1) / (mode === 2 ? SHOP_BAY : facade.bay)));
      const at = count * FLOATS;
      data[at] = spot.x - from.x + a[0] / wide; data[at + 1] = spot.y - from.y + a[1] / wide;
      data[at + 2] = spot.x - from.x + b[0] / wide; data[at + 3] = spot.y - from.y + b[1] / wide;
      data[at + 4] = ground; data[at + 5] = house.walls; data[at + 6] = long; data[at + 7] = facade.floors;
      data[at + 8] = facade.tint[0]; data[at + 9] = facade.tint[1]; data[at + 10] = facade.tint[2]; data[at + 11] = (facade.seed * 31 + nth * 0.137) % 1;
      data[at + 12] = mode; data[at + 13] = bays;
      count += 1;
    }
  }
  return count;
}

export function createRideWalls(initial: TreeLook, initialLight: Rgb, initialNight: boolean, houses: Pick<RideRoofsLayer, "houses" | "version">, street: Street): RideWallsLayer {
  let [look, light, night] = [initial, initialLight, initialNight];
  let map: WallMap | null = null;
  let context: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let array: WebGLVertexArrayObject | null = null;
  let uniforms: Readonly<Record<string, WebGLUniformLocation | null>> = {};
  let data: Float32Array | null = null;
  let from: TreeTile = { x: 0, y: 0 };
  let [count, built, version] = [0, Number.NEGATIVE_INFINITY, -1];
  let at = { x: 0, y: 0 };
  return {
    id: RIDE_WALLS_LAYER_ID,
    type: "custom",
    renderingMode: "3d",
    setLook(next, nextLight, nextNight) { [look, light, night] = [next, nextLight, nextNight]; },
    onAdd(added, gl) {
      map = added as WallMap;
      context = gl;
      const made = gl.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
        const shader = gl.createShader(kind);
        if (shader === null) return;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(made, shader);
      }
      ["a_line", "a_size", "a_tint", "a_kind"].forEach((name, slot) => gl.bindAttribLocation(made, slot, name));
      gl.linkProgram(made);
      if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) {
        if (process.env.NODE_ENV === "development") console.error("walls", gl.getProgramInfoLog(made));
        return;
      }
      uniforms = Object.fromEntries(["u_matrix", "u_up", "u_tile", "u_middle", "u_sun", "u_light", "u_night"].map((name) => [name, gl.getUniformLocation(made, name)]));
      array = gl.createVertexArray();
      buffer = gl.createBuffer();
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, MOST_WALLS * FLOATS * 4, gl.DYNAMIC_DRAW);
      for (const [slot, size, offset] of [[0, 4, 0], [1, 4, 16], [2, 4, 32], [3, 2, 48]] as const) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, size, gl.FLOAT, false, FLOATS * 4, offset);
        gl.vertexAttribDivisor(slot, 1);
      }
      gl.bindVertexArray(null);
      program = made;
    },
    onRemove() {
      if (context !== null) { context.deleteBuffer(buffer); context.deleteVertexArray(array); context.deleteProgram(program); }
      [program, context, map, data] = [null, null, null, null];
      count = 0;
    },
    render(gl, { defaultProjectionData: { mainMatrix } }) {
      if (program === null || map === null) return;
      const up = Math.min(1, Math.max(0, (map.getZoom() - RISE_FROM) / (RISE_TO - RISE_FROM)));
      if (up < 0.6) return;
      const facing = ((map.getBearing?.() ?? 0) * Math.PI) / 180;
      const { lng, lat } = map.getCenter();
      const here = tileSpot({ lon: lng, lat });
      const wide = metersPerTile({ x: Math.floor(here.x), y: Math.floor(here.y) });
      const middle = { x: here.x + (Math.sin(facing) * AHEAD_METERS) / wide, y: here.y - (Math.cos(facing) * AHEAD_METERS) / wide };
      const now = performance.now();
      const late = Math.hypot(middle.x - at.x, middle.y - at.y) * wide > REBUILD_METERS || version !== houses.version();
      if (late && now - built <= REBUILD_MS) map.triggerRepaint?.();
      else if (late) {
        data ??= new Float32Array(MOST_WALLS * FLOATS);
        from = { x: Math.floor(middle.x), y: Math.floor(middle.y) };
        [built, version, at] = [now, houses.version(), middle];
        count = writeWalls(data, houses.houses(), { shops: street.shops(), road: street.road() }, middle, from);
        if (count > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
        }
      }
      if (count === 0) return;
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms["u_matrix"] ?? null, false, tileMatrix(mainMatrix, from));
      gl.uniform1f(uniforms["u_up"] ?? null, up);
      gl.uniform1f(uniforms["u_tile"] ?? null, metersPerTile(from));
      gl.uniform2f(uniforms["u_middle"] ?? null, middle.x - from.x, middle.y - from.y);
      gl.uniform3fv(uniforms["u_sun"] ?? null, look.sun);
      gl.uniform3fv(uniforms["u_light"] ?? null, light);
      gl.uniform1f(uniforms["u_night"] ?? null, night ? 1 : 0);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.enable(gl.POLYGON_OFFSET_FILL);
      gl.polygonOffset(-1.5, -4);
      gl.bindVertexArray(array);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.bindVertexArray(null);
      gl.polygonOffset(0, 0);
      gl.disable(gl.POLYGON_OFFSET_FILL);
      gl.enable(gl.BLEND);
    },
  };
}
