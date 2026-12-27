import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AppMenu } from "@/ui/nav/AppMenu";
import { PrimaryNav } from "@/ui/nav/PrimaryNav";

afterEach(() => cleanup());

describe("the named menu (mobile UX handoff)", () => {
  it("opens Settings and the Day / Night switch, and closes on Escape", () => {
    render(<AppMenu />);
    const button = screen.getByRole("button", { name: "Menu" });
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("link", { name: "Settings" })).toHaveAttribute("href", "/settings");
    expect(screen.getByRole("radiogroup", { name: "Appearance" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "Night" }));
    expect(document.documentElement.dataset.theme).toBe("night");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("link", { name: "Settings" })).toBeNull();
    expect(button).toHaveFocus();
  });

  it("keeps the Ride / Hike switch out of the menu: it lives in Settings", () => {
    render(<AppMenu />);
    fireEvent.click(screen.getByRole("button", { name: "Menu" }));
    expect(screen.queryByRole("radiogroup", { name: "Activity" })).toBeNull();
    expect(screen.queryByTestId("activity-hike")).toBeNull();
  });

  it("leaves two places in the tab bar: Ride and Library, and My rides is part of the Library", () => {
    render(<PrimaryNav current="/rides" />);
    const nav = screen.getByRole("navigation", { name: "Primary" });
    expect([...nav.querySelectorAll("a")].map((link) => link.textContent)).toEqual(["Ride", "Library"]);
    expect(screen.getByRole("link", { name: "Library" })).toHaveAttribute("aria-current", "page");
  });
});
