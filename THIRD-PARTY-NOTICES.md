# Third-party notices

## Route library and photos

`data/catalog/routes.json.gz` and `public/catalog-media/pa-adventure-bike-rides/` contain 112 motorcycle routes, trail notes, comments and photos shared by riders:

- **95 routes** from members of the [PA Adventure Bike Rides](https://www.facebook.com/groups/214850105910753/) community. Each route links to its original post.
- **17 routes** from the [Roost](https://roostlocker.com/) GPX locker.

Each route is credited to the member who posted it ("Route by <name> · PA Adventure Bike Rides"); Roost does not name authors, so those routes say so. The full list is in [docs/ride-credits.md](docs/ride-credits.md). Commenter names and people tagged in posts are removed. Close-up photos of people and screenshots showing member names are left out. Surface and curvature figures are OpenGravel estimates, not the authors' claims.

This content is **not** licensed under the project's AGPL. It remains the work of the riders who shared it, and the sources did not state a license. It is included so the app works out of the box with real rides; do not redistribute it separately. If you shared one of these routes or photos and want it credited differently or removed, open an issue or contact the maintainer through [SECURITY.md](SECURITY.md), and it will be taken out.

Ride at your own judgement. Some roads close seasonally, and gates, closures and conditions change.

## OpenStreetMap data in test fixtures

`tests/fixtures/offline-regions/lehigh-fixture/` and `tests/fixtures/basemap/lehigh-fixture.pmtiles` contain a small clipped Pennsylvania road and basemap fixture derived from OpenStreetMap data supplied by [Geofabrik](https://download.geofabrik.de/north-america/us/pennsylvania.html). The source snapshot date and coverage are recorded in the region manifest.

Attribution: **© OpenStreetMap contributors**. The fixture data is available under the [Open Database License 1.0 (ODbL)](https://opendatacommons.org/licenses/odbl/1-0/). It is included for automated tests; it is not a ride catalog or navigation recommendation. This data has its own license and is not relicensed under the project's AGPL.

## StormScope camera registry

When `STORMSCOPE_CAMERAS_ENABLED=1`, OpenGravel can read the geographically
sharded camera index published by [StormScope](https://github.com/SysAdminDoc/StormScope)
as a nationwide fallback when a dedicated state adapter is unavailable. OpenGravel
filters that corpus to DOT traffic-camera records in the current map view and
does not vendor the full dataset into this repository.

StormScope is Copyright © 2026 SysAdminDoc and is available under the
[MIT License](https://github.com/SysAdminDoc/StormScope/blob/master/LICENSE).
The camera feeds themselves remain subject to their originating providers'
terms and attribution; StormScope's normalized metadata does not relicense
upstream camera imagery or video.

## Pennsylvania crash reports

`src/server/water/bend-crashes.data.json` is made from the public crash files of the
[Pennsylvania Department of Transportation](https://crashinfo.penndot.pa.gov/) (reportable crashes, 2018 to 2025).
It holds places and whether a crash was serious, nothing about the people in it. PennDOT does not endorse OpenGravel.
