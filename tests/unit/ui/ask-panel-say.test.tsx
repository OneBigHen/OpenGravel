import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { AskPanel, type RideAsk } from "@/ui/next/AskPanel";

vi.mock("next/link", () => ({ default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a> }));

afterEach(() => cleanup());

const ASK: RideAsk = { minutes: 120, taste: "mixed", leaveAt: null, homeBy: null };

describe("the ride question, said in a sentence (#534)", () => {
  it("sets the choices from what was said and tells back what it understood", () => {
    const onAsk = vi.fn();
    render(<AskPanel ask={ASK} sunsetFor={() => null} onAsk={onAsk} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
    const field = screen.getByRole("textbox", { name: "Say or type the ride" });
    fireEvent.change(field, { target: { value: "three hours of twisty roads" } });
    fireEvent.submit(field.closest("form")!);
    expect(screen.getByTestId("next-ask-heard")).toHaveTextContent("Got it: 3 h and twisty pavement.");
    expect(screen.getByRole("radio", { name: "3 h" })).toBeChecked();
    expect(screen.getByRole("radio", { name: /Twisty pavement/ })).toBeChecked();
    fireEvent.click(screen.getByTestId("next-ask-go"));
    expect(onAsk).toHaveBeenCalledWith({ minutes: 180, taste: "curvy", leaveAt: null, homeBy: null });
  });

  it("leaves the choices alone when it catches nothing", () => {
    render(<AskPanel ask={ASK} sunsetFor={() => null} onAsk={() => undefined} onDraw={() => undefined} onFreeRide={undefined} onClose={() => undefined} />);
    const field = screen.getByRole("textbox", { name: "Say or type the ride" });
    fireEvent.change(field, { target: { value: "something nice" } });
    fireEvent.blur(field);
    expect(screen.getByTestId("next-ask-heard")).toHaveTextContent("I didn't catch a time or a kind of road.");
    expect(screen.getByRole("radio", { name: "2 h" })).toBeChecked();
  });
});
