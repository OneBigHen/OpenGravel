#!/usr/bin/env node
/**
 * Builds town-lights.json: every town and township near the Mid-Atlantic with
 * its people and where it sits, so the server can estimate how dark the sky is
 * at an overlook (Walker's law: a town's sky glow falls off with distance to
 * the 2.5 power, and grows with its population).
 *
 * Sources, all US Census Bureau, public domain:
 *   sub-est2023.csv                 population estimates for towns and townships
 *   2020_Gaz_place_national.txt     where each town is, and its land area
 *   2020_Gaz_cousubs_national.txt   where each township is
 *   2020_Gaz_counties_national.txt  where each county is
 *
 * States with townships for all their land (PA, NJ, NY, OH) are read by
 * township, so suburbs outside a town line count. The others (MD, DE, WV, VA,
 * DC) are read by town. Either way, a county's people the towns or townships
 * leave over sit at the county's centre, spread over its area.
 *
 * Usage: node build-town-lights.mjs out.json census-dir
 */

import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Townships cover all the land here. */
const TOWNSHIP_STATES = new Set(["42", "34", "36", "39"]);
/** Towns and county remainders here. */
const TOWN_STATES = new Set(["24", "10", "54", "51", "11"]);
/** Far enough around PA and NJ that every glow reaching them is counted. */
const BOX = { south: 36.5, north: 45.5, west: -84.5, east: -71.5 };
/** Fewer people than this light nothing worth counting. */
const MIN_PEOPLE = 200;

function gazetteer(text) {
  const [head, ...rows] = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const names = head.split("\t").map((name) => name.trim());
  const at = (name) => names.indexOf(name);
  const geoid = at("GEOID"), lat = at("INTPTLAT"), lon = at("INTPTLONG"), land = at("ALAND");
  const out = new Map();
  for (const row of rows) {
    const cells = row.split("\t").map((cell) => cell.trim());
    out.set(cells[geoid], { lat: Number(cells[lat]), lon: Number(cells[lon]), landM2: Number(cells[land]) });
  }
  return out;
}

function csvRows(text) {
  const [head, ...rows] = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const names = head.split(",");
  // Names hold no commas in this file except quoted ones; read quoted fields properly.
  return rows.map((line) => {
    const cells = [];
    let cell = "", quoted = false;
    for (const char of line) {
      if (char === '"') quoted = !quoted;
      else if (char === "," && !quoted) { cells.push(cell); cell = ""; }
      else cell += char;
    }
    cells.push(cell);
    return Object.fromEntries(names.map((name, index) => [name, cells[index] ?? ""]));
  });
}

/** Pure: the light sources, from the four Census files' text. */
export function build({ estimates, places, cousubs, counties }) {
  const placeAt = gazetteer(places), cousubAt = gazetteer(cousubs), countyAt = gazetteer(counties);
  const rows = csvRows(estimates);
  const towns = [];
  const add = (name, where, people) => {
    if (where === undefined || !Number.isFinite(where.lat) || !(people >= MIN_PEOPLE)) return;
    if (where.lat < BOX.south || where.lat > BOX.north || where.lon < BOX.west || where.lon > BOX.east) return;
    const radiusKm = Math.sqrt(Math.max(where.landM2, 0) / Math.PI) / 1000;
    towns.push([name, Number(where.lat.toFixed(4)), Number(where.lon.toFixed(4)), people, Number(radiusKm.toFixed(2))]);
  };
  const inTowns = new Map();
  for (const row of rows) {
    const people = Number(row.POPESTIMATE2023);
    if (row.SUMLEV === "061" && TOWNSHIP_STATES.has(row.STATE)) {
      add(row.NAME, cousubAt.get(row.STATE + row.COUNTY + row.COUSUB), people);
      const county = row.STATE + row.COUNTY;
      inTowns.set(county, (inTowns.get(county) ?? 0) + people);
    } else if (row.SUMLEV === "162" && TOWN_STATES.has(row.STATE)) {
      add(row.NAME, placeAt.get(row.STATE + row.PLACE), people);
    } else if (row.SUMLEV === "157" && TOWN_STATES.has(row.STATE)) {
      const county = row.STATE + row.COUNTY;
      inTowns.set(county, (inTowns.get(county) ?? 0) + people);
    }
  }
  for (const row of rows) {
    // What the towns (or townships) leave over: a county with none listed (Philadelphia, New York City's
    // boroughs) is one light at its centre.
    if (row.SUMLEV !== "050" || !(TOWN_STATES.has(row.STATE) || TOWNSHIP_STATES.has(row.STATE))) continue;
    const county = row.STATE + row.COUNTY;
    add(`${row.NAME} (outside towns)`, countyAt.get(county), Number(row.POPESTIMATE2023) - (inTowns.get(county) ?? 0));
  }
  return { source: "US Census Bureau: 2023 population estimates, 2020 gazetteer", towns };
}

function invokedDirectly() {
  try {
    return process.argv[1] !== undefined && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  const [output, dir] = process.argv.slice(2);
  if (!output || !dir) {
    console.error("usage: build-town-lights.mjs out.json census-dir");
    process.exit(2);
  }
  const read = (name) => readFileSync(join(dir, name), "utf8");
  const result = build({
    estimates: read("sub-est2023.csv"), places: read("2020_Gaz_place_national.txt"),
    cousubs: read("2020_Gaz_cousubs_national.txt"), counties: read("2020_Gaz_counties_national.txt"),
  });
  writeFileSync(output, JSON.stringify(result));
  console.log(`${result.towns.length} light sources → ${output}`);
}
