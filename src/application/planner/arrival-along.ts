/**
 * When the rider passes `meters` along a ride that leaves at `departAt`, riding
 * its own time evenly; `null` when either is unmeasured.
 */
export function arrivalAlong(departAt: string, route: { readonly distanceMeters: number; readonly durationSeconds: number }, meters: number): number | null {
  const at = Date.parse(departAt) + (Math.min(1, meters / route.distanceMeters) * route.durationSeconds * 1000);
  return route.durationSeconds > 0 && Number.isFinite(at) ? at : null;
}
