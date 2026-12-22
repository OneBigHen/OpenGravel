import { fireEvent, render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RideOfferCard } from "@/ui/ride/RideOfferCard";

afterEach(cleanup);

describe("ride offer swipe", () => {
  it.each([120, -120])("does not choose an offer when a %s px drag is cancelled", (dx) => {
    const onTake = vi.fn();
    const onSkip = vi.fn();
    render(<RideOfferCard summary={{ title: "Curvy loop", kicker: "From here", minutes: 45, distanceMeters: 30000, chips: [], spoken: "Curvy loop" }}
      shownAt={new Date().toISOString()} lifetimeMs={30000} onTake={onTake} onSkip={onSkip} />);
    const card = screen.getByTestId("ride-offer");
    card.setPointerCapture = vi.fn();
    // jsdom has no PointerEvent constructor; supply the pointer fields explicitly.
    const send = (type: string, x: number) => {
      const event = new Event(type, { bubbles: true });
      Object.assign(event, { pointerId: 1, clientX: x });
      fireEvent(card, event);
    };
    send("pointerdown", 200);
    send("pointermove", 200 + dx);
    send("pointercancel", 200 + dx);
    expect(onTake).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();
    expect(card.style.getPropertyValue("--og-offer-dx")).toBe("0px");
  });

  it("keeps the offer's real countdown when the card comes back from under the menu", () => {
    render(<RideOfferCard summary={{ title: "Curvy loop", kicker: "From here", minutes: 45, distanceMeters: 30000, chips: [], spoken: "" }}
      shownAt={new Date(Date.now() - 18_000).toISOString()} lifetimeMs={30000} onTake={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.getByLabelText(/1[12] seconds left/)).toBeInTheDocument();
    expect(parseInt(screen.getByTestId("ride-offer").style.getPropertyValue("--og-offer-delay"), 10)).toBeLessThanOrEqual(-18_000);
  });

  it("reads a long ride in hours, never '233 min'", () => {
    render(<RideOfferCard summary={{ title: "Fun Ride", kicker: "Shared route", minutes: 233, distanceMeters: 180_000, chips: [], spoken: "" }}
      shownAt={new Date().toISOString()} lifetimeMs={30000} onTake={vi.fn()} onSkip={vi.fn()} />);
    expect(screen.getByTestId("ride-offer-figures").textContent?.replace(/\s+/g, " ")).toMatch(/^3 h 53 min ?112 mi$/);
    expect(screen.getByTestId("ride-offer")).toHaveAccessibleName(/3 hours 53 minutes, 112 mi/);
  });
});
