/**
 * "What's here?": what is known about any spot on the map, however remote.
 *
 * Every part is asked for and answered on its own, so a slow or broken source
 * takes only its own row with it. A part that could not be read says so; it is
 * never shown as "nothing here", and nothing here ever grants access or calls
 * a road safe.
 */

import type { OpeningHours } from "@/application/places/opening-hours";

export const HERE_PARTS = ["land", "weather", "stops", "water", "stories", "animals", "ground", "sky", "roads"] as const;
export type HerePartId = (typeof HERE_PARTS)[number];

export const isHerePart = (value: string | null): value is HerePartId => (HERE_PARTS as readonly (string | null)[]).includes(value);

export const HERE_TITLES: Readonly<Record<HerePartId, string>> = {
  land: "Whose land",
  weather: "Right now",
  stops: "Nearest stops",
  water: "Rivers",
  stories: "Nearby places and stories",
  animals: "Animals seen around here",
  ground: "Under your wheels",
  sky: "Tonight's sky",
  roads: "Road record",
};

export interface HereItem {
  readonly name: string;
  readonly note?: string;
  readonly href?: string;
  readonly hours?: OpeningHours;
}

export interface HereSource { readonly name: string; readonly href: string }

export type HereAnswer =
  /** `known: false` is an answer too: the source was read and holds nothing for this spot. */
  | { readonly status: "ok"; readonly known: boolean; readonly headline?: string; readonly detail?: string; readonly items?: readonly HereItem[]; readonly source: HereSource }
  | { readonly status: "unavailable" };
