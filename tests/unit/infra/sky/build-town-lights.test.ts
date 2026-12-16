import { describe, expect, it } from "vitest";

import { build } from "../../../../infra/sky/build-town-lights.mjs";

const HEAD = "SUMLEV,STATE,COUNTY,PLACE,COUSUB,CONCIT,PRIMGEO_FLAG,FUNCSTAT,NAME,STNAME,ESTIMATESBASE2020,POPESTIMATE2020,POPESTIMATE2021,POPESTIMATE2022,POPESTIMATE2023";
const row = (sumlev: string, state: string, county: string, place: string, cousub: string, name: string, people: number) =>
  `${sumlev},${state},${county},${place},${cousub},00000,0,A,"${name}",X,0,0,0,0,${people}`;
const gaz = (rows: [string, number, number, number][]) =>
  ["USPS\tGEOID\tANSICODE\tNAME\tALAND\tAWATER\tALAND_SQMI\tAWATER_SQMI\tINTPTLAT\tINTPTLONG",
    ...rows.map(([id, land, lat, lon]) => `XX\t${id}\t0\tname\t${land}\t0\t0\t0\t${lat}\t${lon}`)].join("\n");

describe("town lights from the Census", () => {
  it("reads townships where they cover the land, towns elsewhere, and what each county leaves over", () => {
    const estimates = [HEAD,
      row("050", "42", "071", "00000", "00000", "Lancaster County", 560_000),
      row("061", "42", "071", "00000", "41216", "Lancaster city", 57_000),
      row("061", "42", "071", "00000", "41224", "Tiny township", 150),
      row("050", "42", "101", "00000", "00000", "Philadelphia County", 1_550_000),
      row("050", "24", "005", "00000", "00000", "Baltimore County", 850_000),
      row("162", "24", "000", "04000", "00000", "Towson, the big CDP", 0),
      row("162", "24", "000", "45000", "00000", "Laurel city", 30_000),
      row("157", "24", "005", "45000", "00000", "Laurel city", 30_000),
      row("162", "06", "000", "44000", "00000", "Los Angeles city", 3_800_000),
    ].join("\n");
    const { towns } = build({
      estimates,
      places: gaz([["2445000", 2e7, 39.1, -76.85], ["0644000", 1e9, 34.05, -118.24]]),
      cousubs: gaz([["4207141216", 1.87e7, 40.042, -76.301], ["4207141224", 1e7, 40.02, -76.32]]),
      counties: gaz([["42071", 2.5e9, 40.04, -76.25], ["42101", 3.5e8, 40.009, -75.133], ["24005", 1.5e9, 39.44, -76.62]]),
    });
    expect(towns.map((town: unknown[]) => [town[0], town[3]])).toEqual([
      ["Lancaster city", 57_000],
      ["Laurel city", 30_000],
      ["Lancaster County (outside towns)", 502_850],
      ["Philadelphia County (outside towns)", 1_550_000],
      ["Baltimore County (outside towns)", 820_000],
    ]);
    // Radius from land area: Lancaster city's 18.7 km² is a disc of about 2.44 km.
    expect(towns[0][4]).toBeCloseTo(2.44, 1);
  });
});
