/** Street photos near a place, as `/api/street-photos` answers (Mapillary). */

export interface StreetPhoto {
  readonly id: string;
  /** Mapillary's signed thumbnail, about 1024 px wide. */
  readonly thumbUrl: string;
  /** ISO date the photo was taken, or `null` when Mapillary does not say. */
  readonly capturedAt: string | null;
  readonly lat: number;
  readonly lon: number;
  /** Metres from the asked point. */
  readonly distanceMeters: number;
  /** Opens the photo in Mapillary's own viewer (attribution and "look around"). */
  readonly viewerUrl: string;
}

export interface StreetPhotosAnswer {
  readonly available: boolean;
  readonly photos: readonly StreetPhoto[];
}
