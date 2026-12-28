/**
 * Draws the pitched roofs (`roof-shape.ts`) on the houses beside a ride, each in
 * its own colour, in one go. The walls under them are the map's own extrusions,
 * and the roofs share their depth, so a house hides the one behind it.
 */

import { groundAt, type GroundMap } from "./ride-ground";
import { metersPerTile, tileSpot, type Rgb, type TreeTile } from "./ride-trees";
import { tileMatrix, type TreeLook } from "./ride-trees-layer";
import { facadeOf } from "./ride-facade";
import { roofCorners, type Plan, type RoofShape, type Spot } from "./roof-shape";

export const RIDE_ROOFS_LAYER_ID = "og-ride-roofs";

const FLOATS = 11;
const UPRIGHT = 0.05;
const CORNERS = 18;
const MOST_ROOFS = 2_400;
const FORGET_METERS = 1_100;
const REBUILD_MS = 900;
const GROUNDS_A_FRAME = 24;
const FIRST_GROUNDS_A_FRAME = 120;
/** The walls rise between these zooms (`buildingExtrusionLayerSpec`); the roof goes up with them. */
const [RISE_FROM, RISE_TO] = [14, 15.5];

export interface House {
  readonly lon: number;
  readonly lat: number;
  /** The blocks it stands on and the roofs over them, in metres east and south of `lon`, `lat`. A flat-topped building has no roofs. */
  readonly plan: Plan;
  readonly roofs: readonly RoofShape[];
  readonly walls: number;
  readonly colour: Rgb;
  /** Its outline, in metres like the plan, and what the map calls it. */
  readonly ring: readonly Spot[];
  readonly type: string;
  readonly id: string | number;
}
export interface Standing { readonly house: House; ground: number | null }

interface RoofLayerMap extends GroundMap {
  getCenter(): { readonly lng: number; readonly lat: number };
  getZoom(): number;
  triggerRepaint?(): void;
}

const VERTEX = `#version 300 es
precision highp float;
in vec4 a_spot;
in vec4 a_normal;
in vec3 a_colour;
uniform mat4 u_matrix;
uniform float u_up;
out vec3 v_normal;
out vec3 v_colour;
void main() {
  gl_Position = u_matrix * vec4(a_spot.xy, a_spot.z + (a_spot.w + a_normal.w) * u_up, 1.0);
  v_normal = a_normal.xyz;
  v_colour = a_colour;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec3 v_normal;
in vec3 v_colour;
uniform vec3 u_sun;
uniform vec3 u_light;
out vec4 color;
void main() {
  float sun = max(0.0, dot(normalize(v_normal), u_sun));
  color = vec4(min(vec3(1.0), v_colour * u_light * (0.62 + 0.52 * sun)), 1.0);
}`;

export interface RideRoofsLayer {
  readonly id: string;
  readonly type: "custom";
  readonly renderingMode: "3d";
  has(id: string | number): boolean;
  add(id: string | number, house: House): void;
  remove(id: string | number): void;
  /** Goes up when a building comes, goes or moves. */
  readonly version: () => number;
  /** Every building put up now, for its shadow. */
  houses(): Iterable<Standing>;
  setLook(look: TreeLook, light: Rgb): void;
  onAdd(map: unknown, gl: WebGL2RenderingContext): void;
  onRemove(): void;
  render(gl: WebGL2RenderingContext, options: { readonly defaultProjectionData: { readonly mainMatrix: ArrayLike<number> } }): void;
}

const metersApart = (a: { readonly lon: number; readonly lat: number }, b: { readonly lon: number; readonly lat: number }): number =>
  Math.hypot((a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180), a.lat - b.lat) * 111_320;

/** Writes one roof into `data` from `at`, in shares of the tile `from`; the ground and the height over it stay apart. */
export function writeRoof(data: Float32Array, at: number, house: House, shape: RoofShape, ground: number, from: TreeTile): void {
  const { lon, lat, walls, colour } = house;
  // The upright end under a ridge is wall, not roof.
  const gable = facadeOf(house.type, house.plan, walls, true, colour, house.id).tint;
  const spot = tileSpot({ lon, lat });
  const wide = metersPerTile(from);
  roofCorners(shape).forEach(([x, y, height, nx, ny, nz], nth) => {
    data.set([spot.x - from.x + x! / wide, spot.y - from.y + y! / wide, ground, walls, nx!, ny!, nz!, height!, ...(Math.abs(nz!) < UPRIGHT ? gable : colour)], at + nth * FLOATS);
  });
}

