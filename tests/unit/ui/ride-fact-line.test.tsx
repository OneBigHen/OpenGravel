import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RideFactLine } from "@/ui/ride/RideFactLine";

describe("shared ride facts", () => {
  it("ties the separator to the preceding fact and omits it from speech", () => {
    render(<RideFactLine className="facts" testId="facts" facts={[{ text: "48 mi" }, { text: "1 h 30 min" }]} />);
    const facts = screen.getByTestId("facts");
    expect([...facts.children].map((child) => child.textContent)).toEqual(["48 mi", "\u00a0· ", "1 h 30 min"]);
    expect(facts.children[1]).toHaveAttribute("aria-hidden", "true");
  });
});
