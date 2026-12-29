import { DRAFT_DIRTY_STORAGE_KEY, APPEARANCE_STORAGE_KEY, APPEARANCE_SUN_STORAGE_KEY, FRONT_DOOR_ASK_STORAGE_KEY, FRONT_DOOR_CAMERAS_STORAGE_KEY, UI_LAYOUT_STORAGE_KEY, HIDDEN_ROUTES_STORAGE_KEY, NAV_SCREEN_STORAGE_KEY, LIVE_ACTIVITY_STORAGE_KEY, SPOTIFY_CLIENT_ID_STORAGE_KEY, VOICE_MUTED_STORAGE_KEY, RIDE_HIDDEN_STORAGE_KEY, VOICE_CHOICE_STORAGE_KEY, RIDER_REPORTS_STORAGE_KEY, THINGS_STORAGE_KEY, LAST_PLACE_STORAGE_KEY, LAST_OPEN_STORAGE_KEY, HOME_BY_STORAGE_KEY, WAYS_OFF_STORAGE_KEY, ROAD_NEWS_STORAGE_KEY, MARKED_ROADS_STORAGE_KEY } from "@/application/persistence/local-data-keys";
import { PLANNER_PLACES_PREFERENCE_KEY, RIDE_PLACES_PREFERENCE_KEY } from "@/application/places/preferences";
import { COMMUNITY_DEVICE_ID_STORAGE_KEY } from "@/application/contributions/device-id";
import { BASEMAP_LOOK_PREFERENCE_KEY, CAMERA_ROUTE_ONLY_STORAGE_KEY, MAP_LAYERS_STORAGE_KEY, MAP_SEASON_PREFERENCE_KEY, SATELLITE_PREFERENCE_KEY } from "@/application/map/preferences";
import { TELEMETRY_CONSENT_STORAGE_KEY } from "@/infrastructure/telemetry/local-storage-consent-store";
import { BOOTSTRAP_POINTER_KEY } from "@/infrastructure/storage/bootstrap-pointer";
import { GARAGE_STORAGE_KEY } from "@/infrastructure/storage/garage-storage";
import { deleteVNextDatabase } from "@/infrastructure/storage/db";
import { BasemapArchiveStore } from "@/infrastructure/offline/basemap-archive-store";
import { deleteOfflineRegionDatabase } from "@/infrastructure/offline/region-download-store";
import { deleteRidePackDatabase } from "@/infrastructure/offline/ride-pack-stores";
import { PLACE_NAME_STORAGE_KEY } from "@/infrastructure/storage/place-name-storage";
import { RIDE_FOCUS_POINTER_KEY } from "@/infrastructure/storage/ride-focus-pointer";
import { RIDE_PROGRESS_STORAGE_KEY } from "@/infrastructure/storage/ride-progress-storage";
import { HOME_LOCATION_STORAGE_KEY } from "@/infrastructure/storage/home-location-storage";
import { RIDER_SETTINGS_STORAGE_KEY } from "@/infrastructure/storage/rider-settings-storage";
import { FREE_RIDE_TELEMETRY_STORAGE_KEY, GUIDED_RIDE_TELEMETRY_STORAGE_KEY } from "@/infrastructure/storage/free-ride-telemetry-storage";
import { invalidatePlaceMemoryCaches, PLACE_MEMORY_STORAGE_KEY } from "@/infrastructure/storage/place-memory-storage";
import { LIVE_RIDER_NAME_STORAGE_KEY, LIVE_SESSION_STORAGE_KEY } from "@/application/live/storage-keys";

