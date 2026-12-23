import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import type { CatalogEntry } from "@/application/explore/catalog";
import type { IndexRow } from "@/application/route-library/types";
import { RideCardFacts } from "@/ui/explore/RideCardFacts";
import { RoutesHome } from "@/ui/explore/RoutesFind";
import { RowMiles } from "@/ui/next/LibraryTabs";

afterEach(cleanup);

const entry = (surfaceSummary: string | undefined, curvatureSummary = "6.8 mi of curves") => ({
  id: "a", name: "A", distanceKm: 100, geometry: [], curvatureSummary, ...(surfaceSummary === undefined ? {} : { surfaceSummary }),
}) as unknown as CatalogEntry;

describe("a row in the redesign's Library", () => {
  it.each([
    ["Mostly paved · 1 mi gravel", "3 mi away · 1 mi gravel · 6.8 mi of curves"],
    ["Mixed · 14 mi unpaved · 2 mi unknown", "3 mi away · 14 mi unpaved, 2 unknown · 6.8 mi of curves"],
    ["Paved", "3 mi away · Paved · 6.8 mi of curves"],
    ["Surface mostly unknown", "3 mi away · Surface mostly unknown · 6.8 mi of curves"],
    [undefined, "3 mi away · 6.8 mi of curves"],
  ])("says gravel before curves and never drops what is unknown: %s", (surface, words) => {
    render(<RideCardFacts entry={entry(surface)} className="x" row away="3 mi away" />);
    expect(screen.getByTestId("ride-card-facts").textContent?.replaceAll("\u00a0", " ")).toBe(words);
  });

  it("marks a worked-out time, and not the record's own", () => {
    const { rerender } = render(<RowMiles meters={100_000} minutes={135} timed />);
    expect(screen.getByTestId("row-time")).toHaveTextContent(/^2:15 h$/);
    rerender(<RowMiles meters={100_000} timed />);
    expect(screen.getByTestId("row-time")).toHaveTextContent(/^~\d:\d\d h$/);
    rerender(<RowMiles meters={null} timed />);
    expect(screen.queryByTestId("row-time")).toBeNull();
  });

  it("does not list a ride as near and again as a standout", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      id: `r${i}`, n: `Ride ${i}`, st: ["PA"], t: "twisty", k: "ride", q: 5, mi: 40, c: null, p: [40.7 + i * 0.05, -75.8], f: 0, s: 0,
    })) as unknown as readonly IndexRow[];
    render(<RoutesHome rows={rows} sources={["Somewhere"]} origin={[40.7, -75.8]} onNarrow={() => undefined} />);
    const names = (label: string) => within(screen.getByRole("list", { name: label })).getAllByTestId("library-row").map((row) => row.querySelector("strong")!.textContent);
    const near = names("Rides near you");
    expect(near).toHaveLength(3);
    expect(names("Standout rides").filter((name) => near.includes(name))).toEqual([]);
  });
});
