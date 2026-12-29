/**
 * The soft shade where a tree or a house meets the ground, leaning away from the
 * sun: without it they float. Not a cast shadow, only the dark that lies under
 * things; it is drawn on the land before the buildings and never on the route.
 */

import type { RideRoofsLayer, Standing } from "./ride-roofs-layer";
import { metersPerTile, tileSpot, type TreeTile } from "./ride-trees";
import { tileMatrix, type RideTreesLayer, type TreeLook } from "./ride-trees-layer";

export const RIDE_SHADOWS_LAYER_ID = "og-ride-shadows";

const FLOATS = 11;
const MOST_SHADOWS = 7_000;
/** Shadows fade out here; past it nobody sees where a tree stands. */
const REACH_METERS = 320;
const AHEAD_METERS = 110;
const SEEN_FROM_ZOOM = 14.8;
const REBUILD_MS = 700;
const REBUILD_METERS = 45;
/** The farthest a shadow leans from what throws it. */
const MOST_LEAN = 3;

const VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
in vec3 a_spot;
in vec2 a_lean;
in vec4 a_size;
in vec2 a_soft;
uniform mat4 u_matrix;
uniform vec2 u_middle;
uniform float u_tile;
out vec2 v_at;
out vec2 v_half;
out float v_soft;
out float v_dark;
void main() {
  vec2 along = a_size.zw;
  v_at = a_corner * (a_size.xy + a_soft.x);
  v_half = a_size.xy;
  v_soft = a_soft.x;
  vec2 metres = v_at.x * along + v_at.y * vec2(-along.y, along.x);
  vec2 spot = a_spot.xy + metres / u_tile;
  float ground = a_spot.z + dot(metres, a_lean);
  v_dark = a_soft.y * (1.0 - smoothstep(0.6, 1.0, distance(a_spot.xy, u_middle) * u_tile / ${REACH_METERS}.0));
  gl_Position = u_matrix * vec4(spot, ground, 1.0);
  // Lies on the ground, but is never lost in it: as deep as a spot a little above.
  vec4 above = u_matrix * vec4(spot, ground + 2.0, 1.0);
  gl_Position.z = above.z / above.w * gl_Position.w;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_at;
in vec2 v_half;
in float v_soft;
in float v_dark;
uniform float u_dark;
out vec4 color;
void main() {
  float away = length(max(abs(v_at) - v_half, 0.0)) / v_soft;
  float dark = u_dark * v_dark * max(0.0, exp(-3.0 * away * away) - 0.05);
  color = vec4(vec3(0.04, 0.06, 0.09) * dark, dark);
}`;

interface ShadowMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  getZoom(): number;
  getBearing?(): number;
  triggerRepaint?(): void;
}
export interface RideShadowsLayer {
  readonly id: string;
  readonly type: "custom";
  readonly renderingMode: "3d";
  setLook(look: TreeLook): void;
  onAdd(map: unknown, gl: WebGL2RenderingContext): void;
  onRemove(): void;
  render(gl: WebGL2RenderingContext, options: { readonly defaultProjectionData: { readonly mainMatrix: ArrayLike<number> } }): void;
}
type Houses = Pick<RideRoofsLayer, "houses" | "version">;
type Trees = Pick<RideTreesLayer, "eachTree" | "leanAt" | "version">;

/** Writes the shadows near `middle` (a spot on the zoom 16 map) into `data`, in shares of the tile `from`; answers how many. */
export function writeShadows(data: Float32Array, trees: Trees, houses: Iterable<Standing>, middle: { readonly x: number; readonly y: number }, from: TreeTile, sun: TreeLook["sun"], bare = 0): number {
  const wide = metersPerTile(from);
  const most = Math.floor(data.length / FLOATS);
  const flat = Math.hypot(sun[0], sun[1]) || 1;
  const away = [-sun[0] / flat, -sun[1] / flat] as const;
  let count = 0;
  const put = (x: number, y: number, tall: number, ground: number, lean: readonly [number, number], half: readonly [number, number], turn: number, soft: number, dark: number): void => {
    if (count >= most || Math.hypot(x - middle.x, y - middle.y) * wide > REACH_METERS) return;
    const shift = Math.min(MOST_LEAN, tall * 0.28);
    const [dx, dy] = [away[0] * shift, away[1] * shift];
    const at = count * FLOATS;
    data[at] = x - from.x + dx / wide; data[at + 1] = y - from.y + dy / wide; data[at + 2] = ground + dx * lean[0] + dy * lean[1];
    data[at + 3] = lean[0]; data[at + 4] = lean[1];
    data[at + 5] = half[0]; data[at + 6] = half[1]; data[at + 7] = Math.cos(turn); data[at + 8] = Math.sin(turn);
    data[at + 9] = soft; data[at + 10] = dark;
    count += 1;
  };
  for (const { house, ground } of houses) {
    if (ground === null) continue;
    const spot = tileSpot(house);
    const lean = trees.leanAt(house);
    const { angle, blocks } = house.plan;
    const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
    for (const [left, top, right, bottom] of blocks) {
      const [x, y] = [(left + right) / 2, (top + bottom) / 2];
      const [east, south] = [x * cos - y * sin, x * sin + y * cos];
      put(spot.x + east / wide, spot.y + south / wide, house.walls, ground + east * lean[0] + south * lean[1], lean, [(right - left) / 2, (bottom - top) / 2], angle, Math.min(4, 1.6 + house.walls * 0.25), 1);
    }
  }
  trees.eachTree((tile, { x, y, height, radius, point }, ground, lean) => put(tile.x + x, tile.y + y, height, ground, lean, [radius * 0.25, radius * 0.25], 0, radius * 1.15, 0.8 * (1 - (point > 0.5 ? 0.1 : 0.35) * bare)));
  return count;
}

export function createRideShadows(initial: TreeLook, trees: Trees, houses: Houses): RideShadowsLayer {
  let look = initial;
  let map: ShadowMap | null = null;
  let context: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let corners: WebGLBuffer | null = null;
  let buffer: WebGLBuffer | null = null;
  let array: WebGLVertexArrayObject | null = null;
  let uniforms: Readonly<Record<string, WebGLUniformLocation | null>> = {};
  let data: Float32Array | null = null;
  let from: TreeTile = { x: 0, y: 0 };
  let [count, built, version, sunX] = [0, Number.NEGATIVE_INFINITY, -1, Number.NaN];
  let at = { x: 0, y: 0 };

  return {
    id: RIDE_SHADOWS_LAYER_ID,
    type: "custom",
    renderingMode: "3d",
    setLook(next) { look = next; },
    onAdd(added, gl) {
      map = added as ShadowMap;
      context = gl;
      const made = gl.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
        const shader = gl.createShader(kind);
        if (shader === null) return;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(made, shader);
      }
      ["a_corner", "a_spot", "a_lean", "a_size", "a_soft"].forEach((name, slot) => gl.bindAttribLocation(made, slot, name));
      gl.linkProgram(made);
      if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) return;
      uniforms = Object.fromEntries(["u_matrix", "u_middle", "u_tile", "u_dark"].map((name) => [name, gl.getUniformLocation(made, name)]));
      array = gl.createVertexArray();
      gl.bindVertexArray(array);
      corners = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, corners);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, MOST_SHADOWS * FLOATS * 4, gl.DYNAMIC_DRAW);
      for (const [slot, size, offset] of [[1, 3, 0], [2, 2, 12], [3, 4, 20], [4, 2, 36]] as const) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, size, gl.FLOAT, false, FLOATS * 4, offset);
        gl.vertexAttribDivisor(slot, 1);
      }
      gl.bindVertexArray(null);
      program = made;
    },
    onRemove() {
      if (context !== null) { context.deleteBuffer(buffer); context.deleteBuffer(corners); context.deleteVertexArray(array); context.deleteProgram(program); }
      [program, context, map, data] = [null, null, null, null];
      count = 0;
    },
    render(gl, { defaultProjectionData: { mainMatrix } }) {
      if (program === null || map === null || map.getZoom() < SEEN_FROM_ZOOM) return;
      const facing = ((map.getBearing?.() ?? 0) * Math.PI) / 180;
      const { lng, lat } = map.getCenter();
      const here = tileSpot({ lon: lng, lat });
      const wide = metersPerTile({ x: Math.floor(here.x), y: Math.floor(here.y) });
      const middle = { x: here.x + (Math.sin(facing) * AHEAD_METERS) / wide, y: here.y - (Math.cos(facing) * AHEAD_METERS) / wide };
      const now = performance.now();
      const moved = Math.hypot(middle.x - at.x, middle.y - at.y) * wide;
      const newest = trees.version() + houses.version();
      const late = moved > REBUILD_METERS || version !== newest || sunX !== look.sun[0];
      // A rider who stands still gets the last shadows too.
      if (late && now - built <= REBUILD_MS) map.triggerRepaint?.();
      else if (late) {
        data ??= new Float32Array(MOST_SHADOWS * FLOATS);
        from = { x: Math.floor(middle.x), y: Math.floor(middle.y) };
        count = writeShadows(data, trees, houses.houses(), middle, from, look.sun, look.bare);
        [built, version, sunX, at] = [now, newest, look.sun[0], middle];
        if (count > 0) {
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * FLOATS);
        }
      }
      if (count === 0) return;
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms["u_matrix"] ?? null, false, tileMatrix(mainMatrix, from));
      gl.uniform2f(uniforms["u_middle"] ?? null, middle.x - from.x, middle.y - from.y);
      gl.uniform1f(uniforms["u_tile"] ?? null, metersPerTile(from));
      gl.uniform1f(uniforms["u_dark"] ?? null, look.shadow);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(false);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(array);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      gl.bindVertexArray(null);
      gl.depthMask(true);
    },
  };
}
