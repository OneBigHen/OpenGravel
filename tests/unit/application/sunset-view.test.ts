import { describe, expect, it } from "vitest";

import {
  compassWord,
  facesAzimuth,
  mappedToward,
  HORIZON_DIRECTIONS,
  nextSunsetMs,
  sunsetViewAt,
  type ViewpointHorizon,
} from "@/application/discover/sunset-view";
import { calculateSunset } from "@/application/long-trip/daylight";
import { destination, measureHorizon, parseDirection, type HeightSampler } from "@/application/discover/viewpoint-horizon";
import { haversine } from "@/domain/geometry/analysis";

import { checkAgainstTags, isAView, isOpenTower } from "../../../scripts/build-viewpoint-horizons";

const STATE_COLLEGE = { lat: 40.79, lon: -77.86 };
// Noon EST, 21 Dec 2026: the day's sunset is about 4:46 pm EST (21:46 UTC).
const WINTER_NOON = Date.parse("2026-12-21T17:00:00Z");
const SUMMER_NOON = Date.parse("2026-06-21T16:00:00Z");

function flat(tenths: number, fall = 0, extra: Partial<ViewpointHorizon> = {}): ViewpointHorizon {
  const all = (value: number) => Array<number>(HORIZON_DIRECTIONS).fill(value);
  return { h: all(tenths), n: all(fall / 4), f: all(fall), ...extra };
}

/** A rim `rim` m high and a valley `valley` m below toward every direction within ±`width`° of `bearing`; level elsewhere. */
function fallingToward(bearing: number, valley: number, rim = valley / 4, width = 30): ViewpointHorizon {
  const toward = (value: number) => Array.from({ length: HORIZON_DIRECTIONS }, (_, index) => {
    const gap = Math.abs((((index * 5 - bearing) % 360) + 540) % 360 - 180);
    return gap <= width ? value : 0;
  });
  return { h: Array<number>(HORIZON_DIRECTIONS).fill(-2), n: toward(rim), f: toward(valley) };
}

describe("next sunset", () => {
  it("agrees with the NOAA sunset to within two minutes", () => {
    const mine = nextSunsetMs(STATE_COLLEGE, WINTER_NOON)!;
    const noaa = Date.parse(calculateSunset(STATE_COLLEGE, "2026-12-21T17:00:00Z")!.sunset);
    expect(Math.abs(mine - noaa)).toBeLessThan(2 * 60_000);
  });

  it("after dark, is tomorrow's", () => {
    const tonight = nextSunsetMs(STATE_COLLEGE, WINTER_NOON)!;
    const tomorrow = nextSunsetMs(STATE_COLLEGE, tonight + 60 * 60_000)!;
    expect(tomorrow - tonight).toBeGreaterThan(23.9 * 3_600_000);
    expect(tomorrow - tonight).toBeLessThan(24.1 * 3_600_000);
  });
});

