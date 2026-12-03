import { describe, expect, it } from "vitest";

import { decodeIndex, encodeIndex } from "@/application/route-library/index-codec";
import { FLAG, type IndexRow } from "@/application/route-library/types";

const located: IndexRow = {
  id: "pa-nj-ride", n: "River & ridge", k: "road", t: "twisty", q: 5, mi: 6.1,
  st: ["PA", "NJ"], p: [40.1234, -75.4321], pp: "start", bb: [-75.7, 40.1, -75.1, 41],
  f: FLAG.line | FLAG.merged, s: 0, c: "abcd?\\", sf: "m", o: [1],
};
const listOnly: IndexRow = {
  id: "pa-list-only", n: "Unlocated area", k: "area", t: "trail", q: 3, mi: null,
  st: ["PA"], p: null, pp: null, bb: null, f: 0, s: 1, c: null, sf: null,
};
const index = {
  version: "abcd1234", precision: 5, sources: ["Source A", "Source B"],
  stateCounts: { PA: 4, NJ: 1 },
  rows: [
    located,
    listOnly,
    { ...listOnly, id: "pa-town", p: [40, -75], pp: "town" },
    { ...listOnly, id: "pa-area", p: [41, -76], pp: "area", bb: [-77, 40, -75, 42], o: [] },
  ] satisfies readonly IndexRow[],
};

describe("the library index codec", () => {
  it("round trips every card field through compact JSON, including nulls and merged credits", () => {
    const compact = encodeIndex(index);
    expect(compact).not.toHaveProperty("rows");
    expect(decodeIndex(JSON.parse(JSON.stringify(compact)))).toStrictEqual(index);
  });

  it("still reads existing row-oriented packs and an empty compact pack", () => {
    expect(decodeIndex(index)).toEqual(index);
    const empty = { ...index, rows: [] };
    expect(decodeIndex(encodeIndex(empty))).toEqual(empty);
  });

  it("rejects unknown or mismatched columns instead of shifting fields between rides", () => {
    const compact = encodeIndex(index);
    expect(decodeIndex({ ...compact, columns: { ...compact.columns, p: [] } })).toBeNull();
    expect(decodeIndex({ ...compact, format: "columns-2" })).toBeNull();
  });
});