export function createRideRoofsLayer(initial: TreeLook, initialLight: Rgb): RideRoofsLayer {
  let [look, light] = [initial, initialLight];
  let map: RoofLayerMap | null = null;
  let context: WebGL2RenderingContext | null = null;
  let program: WebGLProgram | null = null;
  let buffer: WebGLBuffer | null = null;
  let array: WebGLVertexArrayObject | null = null;
  let uniforms: Readonly<Record<string, WebGLUniformLocation | null>> = {};
  const standing = new Map<string | number, Standing>();
  /** Room for every roof once, on both sides, then written over. */
  let data: Float32Array | null = null;
  let from: TreeTile = { x: 0, y: 0 };
  let changed = 0;
  let [count, dirty, built, turn] = [0, false, Number.NEGATIVE_INFINITY, 0];

  /** The terrain sharpens as the rider comes near: a few houses a frame are asked again how high they stand, new ones first. */
  function settle(asked: RoofLayerMap): boolean {
    const houses = [...standing.values()];
    const fresh = houses.filter(({ ground }) => ground === null);
    const some = fresh.length > 0 ? fresh : houses;
    for (let nth = 0; nth < Math.min(fresh.length > 0 ? FIRST_GROUNDS_A_FRAME : GROUNDS_A_FRAME, some.length); nth += 1) {
      const one = some[turn % some.length]!;
      turn += 1;
      const ground = groundAt(asked, one.house.lon, one.house.lat);
      if (ground !== null && (one.ground === null || Math.abs(ground - one.ground) > 0.3)) { one.ground = ground; dirty = true; changed += 1; }
    }
    return fresh.length > 0;
  }

  function build(gl: WebGL2RenderingContext, centre: { readonly lon: number; readonly lat: number }): void {
    for (const [id, { house }] of standing) if (metersApart(house, centre) > FORGET_METERS) standing.delete(id);
    const spot = tileSpot(centre);
    from = { x: Math.floor(spot.x), y: Math.floor(spot.y) };
    data ??= new Float32Array(MOST_ROOFS * CORNERS * FLOATS);
    count = 0;
    for (const { house, ground } of standing.values()) {
      if (ground === null) continue;
      for (const roof of house.roofs) {
        if (count >= MOST_ROOFS) break;
        writeRoof(data, count * CORNERS * FLOATS, house, roof, ground, from);
        count += 1;
      }
    }
    // Writing nothing would write everything: zero means "the rest of the list" there.
    if (count === 0) return;
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * CORNERS * FLOATS);
  }

  return {
    id: RIDE_ROOFS_LAYER_ID,
    type: "custom",
    renderingMode: "3d",
    has: (id) => standing.has(id),
    houses: () => standing.values(),
    add(id, house) { standing.set(id, { house, ground: null }); },
    remove(id) { if (standing.delete(id)) { dirty = true; changed += 1; } },
    version: () => changed,
    setLook(next, nextLight) { [look, light] = [next, nextLight]; },
    onAdd(added, gl) {
      map = added as RoofLayerMap;
      context = gl;
      const made = gl.createProgram();
      for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
        const shader = gl.createShader(kind);
        if (shader === null) return;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(made, shader);
      }
      ["a_spot", "a_normal", "a_colour"].forEach((name, slot) => gl.bindAttribLocation(made, slot, name));
      gl.linkProgram(made);
      if (gl.getProgramParameter(made, gl.LINK_STATUS) !== true) return;
      uniforms = Object.fromEntries(["u_matrix", "u_up", "u_sun", "u_light"].map((name) => [name, gl.getUniformLocation(made, name)]));
      array = gl.createVertexArray();
      buffer = gl.createBuffer();
      gl.bindVertexArray(array);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, MOST_ROOFS * CORNERS * FLOATS * 4, gl.DYNAMIC_DRAW);
      for (const [slot, size, offset] of [[0, 4, 0], [1, 4, 16], [2, 3, 32]] as const) {
        gl.enableVertexAttribArray(slot);
        gl.vertexAttribPointer(slot, size, gl.FLOAT, false, FLOATS * 4, offset);
      }
      gl.bindVertexArray(null);
      program = made;
    },
    onRemove() {
      if (context !== null) { context.deleteBuffer(buffer); context.deleteVertexArray(array); context.deleteProgram(program); }
      standing.clear();
      [program, context, map, data] = [null, null, null, null];
      count = 0;
    },
    render(gl, { defaultProjectionData: { mainMatrix } }) {
      if (program === null || map === null || standing.size === 0) return;
      const up = Math.min(1, Math.max(0, (map.getZoom() - RISE_FROM) / (RISE_TO - RISE_FROM)));
      if (up < 0.4) return;
      const waiting = settle(map);
      const now = performance.now();
      if (dirty && now - built > REBUILD_MS) {
        const { lng, lat } = map.getCenter();
        build(gl, { lon: lng, lat });
        [dirty, built] = [false, now];
      }
      // A rider who stands still gets the rest of the roofs too.
      if (waiting || dirty) map.triggerRepaint?.();
      if (count === 0) return;
      gl.useProgram(program);
      gl.uniformMatrix4fv(uniforms["u_matrix"] ?? null, false, tileMatrix(mainMatrix, from));
      gl.uniform1f(uniforms["u_up"] ?? null, up);
      gl.uniform3fv(uniforms["u_sun"] ?? null, look.sun);
      gl.uniform3fv(uniforms["u_light"] ?? null, light);
      gl.enable(gl.DEPTH_TEST);
      gl.depthMask(true);
      gl.disable(gl.BLEND);
      gl.disable(gl.CULL_FACE);
      gl.bindVertexArray(array);
      gl.drawArrays(gl.TRIANGLES, 0, count * CORNERS);
      gl.bindVertexArray(null);
      gl.enable(gl.BLEND);
    },
  };
}
