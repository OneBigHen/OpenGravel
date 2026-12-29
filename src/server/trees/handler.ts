import { TREE_MARGIN, findTrees, packTrees } from "./find-trees";
import { TILE_DOTS, TREE_TILE_ZOOM, readHeights } from "./height-map";

const EARTH_METRES = 40_075_016.686;
/** A square takes about a second to read; riders of the same road share it. */
const KEPT = 600;
const TIMEOUT_MS = 12_000;
/** Trees grow slowly: the phone may keep a square for a month. */
const FRESH = "public, max-age=2592000, stale-while-revalidate=2592000";

const kept = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();

async function treesOf(x: number, y: number, reach: typeof fetch): Promise<Uint8Array<ArrayBuffer>> {
  const heights = await readHeights(x, y, TREE_MARGIN, AbortSignal.timeout(TIMEOUT_MS), reach);
  if (heights === null) return new Uint8Array(0);
  const lat = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / 2 ** TREE_TILE_ZOOM)));
  return packTrees(findTrees(heights, (EARTH_METRES * Math.cos(lat)) / 2 ** TREE_TILE_ZOOM / TILE_DOTS));
}

/** `GET /api/ride-trees?x=&y=`: the trees of one zoom 16 map square, six bytes each (`packTrees`); empty where none were measured. */
export async function handleRideTrees(request: Request, reach: typeof fetch = fetch): Promise<Response> {
  const asked = new URL(request.url).searchParams;
  const [x, y] = ["x", "y"].map((name) => (/^\d{1,5}$/.test(asked.get(name) ?? "") ? Number(asked.get(name)) : -1)) as [number, number];
  if (x < 0 || y < 0 || x >= 2 ** TREE_TILE_ZOOM || y >= 2 ** TREE_TILE_ZOOM) return Response.json({ error: { message: "x and y must be a zoom 16 map square." } }, { status: 400 });
  const key = `${x}/${y}`;
  let trees = kept.get(key);
  if (trees === undefined) {
    trees = treesOf(x, y, reach);
    kept.set(key, trees);
    trees.catch(() => kept.delete(key));
    if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
  }
  try {
    return new Response(await trees, { headers: { "content-type": "application/octet-stream", "cache-control": FRESH } });
  } catch {
    return Response.json({ error: { message: "The tree heights could not be read just now." } }, { status: 503, headers: { "cache-control": "no-store" } });
  }
}