import { HIKE_EXPLORE_ORIGIN_KEY, HIKE_EXPLORE_STATE_KEY } from "@/application/map/explore-origin";
import { KEPT_ROUTE_STORAGE_KEY } from "@/application/explore/ride-this";
import { APPROACH_STORAGE_KEY } from "@/application/ride-session/approach-request";
import { APPROACH_STYLE_STORAGE_KEY, SAVED_DAYS_STORAGE_KEY } from "@/application/ride-session/approach-style";
import { NATIVE_LOCATION_OK_KEY } from "@/infrastructure/native/native-geolocation";
export const LOCAL_DATA_STORAGE_KEYS = [
  THINGS_STORAGE_KEY,
  RIDE_HIDDEN_STORAGE_KEY,
  VOICE_CHOICE_STORAGE_KEY,
  LAST_PLACE_STORAGE_KEY,
  LAST_OPEN_STORAGE_KEY,
  HOME_BY_STORAGE_KEY,
  WAYS_OFF_STORAGE_KEY,
  ROAD_NEWS_STORAGE_KEY,
  APPROACH_STORAGE_KEY,
  APPROACH_STYLE_STORAGE_KEY,
  SAVED_DAYS_STORAGE_KEY,
  KEPT_ROUTE_STORAGE_KEY,
  MARKED_ROADS_STORAGE_KEY,
  HIKE_EXPLORE_ORIGIN_KEY,
  HIKE_EXPLORE_STATE_KEY,
  GARAGE_STORAGE_KEY,
  SATELLITE_PREFERENCE_KEY,
  TELEMETRY_CONSENT_STORAGE_KEY,
  BOOTSTRAP_POINTER_KEY,
  RIDE_FOCUS_POINTER_KEY,
  RIDE_PROGRESS_STORAGE_KEY,
  HOME_LOCATION_STORAGE_KEY,
  DRAFT_DIRTY_STORAGE_KEY,
  PLACE_NAME_STORAGE_KEY,
  COMMUNITY_DEVICE_ID_STORAGE_KEY,
  RIDE_PLACES_PREFERENCE_KEY,
  PLANNER_PLACES_PREFERENCE_KEY,
  RIDER_SETTINGS_STORAGE_KEY,
  FREE_RIDE_TELEMETRY_STORAGE_KEY,
  GUIDED_RIDE_TELEMETRY_STORAGE_KEY,
  "ogv.ride-mark.v1",
  // The rider's saved places and recents (names plus coordinates) and the
  // device choices a borrowed phone should not keep on their behalf.
  PLACE_MEMORY_STORAGE_KEY,
  APPEARANCE_STORAGE_KEY,
  APPEARANCE_SUN_STORAGE_KEY,
  NAV_SCREEN_STORAGE_KEY,
  "ogv.ride-3d.v1",
  "ogv.ride-3d.open",
  LIVE_ACTIVITY_STORAGE_KEY,
  FRONT_DOOR_ASK_STORAGE_KEY,
  FRONT_DOOR_CAMERAS_STORAGE_KEY,
  UI_LAYOUT_STORAGE_KEY,
  BASEMAP_LOOK_PREFERENCE_KEY,
  MAP_SEASON_PREFERENCE_KEY,
  MAP_LAYERS_STORAGE_KEY,
  `${MAP_LAYERS_STORAGE_KEY}.hike`,
  "og-activity-mode",
  "og-hike-tip-dismissed",
  "og-legend-seen",
  "og-ride-name",
  CAMERA_ROUTE_ONLY_STORAGE_KEY,
  SPOTIFY_CLIENT_ID_STORAGE_KEY,
  VOICE_MUTED_STORAGE_KEY,
  HIDDEN_ROUTES_STORAGE_KEY,
  // The app's note that this phone already allowed location.
  NATIVE_LOCATION_OK_KEY,
  RIDER_REPORTS_STORAGE_KEY,
  // A live link being shared, with its write secret, and the name on it.
  LIVE_SESSION_STORAGE_KEY,
  LIVE_RIDER_NAME_STORAGE_KEY,
  "og.ride.install-hint-dismissed",
  "og.ride.spotify-return",
] as const;

export interface LocalDataStorage {
  removeItem(key: string): void;
}

function browserStorage(): LocalDataStorage | null {
  return typeof window === "undefined" ? null : window.localStorage;
}

/** One store that will not go must not keep the ones after it. */
async function deleteDeviceDatabases(): Promise<void> {
  let failed: unknown = null;
  for (const remove of [deleteVNextDatabase, deleteOfflineRegionDatabase, () => BasemapArchiveStore.clear(), deleteRidePackDatabase]) {
    try {
      await remove();
    } catch (error: unknown) {
      failed ??= error;
    }
  }
  if (failed !== null) throw failed;
}

/** Clears every app-owned device key, the VNext IndexedDB database and downloaded offline areas. */
export async function clearAllLocalData(
  storage?: LocalDataStorage | null,
  deleteDatabase: () => Promise<void> = deleteDeviceDatabases,
): Promise<void> {
  const failures: unknown[] = [];
  let targetStorage = storage;
  if (targetStorage === undefined) {
    try {
      targetStorage = browserStorage();
    } catch (error: unknown) {
      failures.push(error);
    }
  }
  if (targetStorage != null) {
    for (const key of LOCAL_DATA_STORAGE_KEYS) {
      try {
        targetStorage.removeItem(key);
      } catch (error: unknown) {
        failures.push(error);
      }
    }
  }
  try { if (typeof window !== "undefined") window.sessionStorage.removeItem(HIKE_EXPLORE_ORIGIN_KEY); window.sessionStorage.removeItem(HIKE_EXPLORE_STATE_KEY); } catch (error: unknown) { failures.push(error); }
  // A mounted place-memory store keeps its own copy; drop it so the saved
  // places cannot reappear from memory after the keys are gone.
  invalidatePlaceMemoryCaches();
  try {
    await deleteDatabase();
  } catch (error: unknown) {
    failures.push(error);
  }
  if (failures.length > 0) {
    throw new Error("Could not clear all local data");
  }
}
