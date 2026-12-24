import { describe, expect, it } from "vitest";

import { awayWords, bestNear, namesARoad, narrowed, resultsTitle, ridesNamed, ridesNear, searchRows, stateFromText, stateTiles } from "@/application/route-library/discover";
import { FLAG, type IndexRow } from "@/application/route-library/types";

function row(id: string, patch: Partial<IndexRow> = {}): IndexRow {
  return { id, n: id, k: "road", t: "twisty", q: 3, mi: 40, st: ["NC"], p: [35.5, -83.5], pp: "start", bb: null, f: FLAG.line, s: 0, c: null, sf: "p", ...patch };
}

const asheville: readonly [number, number] = [35.6, -82.55];

describe("searchRows", () => {
  const rows = [
    row("dragon", { n: "Tail of the Dragon", q: 5, st: ["TN", "NC"] }),
    row("dragon-al", { n: "Dragon Tail AL", q: 4, st: ["AL"] }),
    row("blue", { n: "Blue Ridge Parkway", q: 5, st: ["VA", "NC"] }),
    row("needles", { n: "Needles Highway", q: 5, st: ["SD"] }),
    row("cafe", { n: "Café Loop", q: 3, st: ["TX"] }),
  ];

  it("finds by name, ignoring case and accents, a name that starts with the text first", () => {
    expect(searchRows(rows, "DRAGON").map((r) => r.id)).toEqual(["dragon-al", "dragon"]);
    expect(searchRows(rows, "cafe").map((r) => r.id)).toEqual(["cafe"]);
  });

  it("a typed state name or code lists that whole state", () => {
    expect(searchRows(rows, "north carolina").map((r) => r.id).sort()).toEqual(["blue", "dragon"]);
    expect(searchRows(rows, "SD").map((r) => r.id)).toEqual(["needles"]);
  });

  it("a name and a state together narrow to both", () => {
    expect(searchRows(rows, "dragon tn").map((r) => r.id)).toEqual(["dragon"]);
  });

  it("forgives one slip a word, and reads road words however they are written", () => {
    expect(searchRows(rows, "draogn").map((r) => r.id)).toEqual(["dragon-al", "dragon"]);
    expect(searchRows(rows, "blue rigde pkwy").map((r) => r.id)).toEqual(["blue"]);
    expect(searchRows([row("sky", { n: "Skyline Drive" })], "skyline drve").map((r) => r.id)).toEqual(["sky"]);
    expect(searchRows(rows, "blue zzzz")).toEqual([]);
  });

  it("puts the ride within reach before a better one far away", () => {
    const rivers = [
      row("ky", { n: "River Road Ride", q: 5, p: [38, -84.5] }),
      row("pa", { n: "Delaware River Road", q: 3, p: [40.4, -75] }),
      row("la", { n: "River Road", q: 2, p: [30, -91] }),
    ];
    expect(searchRows(rivers, "river rd", [40.18, -75.1]).map((r) => r.id)).toEqual(["pa", "ky", "la"]);
    expect(searchRows(rivers, "river rd").map((r) => r.id)).toEqual(["ky", "la", "pa"]);
  });

  it("returns every row for empty text and none for text nothing matches", () => {
    expect(searchRows(rows, "  ")).toHaveLength(5);
    expect(searchRows(rows, "zzzz")).toEqual([]);
  });
});

describe("stateFromText", () => {
  it("reads names and codes", () => {
    expect(stateFromText("West Virginia")).toBe("WV");
    expect(stateFromText("nc")).toBe("NC");
    expect(stateFromText("dragon")).toBeNull();
  });
});

describe("ridesNear", () => {
  const near = [
    row("a", { q: 3, p: [35.7, -82.5] }),
    row("b", { q: 5, p: [35.9, -82.4] }),
    row("c", { q: 4, p: [35.55, -82.6] }),
    row("d", { q: 4, p: [35.5, -82.2] }),
    row("e", { q: 3, p: [35.4, -82.7] }),
    row("far", { q: 5, p: [44.0, -100.0] }),
    row("nowhere", { q: 5, p: null, pp: null }),
  ];

  it("takes rides within 75 mi, best score first, then the nearer", () => {
    const result = ridesNear(near, asheville);
    expect(result.radiusMiles).toBe(75);
    expect(result.rows.map((r) => r.id)).toEqual(["b", "c", "d", "a", "e"]);
  });

  it("with fewer than five inside, takes the nearest twenty, nearest first", () => {
    const result = ridesNear(near.slice(0, 3).concat(row("far", { p: [44, -100] })), asheville);
    expect(result.radiusMiles).toBeNull();
    expect(result.rows.map((r) => r.id)).toEqual(["c", "a", "b", "far"]);
  });

  it("leaves out rides with no place", () => {
    expect(ridesNear(near, asheville).rows.map((r) => r.id)).not.toContain("nowhere");
  });
});

