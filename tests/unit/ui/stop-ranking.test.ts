import { expect, it } from "vitest";
import { METERS_PER_MILE as MI, type AlongStop } from "@/application/map-layers";
import { rankAlong, rankNearby } from "@/ui/place/stop-ranking";

const start = Date.parse("2026-12-12T18:00:00Z");
const trip = { departure: start, meters: 200 * MI, seconds: 200 * 60, range: 140, sunset: null };
const hours = { zone: "America/New_York", ranges: [["2026-12-12T07:00", "2026-12-12T14:00"]] } as const;
function station(mile: number, off = 0, known = false): AlongStop {
  return { alongMeters: mile * MI, offMeters: off * MI, feature: {
    name: String(mile), id: String(mile), layerId: "fuel", weight: null, detail: null,
    ...(known ? { hours } : {}), geometry: { type: "Point", coordinates: [-75, 40] },
  } };
}

it("uses only the outbound half of the detour for arrival and checks local hours there", () => {
  const rows = rankAlong([station(59, 1, true), station(30, 1, true), station(40, 0, true)], "food", trip);
  expect(rows.map(row => row.place.name)).toEqual(["40", "30", "59"]);
  expect(rows[1]).toMatchObject({ extra: 2, arrival: start + 31 * 60_000, hours: "Open till 2 pm" });
  expect(rows[2]?.hours).toBe("Closed by then");
});

it("recommends the last reachable fill before the next listed pump exceeds usable range", () => {
  const stops = [station(162), station(15), station(100, 1), station(110, 0, true)];
  const best = rankAlong(stops, "gas", trip)[0];
  expect(best?.mile).toBe(100);
  expect(best?.reason).toMatch(/62 mi.*140 mi/);
  expect(rankAlong(stops, "gas", { ...trip, range: 220 })[0]?.mile).toBe(15);
});

it("prefers lodging by dusk, or near the finish, and never guesses hours", () => {
  const stops = [station(4), station(78), station(199)];
  expect(rankAlong(stops, "lodging", { ...trip, sunset: start + 80 * 60_000 })[0]?.mile).toBe(78);
  expect(rankAlong(stops, "lodging", trip)[0]).toMatchObject({ mile: 199, hours: "Hours unknown" });
});

it("ranks nearby places by open state and distance", () => {
  const places = [false, true, true].map((openNow, i) => ({
    name: String(i), label: "", context: "", id: String(i), provider: "fixture", openNow,
    coordinate: { lat: [40, 42, 41][i]!, lon: -75 },
  }));
  expect(rankNearby(places, { lat: 40, lon: -75 }, start).map(r => r.place.name)).toEqual(["2", "1", "0"]);
});

it("counts both station access legs against the next tank", () => {
  const best = rankAlong([station(100, 1), station(239, 1)], "gas", { ...trip, meters: 260 * MI })[0];
  expect(best).toMatchObject({ onwardOutOfRange: true, reason: expect.stringContaining("even after a fill") });
});

it("prefers a reachable fuel chain and skips intervening pumps that strand the rider", () => {
  const rows = rankAlong([station(100), station(100.1, 1.2), station(239)], "gas", { ...trip, meters: 260 * MI });
  expect(rows[0]).toMatchObject({ mile: 100, reason: expect.stringContaining("139 mi") });
  expect(rows[1]?.reason).toContain("even after a fill");
});
