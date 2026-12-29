import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { releaseTilePhotos } from "@/infrastructure/map/maplibre/tile-photo-release";

class Picture { close = vi.fn(); }

const mapWith = () => {
  const copy = vi.fn();
  return { copy, map: { painter: { getTileTexture: vi.fn<(size: number) => unknown>(() => "kept texture"), context: { gl: { texSubImage2D: copy as (...values: unknown[]) => void } } } } };
};

describe("releaseTilePhotos", () => {
  beforeEach(() => { vi.stubGlobal("ImageBitmap", Picture); });
  afterEach(() => { vi.unstubAllGlobals(); });

  it("hands a tile's picture back once it is copied", () => {
    const { map, copy } = mapWith();
    releaseTilePhotos(map);
    const picture = new Picture();
    copy.mockImplementation(() => { expect(picture.close).not.toHaveBeenCalled(); });
    expect(map.painter.getTileTexture(512)).toBe("kept texture");
    map.painter.context.gl.texSubImage2D(1, 0, picture);
    expect(copy).toHaveBeenCalledWith(1, 0, picture);
    expect(picture.close).toHaveBeenCalledTimes(1);
  });

  it("leaves a picture laid on the map alone: it is used again", async () => {
    const { map } = mapWith();
    releaseTilePhotos(map);
    const [first, later] = [new Picture(), new Picture()];
    map.painter.context.gl.texSubImage2D(1, 0, first);
    map.painter.getTileTexture(512);
    await Promise.resolve();
    map.painter.context.gl.texSubImage2D(1, 0, later);
    expect(first.close).not.toHaveBeenCalled();
    expect(later.close).not.toHaveBeenCalled();
  });

  it("does nothing on a map it does not know", () => {
    expect(() => releaseTilePhotos({})).not.toThrow();
  });
});