describe("awayWords", () => {
  it("rounds like a rider says it, and hedges when the place is only the area", () => {
    expect(awayWords(row("x", { p: [35.6, -82.55] }), asheville)).toBe("Starts near you");
    expect(awayWords(row("x", { p: [35.7, -82.5] }), asheville)).toBe("7 mi away");
    expect(awayWords(row("x", { p: [35.9, -82.4] }), asheville)).toBe("20 mi away");
    expect(awayWords(row("x", { p: [35.9, -82.4], pp: "area" }), asheville)).toBe("About 20 mi away");
    expect(awayWords(row("x", { p: null, pp: null }), asheville)).toBeNull();
    expect(awayWords(row("x"), undefined)).toBeNull();
  });
});

describe("bestNear", () => {
  const all = [
    row("five-far", { q: 5, p: [30, -90] }),
    row("five-near", { q: 5, p: [35.6, -82.5] }),
    row("four-near", { q: 4, p: [35.6, -82.5] }),
    row("three-near", { q: 3, p: [35.6, -82.5] }),
    row("five-nowhere", { q: 5, p: null, pp: null }),
  ];

  it("lists only Standout and Great ride, best score first, then nearest the view, never a ride with no place", () => {
    expect(bestNear(all, asheville).map((r) => r.id)).toEqual(["five-near", "five-far", "four-near"]);
  });

  it("stops at the count asked for", () => {
    expect(bestNear(all, asheville, 1).map((r) => r.id)).toEqual(["five-near"]);
  });
});

describe("stateTiles", () => {
  it("counts a ride in every state it crosses, by name", () => {
    const tiles = stateTiles([row("a", { st: ["TN", "NC"] }), row("b", { st: ["NC"] }), row("c", { st: ["AL"] })]);
    expect(tiles).toEqual([
      { code: "AL", name: "Alabama", count: 1 },
      { code: "NC", name: "North Carolina", count: 2 },
      { code: "TN", name: "Tennessee", count: 1 },
    ]);
  });
});

describe("narrowed and resultsTitle", () => {
  const none = { types: [], standout: false, state: undefined, search: "", near: false } as const;

  it("is not narrowed until the rider picks something", () => {
    expect(narrowed(none)).toBe(false);
    expect(narrowed({ ...none, search: " " })).toBe(false);
    expect(narrowed({ ...none, state: "NC" })).toBe(true);
    expect(narrowed({ ...none, near: true })).toBe(true);
  });

  it("says what is listed in rider words", () => {
    expect(resultsTitle({ ...none, state: "NC" })).toBe("Rides in North Carolina");
    expect(resultsTitle({ ...none, types: ["twisty"], state: "NC" })).toBe("Twisty rides in North Carolina");
    expect(resultsTitle({ ...none, types: ["twisty", "scenic"], standout: true })).toBe("Standout Twisty or Scenic rides");
    expect(resultsTitle({ ...none, near: true })).toBe("Rides near you");
    expect(resultsTitle({ ...none, types: ["trips"] })).toBe("Big trips");
    expect(resultsTitle({ ...none, search: "dragon" })).toBe("Rides matching “dragon”");
  });
});

describe("rides by the name typed in Where to?", () => {
  const ride = (id: string, n: string, p: readonly [number, number], q = 4): IndexRow => ({ id, n, k: "road", t: "twisty", q, mi: 30, st: ["PA"], p, pp: "start", bb: null, f: 1, s: 0, c: null, sf: null });
  const HOME = [40.18, -75.1] as const;
  const rides = [
    ride("a", "Route 611 North, Easton to Bushkill", [40.69, -75.21]), ride("b", "River Road Rt 32", [40.36, -74.95]), ride("c", "Hawk Mountain Road", [40.63, -75.99]),
    ride("d", "Rt 6119 Ramble", [40.3, -75.2]), ride("e", "Route 611 of the West", [34.1, -118.2], 5), ride("f", "Lunch at Hawk Point", [40.9, -75.0], 5),
  ];
  const ids = (text: string): string[] => ridesNamed(rides, text, HOME).map((row) => row.id);

  it("finds a road however it is written, and never another number", () => {
    for (const text of ["route 611", "rt 611", "Rte 611", "pa 611", "611"]) expect(ids(text)).toEqual(["a"]);
    expect(ids("river rd")).toEqual(["b"]);
    expect(ids("hawk m")).toEqual(["c"]);
    expect(ids("hawk")).toEqual(["c", "f"]);
    expect(ids("ri")).toEqual([]);
  });

  it("knows a road from a town or a shop", () => {
    for (const text of ["route 32", "pa 125", "River Rd", "Old York Road"]) expect(namesARoad(text)).toBe(true);
    for (const text of ["new hope", "wawa", "25 W State St Doylestown", "18938"]) expect(namesARoad(text)).toBe(false);
  });
});
