/**
 * MapLibre decodes every photo tile into a picture of its own (1 MB each), copies
 * it to the graphics card and leaves the picture for the browser to find. Safari
 * finds them late: a ride with photos and hills grew from 540 MB to 3 GB in
 * three minutes (2026-12-28), and iOS ends a page at 2 GB. This hands each one
 * back as soon as it is copied. The height tiles, read in the worker, are handed
 * back by `scripts/vendor-maplibre-worker.mjs`.
 */

interface TilePainter {
  getTileTexture(size: number): unknown;
  readonly context: { readonly gl: { texSubImage2D(...values: unknown[]): void } };
}

/**
 * A raster tile asks for a texture and copies its picture in the same breath, so
 * only the copy right after that question is a tile's. A picture laid on the map
 * by its corners is used again and is left alone.
 */
export function releaseTilePhotos(map: unknown): void {
  const painter = (map as { readonly painter?: Partial<TilePainter> }).painter;
  const gl = painter?.context?.gl;
  if (painter?.getTileTexture === undefined || gl?.texSubImage2D === undefined || typeof ImageBitmap === "undefined") return;
  const ask = painter.getTileTexture.bind(painter);
  const copy = gl.texSubImage2D.bind(gl);
  let tile = false;
  painter.getTileTexture = (size) => {
    tile = true;
    queueMicrotask(() => { tile = false; });
    return ask(size);
  };
  gl.texSubImage2D = (...values) => {
    copy(...values);
    const picture = values.at(-1);
    if (tile && picture instanceof ImageBitmap) picture.close();
    tile = false;
  };
}
