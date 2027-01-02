import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { addBike, createGarage } from "@/application/garage/garage-model";
import type { InstalledOfflineRegion, OfflineRegionOffer, OfflineRegionsPort } from "@/application/offline/offline-regions";
import { getActivityMode, setActivityMode } from "@/ui/stores/activity-mode";
import { getFrontDoorOption, setFrontDoorOption } from "@/ui/stores/front-door-options";
import { SettingsSurface } from "@/ui/settings/SettingsSurface";

afterEach(() => {
  cleanup();
  setFrontDoorOption("ask", false);
  setFrontDoorOption("cameras", false);
  setActivityMode("ride");
});

describe("settings surface", () => {
  it("links each settings shortcut to its own section", () => {
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} />);
    const shortcuts = within(screen.getByRole("navigation", { name: "Jump to settings" }));
    for (const label of ["Bikes", "Home", "Display", "Data", "More"]) {
      const link = shortcuts.getByRole("link", { name: label });
      expect(document.querySelector(link.getAttribute("href")!)?.tagName).toBe("H2");
    }
  });

  it("holds the side features the map's first screen no longer shows: hike switch, music, Ask and cameras", () => {
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} spotifySetup={<section aria-label="Music"><button type="button">Connect Spotify</button></section>} />);
    // The page leads with riding things; the side settings are behind More.
    expect(screen.getAllByRole("heading", { level: 2 })[0]).toHaveTextContent("Your bikes");
    fireEvent.click(screen.getByRole("button", { name: "Show more settings" }));
    // Ride is the default; Hike is one tap away.
    expect(getActivityMode()).toBe("ride");
    expect(screen.getByTestId("activity-ride")).toHaveAttribute("aria-checked", "true");
    // Same segmented style as Day / Night (green when selected), not a second look.
    const activity = screen.getByRole("radiogroup", { name: "Activity" });
    expect(activity).toHaveClass("og-settings__segmented");
    expect(within(activity).getAllByRole("radio")).toHaveLength(2);
    for (const radio of within(activity).getAllByRole("radio")) expect(radio).toHaveClass("og-settings__segment");
    expect(screen.getByRole("radiogroup", { name: "Day / Night" })).toHaveClass("og-settings__segmented");
    fireEvent.click(screen.getByTestId("activity-hike"));
    expect(getActivityMode()).toBe("hike");
    // Music is inside the same group, supplied by the host page.
    expect(screen.getByRole("button", { name: "Connect Spotify" })).toBeInTheDocument();
    // Ask and cameras are switches that start off and bring the feature back.
    const front = screen.getByTestId("settings-more");
    expect(front).toHaveTextContent("Planning activity");
    const ask = within(front).getByTestId("settings-ask-toggle");
    const cameras = within(front).getByTestId("settings-cameras-toggle");
    expect(ask).not.toBeChecked();
    expect(cameras).not.toBeChecked();
    // Track-and-knob switches, the same ones as Avoid highways / Avoid tolls, not square checkboxes.
    for (const control of [ask, cameras]) {
      expect(control).toHaveAttribute("role", "switch");
      expect(control.closest(".og-style__switch")).not.toBeNull();
    }
    fireEvent.click(ask);
    fireEvent.click(cameras);
    expect(getFrontDoorOption("ask")).toBe(true);
    expect(getFrontDoorOption("cameras")).toBe(true);
    expect(ask).toBeChecked();
    fireEvent.click(ask);
    expect(getFrontDoorOption("ask")).toBe(false);
  });
  it("leaves an obsolete telemetry acknowledgement unchecked", () => {
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} telemetryConsent={{ status: "acknowledged", policyVersion: 0, acknowledgedAt: "2026-10-01T00:00:00Z" }} />);
    fireEvent.click(screen.getByRole("button", { name: "Show more settings" }));
    expect(screen.getByLabelText("Share anonymous usage data")).not.toBeChecked();
  });
  it("keeps location-denial recovery beside the Home action", () => {
    render(<SettingsSurface
      garage={createGarage()}
      onGarageChange={vi.fn()}
      homeFeedback="Location access was denied. Allow it in your browser settings, then try again."
    />);
    const feedback = screen.getByTestId("settings-home-feedback");
    expect(feedback).toHaveTextContent("browser settings");
    expect(feedback.closest("section")).toHaveAttribute("aria-labelledby", "settings-home-title");
  });

  it("adds a bike with rider-facing gravel and fuel fields", () => {
    const onGarageChange = vi.fn();
    render(<SettingsSurface garage={createGarage()} onGarageChange={onGarageChange} />);
    fireEvent.click(screen.getByRole("button", { name: "Add bike" }));
    fireEvent.change(screen.getByLabelText("Bike name"), { target: { value: "Trail bike" } });
    fireEvent.change(screen.getByLabelText("Fuel range (miles)"), { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Save bike" }));
    expect(onGarageChange).toHaveBeenCalledWith(expect.objectContaining({
      bikes: expect.arrayContaining([expect.objectContaining({ name: "Trail bike", fuelRangeMiles: 60 })]),
    }));
  });

  it("exposes local data actions and says where they live", () => {
    const onExport = vi.fn();
    const onDelete = vi.fn();
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} onExport={onExport} onDeleteAll={onDelete} />);
    // Miles are the only unit, so there is no row that looks like a choice.
    expect(screen.queryByText("Distance")).not.toBeInTheDocument();
    expect(screen.getByText(/^Rides stay on this device\.$/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Export all data" }));
    expect(onExport).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Delete all data" }));
    expect(screen.getByLabelText("Type DELETE to confirm")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(onDelete).toHaveBeenCalledOnce();
  });

  it("lets the rider save current location as Home and clear it", () => {
    const onUseCurrentLocationAsHome = vi.fn();
    const onClearHome = vi.fn();
    render(
      <SettingsSurface
        garage={createGarage()}
        onGarageChange={vi.fn()}
        homeSaved
        onUseCurrentLocationAsHome={onUseCurrentLocationAsHome}
        onClearHome={onClearHome}
      />,
    );

    expect(screen.getByText("Saved on this device")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Use current location" }));
    fireEvent.click(screen.getByRole("button", { name: "Clear home" }));
    expect(onUseCurrentLocationAsHome).toHaveBeenCalledOnce();
    expect(onClearHome).toHaveBeenCalledOnce();
  });

  it("shows no bike picker or delete for a garage with one bike", () => {
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "Use for new rides" })).not.toBeInTheDocument();
    expect(screen.queryByText("New rides use this bike")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Delete" })).not.toBeInTheDocument();
    expect(screen.queryByText(/only bike/i)).not.toBeInTheDocument();
  });

  it("names the bike new rides use once there is a choice", () => {
    const onGarageChange = vi.fn();
    const garage = addBike(createGarage(), {
      ...createGarage().bikes[0]!,
      id: "bike_trail",
      name: "Trail bike",
      unknownSurface: "avoid-when-possible",
    });
    render(<SettingsSurface garage={garage} onGarageChange={onGarageChange} />);
    expect(screen.getByText("New rides use this bike")).toBeInTheDocument();
    // The row states the bike at a glance; its routing rules are the editor's
    // fields, so the stored preference is still checked on the page.
    const trailRow = screen.getByRole("button", { name: /Trail bike/ });
    expect(trailRow).toHaveTextContent("Touring · 150 mi range");
    fireEvent.click(trailRow);
    expect(screen.getByLabelText("Unknown surface")).toHaveValue("avoid-when-possible");
    fireEvent.click(screen.getByRole("button", { name: "Use for new rides" }));
    expect(onGarageChange).toHaveBeenCalledWith({ ...garage, activeBikeId: "bike_trail" });
  });

  it("re-arms the danger zone instead of leaving Confirm armed after a wipe", () => {
    const onDeleteAll = vi.fn();
    const base = { garage: createGarage(), onGarageChange: vi.fn(), onDeleteAll };
    const { rerender } = render(<SettingsSurface {...base} />);
    fireEvent.click(screen.getByRole("button", { name: "Delete all data" }));
    fireEvent.change(screen.getByLabelText("Type DELETE to confirm"), { target: { value: "DELETE" } });
    fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));
    expect(onDeleteAll).toHaveBeenCalledOnce();

    rerender(<SettingsSurface
      {...base}
      localDataEpoch={1}
      deleteResult={{ ok: true, message: "Deleted this device's OpenGravel data: saved places too." }}
    />);

    expect(screen.queryByLabelText("Type DELETE to confirm")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Confirm delete" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete all data" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Deleted this device's OpenGravel data");
  });

  it("is a list of labelled groups, one row container each", () => {
    render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} onExport={vi.fn()} onDeleteAll={vi.fn()} />);
    const labels = screen.getAllByRole("heading", { level: 2 }).map((heading) => heading.textContent);
    expect(labels[0]).toBe("Your bikes");
    expect(labels).toEqual(expect.arrayContaining(["Your bikes", "Home", "Display", "Your data", "More"]));
    for (const heading of screen.getAllByRole("heading", { level: 2 })) {
      expect(heading).toHaveClass("og-settings__group-label");
      expect(heading.closest("section")?.querySelectorAll(".og-settings__rows")).toHaveLength(1);
    }
    // Day / Night is three choices inside its own row.
    const dayNight = screen.getByRole("radiogroup", { name: "Day / Night" });
    expect(within(dayNight).getAllByRole("radio")).toHaveLength(3);
    expect(dayNight.closest(".og-settings__row")).not.toBeNull();
    expect(within(screen.getByRole("radiogroup", { name: "Map style" })).getByRole("radio", { name: "Map" })).toBeChecked();
    // "Add bike" closes the bike group's rows.
    const bikes = screen.getByRole("heading", { name: "Your bikes" }).closest("section");
    const rows = [...(bikes?.querySelectorAll(".og-settings__rows > *") ?? [])];
    expect(rows.at(-1)).toHaveTextContent("Add bike");
  });

  it("re-reads offline device storage after a wipe", async () => {
    const offer: OfflineRegionOffer = {
      regionId: "test-region", regionName: "Test area", version: "1",
      bounds: { minLon: -76, minLat: 40, maxLon: -75, maxLat: 41 },
      tileCount: 1, tileByteTotal: 2_000_000, sourceDataDate: "2026-09-01",
    };
    const installed: InstalledOfflineRegion = { ...offer, byteSize: 2_000_000, downloadedAt: "2026-10-01" };
    let onDevice: InstalledOfflineRegion[] = [installed];
    let bytes = 2_000_000;
    const regions: OfflineRegionsPort = {
      offers: vi.fn(async () => [offer]),
      installed: vi.fn(async () => onDevice),
      storedBytes: vi.fn(async () => bytes),
      download: vi.fn(async () => installed),
      remove: vi.fn(async () => undefined),
    };
    const base = { garage: createGarage(), onGarageChange: vi.fn(), offlineRegions: regions };
    const { rerender } = render(<SettingsSurface {...base} />);
    expect(await screen.findByText("2 MB used")).toBeInTheDocument();
    expect(await screen.findByTestId("offline-region-test-region")).toBeInTheDocument();

    // The wipe deleted the offline databases on the device.
    onDevice = [];
    bytes = 0;
    rerender(<SettingsSurface
      {...base}
      localDataEpoch={1}
      deleteResult={{ ok: true, message: "Deleted this device's OpenGravel data." }}
    />);

    expect(await screen.findByText("None yet")).toBeInTheDocument();
    expect(screen.queryByText("2 MB used")).not.toBeInTheDocument();
    expect(screen.queryByTestId("offline-region-test-region")).not.toBeInTheDocument();
    expect(regions.installed).toHaveBeenCalledTimes(2);
    expect(regions.storedBytes).toHaveBeenCalledTimes(2);
  });
});

it("leaves out an Offline areas section that has nothing to offer", () => {
  render(<SettingsSurface garage={createGarage()} onGarageChange={vi.fn()} />);
  expect(screen.queryByText("Offline downloads are unavailable on this device.")).not.toBeInTheDocument();
  expect(screen.queryByRole("heading", { name: "Offline areas" })).not.toBeInTheDocument();
});
