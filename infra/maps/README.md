# Offline map builder

These scripts build a regional vector map archive from OpenStreetMap data. They are optional: the web app uses hosted OpenFreeMap tiles by default.

A region is a file in `regions/` with its bounds and input extracts: `riding-area` (everywhere the
router reaches) and `pa-nj` (the default). Build on the Windows PC (it needs Docker and about 32 GB of
free memory for the riding area), never on the live server:

```sh
bash infra/maps/scripts/fetch-osm.sh riding-area
bash infra/maps/scripts/build-vector.sh riding-area
python3 infra/maps/scripts/write-manifest.py riding-area
```

The riding area took 20 minutes and came to 1.3 GB (2026-12-29). To serve it, copy the archive to
`OGV_ROADS_ROOT/<build date>.pmtiles` (default `data/roads`) and set `NEXT_PUBLIC_OGV_ROAD_TILES` to
that date. Never replace a file under a name already served: phones keep those tiles for a year. The map
takes our tile where it lies wholly inside the region and OpenFreeMap's everywhere else, or when ours
cannot be read.

`OGV_ROADS_ROOT` may be the web address of the folder instead, so the file does not have to fit on the
server that runs the app: the archive is read by HTTP range, and OpenFreeMap answers if that address is
slow or down. Credit: © OpenMapTiles © OpenStreetMap contributors.

The downloaded source files and generated archives live under `infra/maps/data/` and are ignored by Git. Do not commit regional extracts or rider route files. Follow OpenStreetMap's attribution and ODbL requirements when redistributing derived data.
