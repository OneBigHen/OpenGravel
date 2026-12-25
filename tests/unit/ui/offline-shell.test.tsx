import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { OFFLINE_COPY_AFTER_MS, OfflineShell } from "@/app/OfflineShell";

beforeEach(() => { vi.useFakeTimers(); });

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function browser() {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("NEXT_PUBLIC_OGV_SHELL_BUILD_ID", "build-123");
  const register = vi.fn().mockResolvedValue({});
  vi.stubGlobal("navigator", { serviceWorker: { register } });
  return register;
}

it("registers a versioned worker in production and tolerates an unavailable install", async () => {
  const register = browser().mockRejectedValue(new Error("Storage unavailable"));
  render(<OfflineShell />);
  await vi.advanceTimersByTimeAsync(OFFLINE_COPY_AFTER_MS);
  expect(register).toHaveBeenCalledWith("/sw.js?build=build-123", { scope: "/", updateViaCache: "none" });
});

it("registers within the runtime deployment prefix passed by the server", () => {
  const register = browser();
  render(<OfflineShell assetBasePath="/ogv" />);
  vi.advanceTimersByTime(OFFLINE_COPY_AFTER_MS);
  expect(register).toHaveBeenCalledWith("/ogv/sw.js?build=build-123", { scope: "/ogv/", updateViaCache: "none" });
});

it("does not register in development", () => {
  const register = browser();
  vi.stubEnv("NODE_ENV", "development");
  render(<OfflineShell />);
  vi.advanceTimersByTime(OFFLINE_COPY_AFTER_MS);
  expect(register).not.toHaveBeenCalled();
});

it("registers the same worker in a Capacitor web view that supports it", () => {
  const register = browser();
  vi.stubGlobal("Capacitor", { isNativePlatform: () => true });
  render(<OfflineShell />);
  vi.advanceTimersByTime(OFFLINE_COPY_AFTER_MS);
  expect(register).toHaveBeenCalledWith("/sw.js?build=build-123", { scope: "/", updateViaCache: "none" });
});

it("does nothing when the browser does not support service workers", () => {
  browser();
  vi.stubGlobal("navigator", {});
  expect(() => render(<OfflineShell />)).not.toThrow();
});

it("waits for the first map paint on a slow connection", async () => {
  const register = browser();
  const view = render(<><div className="og-map" /><OfflineShell /></>);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(register).not.toHaveBeenCalled();
  view.container.querySelector(".og-map")!.setAttribute("data-map-painted", "true");
  await vi.advanceTimersByTimeAsync(1);
  expect(register).toHaveBeenCalledTimes(1);
});

it("leaves the connection to the map and the first rides", () => {
  const register = browser();
  const view = render(<OfflineShell />);
  vi.advanceTimersByTime(OFFLINE_COPY_AFTER_MS - 1);
  expect(register).not.toHaveBeenCalled();
  view.unmount();
  vi.advanceTimersByTime(10);
  expect(register).not.toHaveBeenCalled();
});
