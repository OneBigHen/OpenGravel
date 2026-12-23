import { describe, expect, it } from "vitest";

import { rideWords } from "@/application/route-library/ride-words";

const credit = { author: "Dupo24", sourceName: "BestBikingRoads", sourceUrl: "https://example.test", creditLine: "" };
const words = (name: string, scoreReason: string | null, summary: string | null, sourceRating: { value: number; scale: number; count: number | null } | null = null) =>
  rideWords({ name, scoreReason, summary: summary as string, sourceRating, credit });

describe("a library ride's stored text, as a rider reads it", () => {
  it("turns pure bookkeeping into a rating and a kind of road, and says nothing else", () => {
    expect(words("PA 87: Tunkhannock to Forksville", "BBR 4.0/5; 62 mi measured from the track; Rural roads. PA 87: Tunkhannock to Forksville.", "62 mi run — PA 87: Tunkhannock to Forksville — on rural roads."))
      .toEqual({ rating: "4 of 5 on BestBikingRoads", setting: "Country roads", about: null });
    expect(words("The Pass : Lexington", "BBR 4/5, by rsixer, added October 22, 2013; measured 48 mi (48.2 mi) from the hosted track.", "The Pass : Lexington: 48.2 mi measured in Virginia. BBR track added October 22, 2013; verify road conditions before riding."))
      .toEqual({ rating: "4 of 5 on BestBikingRoads", setting: null, about: null });
  });

  it("names the site the rating is from, and never makes one up", () => {
    expect(words("Kettle Road", "Unrated on MCR; 14 mi measured from the track. Kettle Road.", "14 mi run — Kettle Road.")).toEqual({ rating: null, setting: null, about: null });
    expect(words("Rutgers to Washington Rock", "MCR rating 4.5/5; 20 mi measured from the linked MCR GPX.", null).rating).toBe("4.5 of 5 on MotorcycleRoads");
    expect(words("Croom Road", "BBR 5/5 (1 review); 22 mi measured from the track.", null).rating).toBe("5 of 5 on BestBikingRoads (1 review)");
    expect(words("Backroad Hills", "9 mi loop near Blair", null, { value: 4.75, scale: 5, count: 0 }).rating).toBe("4.8 of 5 on BestBikingRoads");
  });

  it("keeps what the ride is like, without the title said again", () => {
    expect(words("Wolfsville, Boonsboro and Frederick", "Unrated on MCR; 45 mi measured from the track. 45 mi loop through Wolfsville, Boonsboro and Frederick at the foot of South Mountain.", "45 mi loop through Wolfsville, Boonsboro and Frederick at the foot of South Mountain.").about)
      .toBe("Loop through Wolfsville, Boonsboro and Frederick at the foot of South Mountain.");
    expect(words("NY-17A: Warwick–Southfields", "BBR rating 4/5; scenery 4/5; 17.4-mi measured track.", "NY-17A: Warwick–Southfields (17 mi / 17.4 mi measured track). Author: “A couple of really nice curves here, but beware of the cops.” Posted 2010-11-11 by Android_Andy. BBR rating 4/5. Track data 2010 vintage.").about)
      .toBe("Author: “A couple of really nice curves here, but beware of the cops.”");
    expect(words("Falls Road Scenic Byway", null, "Falls Road from Baltimore to the Pennsylvania line, through the Prettyboy Reservoir watershed.").about)
      .toBe("Falls Road from Baltimore to the Pennsylvania line, through the Prettyboy Reservoir watershed.");
  });

  it.each([
    "Permit required: $26.50 WV resident / $65 non-resident annual permit (2026).",
    "Motorcycles permitted, ATVs prohibited.",
    "Temporarily closed for trail maintenance as of the 2026-11-13 check.",
    "No gas inside the park.",
    "The high section past Islip Saddle often closes in winter.",
    "Motorcycle legality not established by these sources — verify with the BLM Moab Field Office before riding.",
    "Large trucks are banned on this road.",
  ])("never loses a warning: %s", (warning) => {
    expect(words("Some Ride", `BBR 4/5; 12 mi measured from the track. ${warning}`, `Some Ride: 12 mi measured. BBR track added 2010; ${warning}`).about).toContain(warning.replace(/\.$/, ""));
  });
});
