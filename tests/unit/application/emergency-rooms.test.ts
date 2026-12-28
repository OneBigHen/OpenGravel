import { describe, expect, it } from "vitest";

import { loadEmergencyRooms, nearestEmergencyRooms } from "@/application/safety/emergency-rooms";

describe("nearest emergency rooms", () => {
  it("names the hospitals a rider in the backcountry would be taken to, never a clinic", async () => {
    const list = await loadEmergencyRooms();
    const names = (lat: number, lon: number) => nearestEmergencyRooms({ lat, lon }, list).map(({ name }) => name);
    expect(names(41.7, -77.4)[0]).toBe("UPMC Wellsboro");
    expect(names(38.7, -79.53)).toEqual(["Davis Memorial Hospital", "Grant Memorial Hospital"]);
    expect(names(39.97, -77.42).join()).toMatch(/Chambersburg|Carlisle|Waynesboro|Gettysburg/);
    expect(list.rooms.length).toBeGreaterThan(4_000);
    expect(list.rooms.filter(([name]) => /psychiat|orthop|surgical|\bVA\b|\bcancer\b|children|pain institute/i.test(name)).map(([name]) => name)).toEqual([]);
    expect(list.rooms.every(([name, lat, lon, phone]) => name !== "" && lat > -15 && lat < 72 && Number.isFinite(lon) && /^(?:\d{10})?$/.test(phone))).toBe(true);
  });

  it("gives distance, direction and a phone number, and nothing far out at sea", () => {
    const list = { asOf: "2026-12-28", rooms: [["Far", 41, -77, ""], ["North General", 40.1, -77, "5705550100"]] as const };
    expect(nearestEmergencyRooms({ lat: 40, lon: -77 }, list)).toMatchObject([{ name: "North General", away: "6.9 mi north", phone: "5705550100" }, { name: "Far", away: "69 mi north", phone: null }]);
    expect(nearestEmergencyRooms({ lat: 30, lon: -60 }, list)).toEqual([]);
  });
});
