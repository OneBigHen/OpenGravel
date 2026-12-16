import { describe, expect, it } from "vitest";

import {
  arrivalFromInput,
  arrivalTargetAt,
  arrivalIsLate,
  arrivalTargetOf,
  arriveByTime,
  arrivalLeadSeconds,
  departureForArrival,
  lingerSeconds,
} from "@/application/planner/arrive-by";
import { newPointId, newStopId } from "@/domain/ride/ids";
import { validateTimeIntent } from "@/domain/ride/validate";

/** NV-09: the departure follows from the arrival and the route's time. */
describe("arrive-by", () => {
  const arrival = { date: "2026-06-21", localTime: "18:00" };

  it("leaves the route's duration before the arrival", () => {
    const departure = departureForArrival(arrival, 5_400);
    expect(departure).toEqual({ kind: "future", at: new Date(2026, 5, 21, 16, 30).toISOString() });
  });

  it("refuses a malformed arrival or duration", () => {
    expect(departureForArrival({ date: "2026-6-21", localTime: "18:00" }, 60)).toBeNull();
    expect(departureForArrival({ date: "2026-06-21", localTime: "25:00" }, 60)).toBeNull();
    expect(departureForArrival(arrival, Number.NaN)).toBeNull();
  });

  it("is late only past the tolerance", () => {
    expect(arrivalIsLate(arrival, 5_400, new Date(2026, 5, 21, 16, 40))).toBe(false);
    expect(arrivalIsLate(arrival, 5_400, new Date(2026, 5, 21, 16, 50))).toBe(true);
  });

  it("round-trips through the time intent and the datetime field", () => {
    const time = arriveByTime(arrival);
    expect(validateTimeIntent(time)).toEqual([]);
    expect(arrivalTargetOf(time)).toEqual(arrival);
    expect(arrivalTargetOf({ kind: "none" })).toBeNull();
    expect(arrivalFromInput("2026-06-21T18:00")).toEqual(arrival);
    expect(arrivalFromInput("")).toBeNull();
    // An instant reads back as the device's own calendar and clock, to the minute.
    expect(arrivalTargetAt(new Date(2026, 11, 16, 7, 4, 30).getTime())).toEqual({ date: "2026-12-16", localTime: "07:04" });
    expect(arrivalTargetAt(Number.NaN)).toBeNull();
  });
});

describe("an arrival at a stop", () => {
  // A straight ride north: start, the overlook a third of the way, the bar at the end.
  const line = Array.from({ length: 31 }, (_, index) => ({ lon: -76.7, lat: 39.9 + index * 0.003 }));
  const start = { id: newPointId(), kind: "start" as const, coordinate: line[0]!, provenance: { type: "derived" as const, reason: "test" } };
  const finish = { ...start, id: newPointId(), kind: "finish" as const, coordinate: line[30]!, label: "Victor's" };
  const overlook = { id: newStopId(), kind: "stop" as const, coordinate: line[10]!, label: "Top of York", lingerMinutes: 30, provenance: start.provenance };
  const at = { ...arriveByTime({ date: "2026-12-16", localTime: "16:22" }), atStopId: overlook.id };

  it("leaves by the legs up to the stop, and the finish counts the stay", () => {
    const lead = arrivalLeadSeconds({ start, finish, stops: [overlook], time: at }, line, 3_000);
    expect(lead).toBeCloseTo(1_000, -1);
    expect(arrivalLeadSeconds({ start, finish, stops: [overlook], time: arriveByTime({ date: "2026-12-16", localTime: "17:30" }) }, line, 3_000)).toBe(4_800);
    expect(lingerSeconds([overlook, { lingerMinutes: undefined }])).toBe(1_800);
  });

  it("counts the stays before the stop, not after", () => {
    const first = { ...overlook, id: newStopId(), coordinate: line[5]!, lingerMinutes: 10 };
    const lead = arrivalLeadSeconds({ start, finish, stops: [first, overlook], time: at }, line, 3_000);
    expect(lead).toBeCloseTo(1_000 + 600, -1);
  });

  it("reads an overlook up a footpath where the road comes nearest it", () => {
    // ~600 m east of the road: past a leg's lane-wide reach, within a short walk.
    const uphill = { ...overlook, coordinate: { lon: line[10]!.lon + 0.007, lat: line[10]!.lat } };
    expect(arrivalLeadSeconds({ start, finish, stops: [uphill], time: at }, line, 3_000)).toBeCloseTo(1_000, -1);
  });

  it("is not measured when the stop is off this line (a route for an older ride)", () => {
    const away = { ...overlook, coordinate: { lon: -76.5, lat: 39.93 } };
    expect(arrivalLeadSeconds({ start, finish, stops: [away], time: at }, line, 3_000)).toBeNull();
    expect(arrivalLeadSeconds({ start: null, finish, stops: [overlook], time: at }, line, 3_000)).toBeNull();
  });
});
