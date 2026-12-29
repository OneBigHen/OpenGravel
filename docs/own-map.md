# Our own map: the next big job

Milestone 10 of `docs/PLAN.md`. Owner, 2026-12-28: "can we build all our own vector tiles and do this all ourselves, to make it even better and less reliant on Mapbox".
The answer is yes. This page says what is already there, what is missing, and in what order to do it. Checked against the code and live services on 2026-12-28.

**Goal:** the default app makes zero Mapbox requests, looks at least as good as today, and knows more about gravel than any bought map.
**Not the goal:** a new map engine, router or app. MapLibre, GraphHopper and the ride scenery stay.

## What is there today

| Part | Now | Ours already? |
|---|---|---|
| Drawing | MapLibre 6.10, `src/infrastructure/map/maplibre/host.ts` | yes |
| Roads, names, land (online) | Mapbox Outdoors v12 when there is a token, repainted by `day-terrain-style.ts`, `night-contrast-style.ts`, `ride-scenery.ts` | no |
| Same, without Mapbox | OpenFreeMap Liberty / Dark (free, no key, built weekly). Also the native ride screen: `ride-style.ts` | hosted by others |
| Offline tiles | Protomaps archives for PA and NJ (569 + 346 MB, from September) in `OGV_BASEMAP_ROOT`, read tile by tile by `src/server/offline/basemap-tiles.ts` | yes, PA and NJ only |
| Tile builder | `infra/maps/`: Planetiler 0.10.2, OpenMapTiles schema, PA and NJ, zoom 15 | yes, not in use |
| Food, gas, sights | our own place index, `/api/places/names/{z}/{x}/{y}` | yes, riding area |
| Hills | Mapterhorn (open) | hosted by others |
| Tree positions and heights | Meta / WRI canopy model, read cold from the public store and kept in memory (`src/server/trees/`) | half |
| Tree and roof colours | USGS aerial photo, already in use (`TREE_PHOTO_TILES`) | open data |
| Photo ground under the ride, satellite view | **Mapbox satellite** | no |
| Season satellite | Sentinel-2 through Planetary Computer | open data |
| Route pictures on cards and shares | **Mapbox Static Images**, `src/application/map/static-map.ts`, and the look previews in `MapLayersPanel.tsx` | no |
| Hiking screens | **Mapbox styles**, `HikeExplore.tsx`, `HikeResultsMap.tsx` | no |

## Two faults to fix first

1. **One switch turns off too much.** `mapboxToken` in `host.ts` decides the road map, the satellite view (`addSatellite`) and the photo ground of the 3D ride (`applyRideScenery`) together. Without Mapbox the ride loses its photo even though that has nothing to do with the road map. Each part must have its own provider and fail alone.
2. **The spending guard acts too late.** We leave Mapbox when it refuses us. Mapbox does not refuse past the free allowance, it bills. Only "no request by default" is a guard.

## Order of work

Each step is its own pull request and leaves the app working.

1. **Split the providers.** Road map, aerial photo, hills, scenery and route pictures each get their own setting. No change on screen. *Check:* with the Mapbox token removed the 3D ride still has its photo ground, trees and buildings.
2. **Photo ground from USGS.** `USGSImageryOnly` answers 200 in about 0.3 s without a key at zoom 16. Look at the sharpness from zoom 16 up, and at the capture dates, beside Mapbox at the fixed spots. If it is softer, take NAIP (0.6 m, public domain) for the riding area. Mapbox stays only as an option.
3. **Our own road tiles for the riding area.** Extend `infra/maps` from PA and NJ to the router's box (`-80.73,38.20` to `-70.55,42.94`). Keep the OpenMapTiles schema so OpenFreeMap can stand in for any tile we lack: same names, same style. Serve single tiles from our own address with long cache times and a version in the path, as OpenFreeMap does. The tile reader for offline maps already does byte ranges; Martin is worth it only if that is too slow.
4. **An OpenGravel road layer.** A second, small tile set with what general maps drop: exact `surface`, `smoothness`, `tracktype`, motorcycle access, seasonal gates, bridges and fords, our bend and gravel scores, and the official closures. The map and the router must read the same facts. **Unknown stays unknown:** a road without a surface is drawn as unknown, never as paved or open.
5. **One style for everything.** Our own day and night style on that schema, used online, offline and in the native ride screen (they are three different maps today). Own fonts and icons. The present repaint rules are the brief: `rideLandPaint`, `day-terrain-style.ts`, `DESIGN.md`.
6. **Offline from the same tiles.** Replace the September PA/NJ archives, so a kept ride looks the same without signal and works in every state we route in.
7. **Route pictures, hiking screens, look previews.** Draw route pictures ourselves (one server render, cached by route), then drop the last Mapbox address. *Check:* a browser test counts Mapbox requests over home, plan, ride, explore, share and hike: zero.
8. **Trees ahead of time.** Make the tree tiles for the riding area once and serve them from disk instead of reading the public store when a rider arrives.
9. **Quality by itself.** Three levels of scenery that the app picks and changes when frames or memory get bad: full, lighter trees and shadows, flat. Never touches turns, line, names or hazards. *Check:* on the phone, a long ride stays under 1.45 GB and over 30 frames a second.

Take 1, 2 and 3 first: they remove most of the Mapbox use.

## Where it can live

- **Not on the live server as it is:** it had 2.2 GB of disk left on 2026-12-28. Tiles need their own disk. This is the owner's call.
- **Building** belongs on the Windows PC (64 GB). Never on the live server or docker-dev.
- **Public tiles** go behind Cloudflare as single tiles. Its free cache does not hold files over 512 MB, so one big archive address will not be cached.
- Always keep a fallback: ours, then OpenFreeMap, then the phone's own kept tiles.
- Size of the riding-area build: not measured yet. PA and NJ came to 0.9 GB in September. The whole world is about 120 GB (Protomaps) to 170 GB (OpenFreeMap) by their own pages.

## The bar

Judge it side by side with today's map, same camera, day and night, planning and riding: a Philadelphia suburb, Philadelphia, Jim Thorpe, Rothrock, Wharton, Skyline Drive.

- First usable map under 2 s (1.3 to 1.5 s today on an iPhone 16 Pro Max).
- Drag and pinch at 55 to 60 frames a second (58 to 60 today); riding in 3D over 30 (48 to 59 today over 90 seconds; a long ride with everything on is **not** measured).
- A kept ride finishes in airplane mode.
- Zero Mapbox requests and no metered bill by default.
- Data credits on the map: OpenStreetMap (ODbL), USGS/USDA, Mapterhorn, Meta/WRI, Overture where used.

## What is left of the ride-screen round

Astra scored the old screen 5.7 out of 10 and gave ten changes. Done: camera (1), one light (3), seasons (4), only the current stretch prominent (5). Open:

- **One instrument look (2):** a bend gets a curve picture instead of a second turn arrow; the "then" line says how far; smaller blue arrow; darker red when speeding.
- **Names (6):** no cut-off or folded street names, no shops beside a turn that is seconds away, none under the round buttons.
- **Ragged edge of the line on steep ground (7).** Better since the camera change, not gone.
- **Ride menu (8):** two columns of big slate buttons instead of beige rows.
- **Planner first impression (9)** and **start, turn and arrival motion (10)**.
- "Ride that stretch again": the best bends of a finished ride replayed on the map.
- **Voice:** "Go straight onto US 211" is still said when the rider is already on it.
