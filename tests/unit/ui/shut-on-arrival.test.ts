import { expect, it } from "vitest";

import { shutOnArrival } from "@/ui/next/shut-on-arrival";

const at = { lat: 40.13, lon: -75.51 };
const diner = { id: "d", name: "Diner", label: "Diner", context: "", provider: "opengravel", coordinate: at,
  hours: { zone: "America/New_York", ranges: [["2026-12-14T07:00", "2026-12-14T15:00"], ["2026-12-15T07:00", "2026-12-15T15:00"]] as [string, string][] } };
const two = Date.parse("2026-12-14T19:00:00Z"); // 2 pm in Pennsylvania

it("warns only when the place is known to be shut on arrival", () => {
  expect(shutOnArrival(diner, at, two, 30 * 60)).toBeNull();
  expect(shutOnArrival(diner, at, two, 90 * 60)).toBe("Closed when you get there");
  expect(shutOnArrival({ ...diner, hours: undefined } as never, at, two, 90 * 60)).toBeNull();
  expect(shutOnArrival(diner, { lat: 40.2, lon: -75.51 }, two, 90 * 60)).toBeNull();
  expect(shutOnArrival(diner, null, two, 90 * 60)).toBeNull();
  expect(shutOnArrival(diner, at, null, 90 * 60)).toBeNull();
  expect(shutOnArrival(diner, at, two, undefined)).toBeNull();
});
