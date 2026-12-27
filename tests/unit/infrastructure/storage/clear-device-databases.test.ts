import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const stores = vi.hoisted(() => ({
  main: vi.fn(async () => undefined),
  regions: vi.fn(async () => undefined),
  packs: vi.fn(async () => undefined),
}));

vi.mock("@/infrastructure/storage/db", () => ({ deleteVNextDatabase: stores.main }));
vi.mock("@/infrastructure/offline/region-download-store", () => ({ deleteOfflineRegionDatabase: stores.regions }));
vi.mock("@/infrastructure/offline/ride-pack-stores", () => ({ deleteRidePackDatabase: stores.packs }));

import { clearAllLocalData } from "@/infrastructure/storage/clear-all-local-data";

const nothing = { removeItem: () => undefined };

function mapFiles(getDirectory: () => Promise<unknown>): void {
  vi.stubGlobal("navigator", { storage: { getDirectory } });
}

const failure = (name: string) => Object.assign(new Error(name), { name });

describe("Delete all data, on the phone's own stores", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.unstubAllGlobals());

  it("works in private browsing, where map storage will not open", async () => {
    mapFiles(async () => { throw failure("UnknownError"); });
    await expect(clearAllLocalData(nothing)).resolves.toBeUndefined();
    expect(stores.packs).toHaveBeenCalledOnce();
  });

  it("is fine with no map ever downloaded", async () => {
    mapFiles(async () => ({ removeEntry: async () => { throw failure("NotFoundError"); } }));
    await expect(clearAllLocalData(nothing)).resolves.toBeUndefined();
  });

  it("says so when a map will not go, and still deletes the rest", async () => {
    mapFiles(async () => ({ removeEntry: async () => { throw failure("NoModificationAllowedError"); } }));
    await expect(clearAllLocalData(nothing)).rejects.toThrow("Could not clear all local data");
    expect(stores.packs).toHaveBeenCalledOnce();
  });

  it("still deletes the rest when the first store will not go", async () => {
    mapFiles(async () => ({ removeEntry: async () => undefined }));
    stores.main.mockRejectedValueOnce(failure("blocked"));
    await expect(clearAllLocalData(nothing)).rejects.toThrow();
    expect(stores.regions).toHaveBeenCalledOnce();
    expect(stores.packs).toHaveBeenCalledOnce();
  });
});
