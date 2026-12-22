import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRideDocument } from "@/domain/ride/create";
import { buildCorridorPackManifest } from "@/domain/offline/capabilities";
import { RideActions } from "@/ui/planner/RideActions";
import { setActivityMode } from "@/ui/stores/activity-mode";
import { useOneTapSave } from "@/ui/planner/useOneTapSave";

afterEach(() => cleanup());

describe("route-free ride entry points", () => {
  it("offers Record a ride and Just ride together, with distinct typed actions", async () => {
    const recordRide = vi.fn(async () => ({ outcome: "ready" as const }));
    const freeRide = vi.fn(async () => ({
      outcome: "rejected" as const,
      sessionId: null,
      message: "A ride is already in progress.",
    }));
    render(
      <RideActions
        document={createRideDocument({ now: "2026-09-24T12:00:00.000Z" })}
        libraryService={undefined}
        shareService={undefined}
        route={null}
        rideActions={{
          start: vi.fn(async () => ({ outcome: "rejected" as const, sessionId: null, message: "not used" })),
          record: recordRide,
          freeRide,
        }}
        start={null}
      />,
    );

    expect(screen.getByRole("button", { name: "Record" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Free Ride" }));
    expect(freeRide).toHaveBeenCalledOnce();
    expect(await screen.findByRole("alert")).toHaveTextContent("A ride is already in progress.");
    expect(recordRide).not.toHaveBeenCalled();
  });
});

describe("a ride that was never ended", () => {
  it("offers to open it instead of a dead-end error", async () => {
    const freeRide = vi.fn(async () => ({
      outcome: "rejected" as const,
      sessionId: "session_old" as never,
      message: "A ride is already in progress. Resume it before starting another.",
    }));
    render(
      <RideActions
        document={createRideDocument({ now: "2026-09-24T12:00:00.000Z" })}
        libraryService={undefined}
        shareService={undefined}
        route={null}
        rideActions={{
          start: vi.fn(async () => ({ outcome: "rejected" as const, sessionId: null, message: "not used" })),
          record: vi.fn(async () => ({ outcome: "ready" as const })),
          freeRide,
        }}
        start={null}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Free Ride" }));
    expect(await screen.findByTestId("just-ride-unfinished")).toHaveTextContent("never ended");
    expect(screen.getByRole("link", { name: "Open that ride" })).toHaveAttribute("href", "/ride");
    expect(screen.queryByTestId("just-ride-error")).toBeNull();
  });
});

describe("exporting a planned hike from Ride actions", () => {
  // A ride exports from the Share sheet; only a hike (no ride summary) keeps its own export here.
  beforeEach(() => setActivityMode("hike"));
  afterEach(() => setActivityMode("ride"));

  const geometry = [
    { lon: -75, lat: 40 },
    { lon: -75.1, lat: 40.1 },
    { lon: -75.2, lat: 40.2 },
  ] as const;

  const route = {
    routeKey: "route_1",
    rideId: "ride_export",
    routeRevision: 0,
    geometry,
    summary: { distanceMeters: 12_000, durationSeconds: 1_800 },
    pack: buildCorridorPackManifest({
      rideId: "ride_export",
      routeRevision: 0,
      geometry,
      createdAt: "2026-10-07T12:00:00.000Z",
    }),
    instructionsAvailable: false,
  };

  function renderActions(document = createRideDocument({ now: "2026-10-07T12:00:00.000Z", title: "Sunday loop" })) {
    return render(
      <RideActions
        document={document}
        libraryService={undefined}
        shareService={undefined}
        route={route}
        start={null}
      />,
    );
  }

  it("offers one Download GPX and keeps the route file under Other formats", () => {
    renderActions();
    expect(screen.getByRole("button", { name: "Download GPX" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Other formats" }));
    expect(screen.getByRole("menuitem", { name: /gpx route/i })).toBeEnabled();
    expect(screen.queryByRole("menuitem", { name: /gpx track/i })).not.toBeInTheDocument();
  });

  it("downloads the full line as a track and the bounded line as a route", async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:export";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    renderActions();

    fireEvent.click(screen.getByRole("button", { name: "Download GPX" }));
    await waitFor(() => expect(blobs).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: "Other formats" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /gpx route/i }));
    await waitFor(() => expect(blobs).toHaveLength(2));

    const trackXml = await blobs[0]!.text();
    const routeXml = await blobs[1]!.text();
    expect(trackXml).toContain("<trk>");
    expect(trackXml).not.toContain("<rte>");
    expect(routeXml).toContain("<rte>");
    expect(routeXml).not.toContain("<trk>");
    expect(trackXml).toContain("<name>Sunday loop</name>");
    vi.restoreAllMocks();
  });

  it("names an untitled route by date instead of leaving it unnamed", async () => {
    const blobs: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((blob) => {
      blobs.push(blob as Blob);
      return "blob:export";
    });
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    renderActions(createRideDocument({ now: "2026-10-07T12:00:00.000Z" }));

    fireEvent.click(screen.getByRole("button", { name: "Download GPX" }));
    await waitFor(() => expect(blobs).toHaveLength(1));

    const xml = await blobs[0]!.text();
    expect(xml).toMatch(/<name>OpenGravel ride \d{4}-\d{2}-\d{2}<\/name>/);
    vi.restoreAllMocks();
  });
});

describe("saving a planned ride keeps its route line", () => {
  const geometry = [
    { lon: -75, lat: 40 },
    { lon: -75.1, lat: 40.1 },
  ] as const;
  const route = {
    routeKey: "route_1",
    rideId: "ride_save",
    routeRevision: 0,
    geometry,
    summary: { distanceMeters: 12_000, durationSeconds: 1_800 },
    pack: buildCorridorPackManifest({
      rideId: "ride_save",
      routeRevision: 0,
      geometry,
      createdAt: "2026-10-07T12:00:00.000Z",
    }),
    instructionsAvailable: false,
    evidence: {
      surfaceMix: { value: { pavedMeters: 8_000, gravelMeters: 4_000, dirtMeters: 0, unknownMeters: 0 }, status: "known", confidence: 1, provenance: [] },
    },
  } as const;

  it("hands the selected geometry to saveNamed under the automatic name", async () => {
    const saveNamed = vi.fn<(document: unknown, options: unknown) => Promise<{ document: ReturnType<typeof createRideDocument>; savedAt: string }>>();
    saveNamed.mockResolvedValue({
      document: createRideDocument({ now: "2026-10-07T12:00:00.000Z" }),
      savedAt: "2026-10-07T12:00:00.000Z",
    });
    const base = createRideDocument({ now: "2026-10-07T12:00:00.000Z", title: "Sunday loop" });
    const document = {
      ...base,
      intent: {
        ...base.intent,
        start: {
          id: "pt_start" as never,
          kind: "start" as const,
          coordinate: geometry[0],
          provenance: { type: "map" as const, selectedAt: "2026-10-07T12:00:00.000Z" },
        },
        finish: {
          id: "pt_finish" as never,
          kind: "finish" as const,
          coordinate: geometry[1],
          provenance: { type: "map" as const, selectedAt: "2026-10-07T12:00:00.000Z" },
        },
      },
    };
    // One tap (R3-4): the shared save hook writes the automatic name and the exact line.
    const { result } = renderHook(() => useOneTapSave({ document, libraryService: { saveNamed } as never, route, automaticName: "Sunday loop, 7 mi" }));
    await act(async () => { await result.current.save(); });

    await waitFor(() => expect(saveNamed).toHaveBeenCalledOnce());
    expect(result.current.state).toBe("saved");
    expect(result.current.savedTitle).toBe("Sunday loop, 7 mi");
    expect(saveNamed.mock.calls[0]?.[1]).toMatchObject({
      title: "Sunday loop, 7 mi",
      // The chosen card exactly (R3-1): line, numbers and measured surface.
      plannedRoute: {
        geometry,
        distanceMeters: 12_000,
        durationSeconds: 1_800,
        evidence: { surfaceMix: { status: "known" } },
      },
      bundleSummary: { distanceMeters: 12_000, durationSeconds: 1_800 },
    });
  });

  it("knows a ride opened from My rides is saved already, and never keeps a second copy", async () => {
    const saveNamed = vi.fn();
    const listRides = vi.fn(async () => [{ rideId: "ride_kept", title: "Rothrock loop" }]);
    const document = createRideDocument({ now: "2026-12-22T12:00:00.000Z" });
    const libraryService = { saveNamed, listRides } as never;
    const { result } = renderHook(() => useOneTapSave({ document, libraryService, route, automaticName: "Other", savedFrom: "ride_kept" as never }));
    await waitFor(() => expect(result.current.state).toBe("saved"));
    expect(result.current.savedTitle).toBe("Rothrock loop");
    await act(async () => { await result.current.save(); });
    expect(saveNamed).not.toHaveBeenCalled();
    // Deleted since: it can be saved again.
    const gone = renderHook(() => useOneTapSave({ document, libraryService, route, automaticName: "Other", savedFrom: "ride_gone" as never }));
    await act(async () => { await Promise.resolve(); });
    expect(gone.result.current.canSave).toBe(true);
  });

  it("offers \"Plan it again\" only while the answer is a saved line", () => {
    const onPlanAgain = vi.fn();
    const document = createRideDocument({ now: "2026-10-07T12:00:00.000Z" });
    const view = render(<RideActions document={document} libraryService={undefined} shareService={undefined} route={route} start={null} onPlanAgain={onPlanAgain} />);
    fireEvent.click(screen.getByTestId("plan-it-again"));
    expect(onPlanAgain).toHaveBeenCalledOnce();
    view.rerender(<RideActions document={document} libraryService={undefined} shareService={undefined} route={route} start={null} onPlanAgain={null} />);
    expect(screen.queryByTestId("plan-it-again")).toBeNull();
  });
});

describe("one Share entry point (R3-3 + R3-4)", () => {
  it("a ride has no Share, GPX or Send to phone buttons here; they live in the Share sheet", () => {
    const document = createRideDocument({ now: "2026-10-07T12:00:00.000Z" });
    render(<RideActions document={document} libraryService={undefined} shareService={undefined} route={null} start={null} />);
    expect(screen.queryByTestId("open-share")).toBeNull();
    expect(screen.queryByTestId("send-to-phone")).toBeNull();
    expect(screen.queryByRole("button", { name: "Download GPX" })).toBeNull();
  });
});

describe("the old two-step save is gone (R3-4)", () => {
  it("has no name box, no second Save and no draft sentence", () => {
    const document = createRideDocument({ now: "2026-10-07T12:00:00.000Z" });
    render(<RideActions document={document} libraryService={undefined} shareService={undefined} route={null} start={null} />);
    expect(screen.queryByTestId("named-ride-title")).toBeNull();
    expect(screen.queryByTestId("save-named-ride")).toBeNull();
    expect(screen.queryByText(/draft/i)).toBeNull();
  });
});
