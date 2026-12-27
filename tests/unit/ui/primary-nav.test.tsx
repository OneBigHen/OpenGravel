/**
 * The primary navigation's labels. The owner review of 2026-09-21 found two
 * adjacent inline links with no separator reading as one run of text
 * ("ExploreRides library"): the separation is markup, and every link keeps its
 * own accessible name.
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { PrimaryNav } from "@/ui/nav/PrimaryNav";

afterEach(() => cleanup());

describe("PrimaryNav", () => {
  it("shows the two places as separate links, never concatenated", () => {
    render(<PrimaryNav current="/" />);

    expect(screen.getByRole("link", { name: "Ride" })).toHaveAttribute("href", "/");
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("href", "/explore");
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect(nav.querySelectorAll("a")).toHaveLength(2);
    expect(nav.textContent).toMatch(/Ride\s*·\s*Library/);
  });

  it("keeps the divider out of the accessible names", () => {
    render(<PrimaryNav current="/" />);

    expect(screen.getByText("·")).toHaveAttribute("aria-hidden", "true");
    for (const link of screen.getByRole("navigation", { name: "Primary" }).querySelectorAll("a")) {
      expect(link).not.toHaveAccessibleName(/·/);
    }
  });
});
