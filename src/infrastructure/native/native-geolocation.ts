/**
 * Location inside the iOS app, for every page (QA on the iOS Simulator,
 * 2026-12-15).
 *
 * The app shell is a WKWebView. Its `navigator.geolocation` asks a second,
 * per-site question ("opengravel.henning.rodeo would like to use your current
 * location") on every page load, on top of the app's own grant, and its
 * `navigator.permissions.query` never answers "granted". So Explore never
 * knew where the rider was (it led with Idaho and Kentucky rides for a rider
 * in Pennsylvania), and each page nagged again.
 *
 * Inside the app this swaps both for the shell's own location (the
 * BackgroundGeolocation plugin, as a foreground watcher: "While Using" is
 * enough, never "Always"). In a browser nothing changes.
 */

import { NATIVE_FIX_EVENT } from "@/application/native/native-location";

interface NativeFix {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracy: number;
  readonly altitude?: number | null;
  readonly altitudeAccuracy?: number | null;
  readonly bearing: number | null;
  readonly speed: number | null;
  readonly time: number | null;
}

interface WatcherPlugin {
  addWatcher(
    options: { readonly requestPermissions: boolean; readonly stale: boolean; readonly distanceFilter: number },
    callback: (location?: NativeFix, error?: { readonly code?: string }) => void,
  ): Promise<string> | string;
  removeWatcher(options: { readonly id: string }): Promise<void>;
}

interface Scope {
  readonly Capacitor?: {
    isNativePlatform?(): boolean;
    readonly Plugins?: { readonly BackgroundGeolocation?: WatcherPlugin };
  };
  readonly navigator?: Navigator;
  readonly localStorage?: Storage;
}

/** Set once the app has had a fix, so "is location allowed?" can answer yes without asking. */
export const NATIVE_LOCATION_OK_KEY = "og:native-location-ok";

function plugin(scope: Scope): WatcherPlugin | undefined {
  if (scope.Capacitor?.isNativePlatform?.() !== true) return undefined;
  const found = scope.Capacitor.Plugins?.BackgroundGeolocation;
  return typeof found?.addWatcher === "function" && typeof found.removeWatcher === "function" ? found : undefined;
}

function measured(value: number | null | undefined): number | null {
  return value === null || value === undefined || !Number.isFinite(value) || value < 0 ? null : value;
}

function toPosition(fix: NativeFix, now: number): GeolocationPosition {
  const coords = {
    latitude: fix.latitude,
    longitude: fix.longitude,
    accuracy: fix.accuracy,
    altitude: typeof fix.altitude === "number" && Number.isFinite(fix.altitude) ? fix.altitude : null,
    altitudeAccuracy: measured(fix.altitudeAccuracy),
    heading: measured(fix.bearing),
    speed: measured(fix.speed),
  };
  const timestamp = fix.time ?? now;
  return {
    coords: { ...coords, toJSON: () => coords },
    timestamp,
    toJSON: () => ({ coords, timestamp }),
  } as GeolocationPosition;
}

