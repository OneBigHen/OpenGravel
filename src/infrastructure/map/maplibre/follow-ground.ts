/**
 * Keeps the following camera above the ground on 3D terrain.
 *
 * MapLibre 6.10 loses the ground's height while one glide runs into the next: each
 * frame it works the height out on the drawn camera, then overwrites that camera
 * with the wanted one, whose height is still the first glide's. A ride is one
 * unbroken chain of glides, so on a road 2,400 ft up the camera sat at sea level,
 * inside the mountain, and the map was blank (2026-12-27). The wanted camera is not
 * public, so it is read defensively: a version without it keeps its own behaviour.
 */

interface WantedCamera { readonly elevation: number; readonly center: unknown; setElevation(meters: number): void }
export interface GroundedMap {
  getTerrain?(): unknown;
  queryTerrainElevation?(at: unknown): number | null;
  readonly _camera?: { readonly _requestedCameraState?: Partial<WantedCamera> };
}

/** Of the way to the ground's height covered per frame: rolling hills lift the camera, a wall of a cut does not jolt it. */
const PER_FRAME = 0.12;
/** Further off than this is not a hill but a camera that never knew: go there now. */
const LOST_METERS = 60;

/** Called once a frame of a follow glide, before the frame is drawn. */
export function keepAboveGround(map: GroundedMap): void {
  if (map.getTerrain?.() == null) return;
  const wanted = map._camera?._requestedCameraState;
  if (wanted?.setElevation === undefined || typeof wanted.elevation !== "number") return;
  const ground = map.queryTerrainElevation?.(wanted.center) ?? null;
  if (ground === null || !Number.isFinite(ground)) return;
  const off = ground - wanted.elevation;
  wanted.setElevation(Math.abs(off) > LOST_METERS ? ground : wanted.elevation + off * PER_FRAME);
}