describe("sunset view", () => {
  it("an open horizon keeps the sun to the standard sunset", () => {
    const view = sunsetViewAt(flat(-3, 120), STATE_COLLEGE, WINTER_NOON)!;
    expect(view.ridgeMinutes).toBe(0);
    // December sun sets well south of west at 41°N.
    expect(view.azimuth).toBeGreaterThan(232);
    expect(view.azimuth).toBeLessThan(244);
  });

  it("a ridge 3° high ends the day about 20 minutes early at 41°N", () => {
    const winter = sunsetViewAt(flat(30, 120), STATE_COLLEGE, WINTER_NOON)!;
    const summer = sunsetViewAt(flat(30, 120), STATE_COLLEGE, SUMMER_NOON)!;
    // The solstice sun sets on a slant, so a ridge costs more than at the equinox's ~17 minutes.
    expect(winter.ridgeMinutes).toBeGreaterThanOrEqual(18);
    expect(winter.ridgeMinutes).toBeLessThanOrEqual(25);
    expect(summer.ridgeMinutes).toBeGreaterThanOrEqual(18);
    expect(summer.ridgeMinutes).toBeLessThanOrEqual(25);
    const equinox = sunsetViewAt(flat(30, 120), STATE_COLLEGE, Date.parse("2026-03-20T16:00:00Z"))!;
    expect(equinox.ridgeMinutes).toBeLessThan(winter.ridgeMinutes);
  });

  it("is a view only when the rim drops toward the sunset", () => {
    expect(sunsetViewAt(fallingToward(235, 150), STATE_COLLEGE, WINTER_NOON)!.faces).toBe(true);
    expect(sunsetViewAt(fallingToward(90, 150), STATE_COLLEGE, WINTER_NOON)!.faces).toBe(false);
    // A gentle slope is not an overlook, and neither is a valley with no rim.
    expect(sunsetViewAt(fallingToward(235, 20), STATE_COLLEGE, WINTER_NOON)!.faces).toBe(false);
    expect(sunsetViewAt(fallingToward(235, 150, 4), STATE_COLLEGE, WINTER_NOON)!.faces).toBe(false);
  });

  it("a summit's gentle side is not its view: the rim must be near its steepest", () => {
    const summit = fallingToward(235, 120, 20);
    const cliff = fallingToward(60, 300, 90);
    const both: ViewpointHorizon = { h: summit.h, n: summit.n.map((value, index) => Math.max(value, cliff.n[index]!)), f: summit.f.map((value, index) => Math.max(value, cliff.f[index]!)) };
    expect(facesAzimuth(both, 238).faces).toBe(false);
    expect(facesAzimuth(both, 60).faces).toBe(true);
  });

  it("the mapper's direction outranks the terrain, both ways", () => {
    const tagged = facesAzimuth(flat(-2, 0, { dir: [270] }), 238);
    expect(tagged).toEqual({ faces: true, evidence: "tagged" });
    const taggedAway = facesAzimuth({ ...fallingToward(238, 200), dir: [90] }, 238);
    expect(facesAzimuth(fallingToward(238, 200), 238).faces).toBe(true);
    expect(taggedAway).toEqual({ faces: false, evidence: "tagged" });
  });

  it("a mapped sector is its own edges, not 45° past them", () => {
    const sector = flat(-2, 0, { arc: [[90, 180]] });
    expect(facesAzimuth(sector, 135).faces).toBe(true);
    expect(facesAzimuth(sector, 188).faces).toBe(true);
    expect(facesAzimuth(sector, 225).faces).toBe(false);
    // A sector across north.
    expect(facesAzimuth(flat(-2, 0, { arc: [[300, 30]] }), 350).faces).toBe(true);
    expect(mappedToward(sector, 140)).toBe(140);
    expect(mappedToward(sector, 188)).toBe(180);
    expect(mappedToward(flat(-2, 0, { dir: [250, 90] }), 238)).toBe(250);
  });

  it("a climbable tower sees every way, whatever its direction tag names", () => {
    expect(facesAzimuth(flat(-2, 0, { tower: true, dir: [90] }), 295)).toEqual({ faces: true, evidence: "tower" });
  });

  it("a tower sees every way; flat land with no tag is never a guessed view", () => {
    expect(facesAzimuth(flat(-2, 0, { tower: true }), 238)).toEqual({ faces: true, evidence: "tower" });
    expect(facesAzimuth(flat(-2, 0), 238)).toEqual({ faces: false, evidence: "terrain" });
  });

  it("refuses a malformed horizon", () => {
    expect(sunsetViewAt({ h: [1, 2, 3], n: [], f: [] }, STATE_COLLEGE, WINTER_NOON)).toBeNull();
  });
});