function positionError(code: 1 | 2 | 3, message: string): GeolocationPositionError {
  return { code, message, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError;
}

/** Fired on window with `{ lat, lon }` whenever the app has a fix, so pages that wait on "is location allowed" (the theme's sun) can catch up. */
export { NATIVE_FIX_EVENT };

/**
 * The app has a location grant and a fix: note it for every later page, and
 * tell this one. Called by any native watcher (the planner's and the shim's).
 */
export function noteNativeFix(fix: { readonly lat: number; readonly lon: number }, scope: Scope = globalThis as unknown as Scope): void {
  remember(scope, true);
  const target = scope as unknown as { dispatchEvent?: (event: Event) => boolean; CustomEvent?: typeof CustomEvent };
  if (typeof target.dispatchEvent === "function" && typeof target.CustomEvent === "function") {
    target.dispatchEvent(new target.CustomEvent(NATIVE_FIX_EVENT, { detail: fix }));
  }
}

function remember(scope: Scope, ok: boolean): void {
  try {
    if (ok) scope.localStorage?.setItem(NATIVE_LOCATION_OK_KEY, "1");
    else scope.localStorage?.removeItem(NATIVE_LOCATION_OK_KEY);
  } catch {
    // Private storage: the next page simply asks the shell again.
  }
}

function remembered(scope: Scope): boolean {
  try {
    return scope.localStorage?.getItem(NATIVE_LOCATION_OK_KEY) === "1";
  } catch {
    return false;
  }
}

/**
 * Replace the web view's geolocation with the shell's. Returns false (and
 * changes nothing) outside the app or in a build without the plugin.
 */
export function installNativeGeolocation(scope: Scope = globalThis as unknown as Scope, now: () => number = Date.now): boolean {
  const native = plugin(scope);
  const nav = scope.navigator;
  if (native === undefined || nav === undefined) return false;

  let nextId = 1;
  const watchers = new Map<number, Promise<string>>();

  const start = (
    onFix: (fix: NativeFix) => void,
    onError: (error: GeolocationPositionError) => void,
  ): Promise<string> => {
    let id: Promise<string>;
    try {
      id = Promise.resolve(native.addWatcher(
        { requestPermissions: true, stale: true, distanceFilter: 0 },
        (location, error) => {
          if (error !== undefined) {
            const denied = error.code === "NOT_AUTHORIZED";
            if (denied) remember(scope, false);
            onError(positionError(denied ? 1 : 2, denied ? "Location is off for OpenGravel" : "Location unavailable"));
            return;
          }
          if (location === undefined) return;
          noteNativeFix({ lat: location.latitude, lon: location.longitude }, scope);
          onFix(location);
        },
      ));
    } catch {
      id = Promise.reject(new Error("addWatcher failed"));
    }
    id.catch(() => onError(positionError(2, "Location unavailable")));
    return id;
  };
  const stop = (id: Promise<string>): void => {
    void id.then((watcher) => native.removeWatcher({ id: watcher })).catch(() => undefined);
  };

  const geolocation: Geolocation = {
    getCurrentPosition(success, failure, options) {
      // The first fix may be the last known one; take it when it is young
      // enough for the caller, otherwise wait for a fresh one until timeout.
      const maxAge = Math.max(options?.maximumAge ?? 0, 30_000);
      const timeoutMs = options?.timeout ?? 15_000;
      let done = false;
      let stale: NativeFix | null = null;
      // A fix delivered while `start` is still running (before `id` exists)
      // stops the watcher right after it returns.
      let id: Promise<string> | null = null;
      const finish = (): void => {
        done = true;
        clearTimeout(timer);
        if (id !== null) stop(id);
      };
      const timer = setTimeout(() => {
        if (done) return;
        finish();
        if (stale !== null) success(toPosition(stale, now()));
        else failure?.(positionError(3, "Location timed out"));
      }, Number.isFinite(timeoutMs) ? timeoutMs : 15_000);
      id = start(
        (fix) => {
          if (done) return;
          if (fix.time !== null && now() - fix.time > maxAge) {
            stale = fix;
            return;
          }
          finish();
          success(toPosition(fix, now()));
        },
        (error) => {
          if (done) return;
          // iOS reports "location unknown" while it is still finding the
          // phone; only a refusal ends the wait early. Otherwise keep waiting
          // until the caller's timeout.
          if (error.code !== 1) return;
          finish();
          failure?.(error);
        },
      );
      if (done) stop(id);
    },
    watchPosition(success, failure) {
      const handle = nextId++;
      watchers.set(handle, start((fix) => success(toPosition(fix, now())), (error) => failure?.(error)));
      return handle;
    },
    clearWatch(handle) {
      const id = watchers.get(handle);
      if (id === undefined) return;
      watchers.delete(handle);
      stop(id);
    },
  };
  Object.defineProperty(nav, "geolocation", { configurable: true, get: () => geolocation });

  const permissions = nav.permissions;
  if (permissions?.query !== undefined) {
    const query = permissions.query.bind(permissions);
    const patched = (descriptor: PermissionDescriptor): Promise<PermissionStatus> => {
      if (descriptor.name !== "geolocation") return query(descriptor);
      const state: PermissionState = remembered(scope) ? "granted" : "prompt";
      return Promise.resolve({
        name: "geolocation",
        state,
        onchange: null,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
        dispatchEvent: () => true,
      } as unknown as PermissionStatus);
    };
    try {
      Object.defineProperty(permissions, "query", { configurable: true, value: patched });
    } catch {
      // A locked-down Permissions object: pages fall back to asking on tap.
    }
  }
  return true;
}
