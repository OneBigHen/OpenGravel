/** How high the ground is where something stands beside a ride. */
export interface GroundMap {
  queryTerrainElevation?(at: readonly [number, number]): number | null;
  getTerrain?(): { readonly source: string } | null | undefined;
  isSourceLoaded?(source: string): boolean;
}

/** The map answers zero for heights it has not read yet; zero is only sea level once every height is in. */
export function groundAt(map: GroundMap, lon: number, lat: number): number | null {
  const height = map.queryTerrainElevation?.([lon, lat]) ?? null;
  if (height !== 0) return height;
  const source = map.getTerrain?.()?.source;
  return source !== undefined && map.isSourceLoaded?.(source) === true ? 0 : null;
}
