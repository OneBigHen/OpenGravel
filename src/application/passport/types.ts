import type { PassportCollectionId } from "./collections";

/** One collectable place, as the passport endpoint serves it. */
export interface PassportPlace {
  readonly id: string;
  readonly name: string;
  readonly collection: PassportCollectionId;
  readonly lon: number;
  readonly lat: number;
}

/** A recorded ride, as the matcher needs it. Never leaves the device. */
export interface PassportTrace {
  readonly rideId: string;
  readonly name?: string;
  /** ISO time of the ride's last fix; a trace with no valid time cannot stamp. */
  readonly riddenAt: string;
  readonly geometry: readonly { readonly lon: number; readonly lat: number }[];
}

export interface PassportStamp {
  readonly placeId: string;
  readonly rideId: string;
  readonly stampedAt: string;
}
