import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { HERE_PARTS, type HereAnswer } from "@/application/whats-here/types";
import { WhatsHere } from "@/ui/whats-here/WhatsHere";

const source = { name: "A source", href: "https://example.org/" };
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function serve(answer: (part: string) => HereAnswer | null) {
  const fetcher = vi.fn(async (input: string) => {
    const part = new URL(input, "http://x").searchParams.get("part");
    const body = part === null ? { available: false, photos: [] } : answer(part);
    return body === null ? new Response("busy", { status: 429 }) : Response.json(body);
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

const open = (more: Partial<Parameters<typeof WhatsHere>[0]> = {}) => render(<WhatsHere at={{ lat: 41.7, lon: -77.45 }} name="Barbour Rock" names={undefined} onClose={() => undefined} {...more} />);

describe("What's here", () => {
  it("asks for every part and names where each answer came from", async () => {
    serve((part) => ({ status: "ok", known: true, headline: `About ${part}`, items: [{ name: `${part} thing`, note: "2 mi", href: "https://example.org/a" }], source }));
    open();
    for (const part of HERE_PARTS) expect(await screen.findByText(`About ${part}`)).toBeInTheDocument();
    expect(screen.getAllByRole("link", { name: "A source" })).toHaveLength(HERE_PARTS.length);
    expect(screen.getByText("Barbour Rock")).toBeInTheDocument();
  });

  it("keeps a source that is down to its own row, and tries it again", async () => {
    let down = true;
    serve((part) => (part === "water" && down ? null : { status: "ok", known: true, headline: `About ${part}`, source }));
    open();
    const water = within(screen.getByTestId("here-water"));
    expect(await water.findByText(/Couldn.t check just now/)).toBeInTheDocument();
    expect(await screen.findByText("About land")).toBeInTheDocument();
    down = false;
    fireEvent.click(water.getByRole("button", { name: "Try again" }));
    expect(await water.findByText("About water")).toBeInTheDocument();
  });

  it("rides there, or closes", async () => {
    serve(() => ({ status: "unavailable" }));
    const onRideHere = vi.fn(), onClose = vi.fn();
    open({ onRideHere, onClose });
    fireEvent.click(screen.getByRole("button", { name: "Ride here" }));
    fireEvent.keyDown(document, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onRideHere).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalled();
    await screen.findAllByText(/Couldn.t check/);
  });
});
