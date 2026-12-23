import { describe, expect, it } from "vitest";

import { isGasPump } from "@/server/geocoding/gas-pump";

const listed = (name: string, brand = "", what = "Gas station"): boolean => isGasPump({ name, brand, what });

describe("which gas listings are pumps", () => {
  it("keeps a station known by its sign or its name", () => {
    for (const name of ["Sunoco", "Gulf Oil", "Raceway Petroleum", "Miners Market", "Smith Oil Mart", "Keller's Country Store", "Yeager's Fuel", "7-Eleven Fuel"]) expect(listed(name), name).toBe(true);
    expect(listed("Myers Service", "Exxon")).toBe(true);
  });
  it("never sends a rider low on gas to a heating-oil dealer, a scale, a card yard or a charger", () => {
    for (const name of ["Lehighton Oil & Heat", "JJ Adams Fuel Oil Co., LLC", "CAT Scale", "Pacific Pride", "Blue Rhino Propane Exchange", "Appalachian Oil & Gas Resources", "Dickinson College Charging Station", "Weaver Oil", "Jefferson County Airport"]) expect(listed(name), name).toBe(false);
    expect(listed("CNG-Love's Alternative Energy", "Love's")).toBe(false);
    expect(listed("Quarles Fleet Fueling", "Quarles")).toBe(false);
    expect(listed("Maryland Yacht Club", "", "Fuel dock")).toBe(false);
  });
});