describe("measuring a horizon", () => {
  const at = { lat: 41, lon: -77.5 };
  // A 300 m bench: the rim drops 200 m to a valley east of the eye, and a
  // ridge 400 m above the eye stands 5 km to the west.
  const terrain: HeightSampler = (point) => {
    const east = haversine(at, { lat: at.lat, lon: point.lon }) * Math.sign(point.lon - at.lon);
    if (east > 300) return 100;
    if (east < -4_800 && east > -5_200) return 700;
    return 300;
  };

  it("finds the drop and the far ridge", () => {
    const measured = measureHorizon(terrain, at)!;
    expect(measured.eye).toBe(302);
    // East (index 18): a rim and a valley 200 m below the eye, open to the sky.
    expect(measured.f[18]).toBeGreaterThanOrEqual(195);
    // The rim is 300 m out, so only the last of the 120–400 m samples drop.
    expect(measured.n[18]).toBeGreaterThanOrEqual(30);
    expect(measured.h[18]).toBeLessThan(0);
    // West (index 54): the near face of a ridge 398 m above the eye, 4.8 km out: 4.7° up.
    expect(measured.h[54]).toBeGreaterThanOrEqual(45);
    expect(measured.h[54]).toBeLessThanOrEqual(48);
    expect(measured.f[54]).toBeLessThan(5);
    expect(measured.n[54]).toBeLessThan(5);
  });

  it("has no answer without ground under the eye", () => {
    expect(measureHorizon(() => null, at)).toBeNull();
  });

  it("walks to the right place", () => {
    const point = destination(at, 90, 10_000);
    expect(haversine(at, point)).toBeCloseTo(10_000, -1);
    expect(point.lon).toBeGreaterThan(at.lon);
  });
});

describe("OSM direction tags", () => {
  it("reads degrees, compass words, lists and sectors", () => {
    expect(parseDirection("270")).toEqual({ dir: [270] });
    expect(parseDirection("SW")).toEqual({ dir: [225] });
    expect(parseDirection("100;120")).toEqual({ dir: [100, 120] });
    expect(parseDirection("200-280")).toEqual({ arc: [[200, 280]] });
    expect(parseDirection("NW-NE;180")).toEqual({ dir: [180], arc: [[315, 45]] });
    expect(parseDirection("view")).toBeUndefined();
    expect(parseDirection(undefined)).toBeUndefined();
  });
});

describe("lookout towers", () => {
  const tower = (extra: Record<string, string>) => ({ man_made: "tower", "tower:type": "observation", ...extra });

  it("counts a tower only when a rider can climb it", () => {
    expect(isOpenTower(tower({ name: "Mount Davis Observation Tower" }))).toBe(true);
    expect(isOpenTower(tower({ name: "Bowman's Hill Tower", height: "38" }))).toBe(true);
    // Fire towers: cab often locked, stairs sometimes closed; PA calls many "Lookout Tower".
    expect(isOpenTower(tower({ name: "Pump Station Fire Tower" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Salem Firetower" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Rattlesnake Lookout Tower" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Duncannon Tower", alt_name: "Duncannon Fire Tower" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Pump Station Fire Tower", access: "yes" }))).toBe(true);
    // Rides, artwork, blinds and low platforms are not lookouts.
    expect(isOpenTower(tower({ name: "Kisses Tower", attraction: "drop_tower", height: "24" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Pavillion In The Trees", tourism: "artwork" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Bog Trail viewing platform" }))).toBe(false);
    expect(isOpenTower(tower({ name: "Mount Davis Observation Tower", access: "private" }))).toBe(false);
    expect(isOpenTower({ man_made: "tower", "tower:type": "communication" })).toBe(false);
  });

  it("leaves out a tower that is no view, unless a mapper marked one there", () => {
    expect(isAView(tower({ name: "Bird Blind" }))).toBe(false);
    expect(isAView(tower({ name: "Castle Point on Hudson", tourism: "viewpoint" }))).toBe(true);
    expect(isAView({ tourism: "viewpoint", name: "Hyner View" })).toBe(true);
    expect(isAView(undefined)).toBe(true);
  });
});

describe("the answer key", () => {
  it("measures the terrain rule against mappers' directions with the tag hidden", () => {
    const views = {
      right: { ...fallingToward(240, 150), dir: [240] },
      wrong: { ...fallingToward(60, 150), dir: [240] },
      sector: { ...fallingToward(240, 150), arc: [[200, 280]] as [number, number][] },
    };
    // `right` and `sector`: agree, no side wrongly a view. `wrong`: the terrain looks the other way (180° and none of the sides).
    expect(checkAgainstTags(views)).toEqual({ agree: 2, tagged: 3, wrong: 1, away: 9 });
  });
});

describe("compass words", () => {
  it("says the bearing the way a rider does", () => {
    expect(compassWord(238)).toBe("southwest");
    expect(compassWord(260)).toBe("west");
    expect(compassWord(359)).toBe("north");
  });
});
