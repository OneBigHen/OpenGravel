/**
 * What a language model made of a ride asked for in words the rules can't read
 * (#534), said again in words they can. The rules stay the only reader, so a
 * model can set nothing a rider could not have said: no road, no position, and a
 * place only when the rider named it.
 */

/** Reads words on this phone. `null`: nothing here can, or nothing was found in them. */
export interface RideWordsPort {
  readonly read: (words: string) => Promise<string | null>;
}

const ROADS: Readonly<Record<string, string>> = { twisty: "twisty roads", someGravel: "some gravel", mostlyDirt: "mostly dirt" };
const STOPS: ReadonlySet<string> = new Set(["coffee", "gas", "food", "overlook"]);
const plain = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

export function plainWords(answer: unknown, said: string): string | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { minutes, roads, stops, place, backBy, noTolls } = answer as Readonly<Record<string, unknown>>;
  const named = typeof place === "string" ? plain(place) : "";
  const parts = [
    ...(named.length > 1 && ` ${plain(said)} `.includes(` ${named} `) ? [`go to ${named}`] : []),
    ...(typeof minutes === "number" && minutes >= 30 && minutes <= 720 ? [`${Math.round(minutes)} minutes`] : []),
    ...(typeof roads === "string" && ROADS[roads] !== undefined ? [ROADS[roads]] : []),
    ...(Array.isArray(stops) ? [...new Set(stops)].filter((stop): stop is string => typeof stop === "string" && STOPS.has(stop)).map((stop) => `${stop} stop`) : []),
    ...(noTolls === true && /toll|turnpike|pike/i.test(said) ? ["no tolls"] : []),
    ...(typeof backBy === "string" && /^(?:dark|(?:[01]?\d|2[0-3]):[0-5]\d)$/.test(backBy) ? [`back by ${backBy}`] : []),
  ];
  return parts.length === 0 ? null : parts.join(", ");
}
