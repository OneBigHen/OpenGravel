#!/usr/bin/env python3
"""Fetch the Overture tables the place search index is built from.

    python3 -m venv v && v/bin/pip install duckdb
    v/bin/python fetch-overture.py WORK_DIR

Businesses, roads and the outdoors come from a box around the riding area;
towns come from the whole country. The release is pinned: read Overture's
schema notes before moving it.
"""
import os
import sys
import time

import duckdb

RELEASE = "s3://overturemaps-us-west-2/release/2026-12-16.0"
# Everywhere the router has roads, and a few miles more: a stop just past the edge is still a stop.
WEST, SOUTH, EAST, NORTH = -81.3, 38.0, -73.0, 43.1
BOX = f"bbox.xmin between {WEST} and {EAST} and bbox.ymin between {SOUTH} and {NORTH}"
POINT = "(bbox.xmin+bbox.xmax)/2 lon,(bbox.ymin+bbox.ymax)/2 lat"

work = sys.argv[1]
os.makedirs(work, exist_ok=True)
db = duckdb.connect()
db.execute("install httpfs; load httpfs; install spatial; load spatial; set s3_region='us-west-2'; set preserve_insertion_order=false; set memory_limit='6GB'")


SIZE = "(bbox.xmax-bbox.xmin)*(bbox.ymax-bbox.ymin) area,"


def table(theme, kind):
    return f"read_parquet('{RELEASE}/theme={theme}/type={kind}/*',hive_partitioning=0)"


def named(kind, extra=""):
    return f"select names.primary name,subtype,class,wikidata,{extra}{POINT} from {table('base', kind)} where {BOX} and names.primary is not null"


JOBS = {
    "division": f"select names.primary name,subtype,region,population,cartography.prominence prominence,list_transform(hierarchies[1],lambda h: h.name) hier,{POINT} from {table('divisions', 'division')} where country='US' and subtype in ('locality','localadmin','county','neighborhood','macrohood','borough','microhood')",
    "place": f"select names.primary name,brand.names.primary brand,basic_category cat,taxonomy.primary tax,taxonomy.hierarchy hier,confidence,operating_status status,addresses[1].freeform street,addresses[1].locality town,addresses[1].region region,len(websites) sites,len(phones) phones,len(socials) socials,{POINT} from {table('places', 'place')} where {BOX}",
    "land": named("land"),
    "infrastructure": named("infrastructure"),
    "land_use": named("land_use", SIZE),
    "water": named("water", SIZE),
    "road": f"select names.primary name,class,{POINT} from {table('transportation', 'segment')} where {BOX} and subtype='road' and names.primary is not null and class in ('motorway','trunk','primary','secondary','tertiary','unclassified','residential','living_street','track','unknown')",
    # The numbers on the signs: "PA 32" is River Road here and Main Street in New Hope.
    "numbered": f"select name,class,lon,lat,r.network network,r.ref ref from (select names.primary name,class,{POINT},unnest(routes) r from {table('transportation', 'segment')} where {BOX} and subtype='road' and routes is not null) where r.ref is not null",
}
# The index says which ground it covers, so the server never calls the rest empty. Files fetched
# for another box would make that a lie, so a folder only ever holds one.
AREA = f"{WEST},{SOUTH},{EAST},{NORTH}"
area_file = os.path.join(work, "area.txt")
fetched = [name for name in JOBS if name != "division" and os.path.exists(os.path.join(work, name + ".parquet"))]
if fetched and (not os.path.exists(area_file) or open(area_file).read().strip() != AREA):
    sys.exit(f"{work} holds {', '.join(fetched)} for another area. Use a new folder.")
with open(area_file, "w") as area:
    area.write(AREA)
for name, query in JOBS.items():
    path = os.path.join(work, name + ".parquet")
    if os.path.exists(path):
        continue
    started = time.time()
    db.execute(f"copy ({query}) to '{path}.tmp' (format parquet)")
    os.rename(path + ".tmp", path)
    print(name, db.execute(f"select count(*) from '{path}'").fetchone()[0], f"{time.time() - started:.0f}s", flush=True)
