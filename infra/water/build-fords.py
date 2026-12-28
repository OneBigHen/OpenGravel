#!/usr/bin/env python3
"""Every water crossing mapped on a US road a vehicle uses, for `/api/water-crossings`.

  python3 -I infra/water/build-fords.py [saved-overpass.json]

Writes src/server/water/fords.data.json from OpenStreetMap (ODbL): places as
pairs of 32-bit whole numbers (latitude, longitude, in 1/100,000 degrees),
little-endian, base64; and which way each one's road runs there, in steps of 2
degrees from north (0 to 89), a byte each. Without that, the ditch at the foot
of every farm lane is a crossing on the highway it meets. Hiking paths, stepping
stones, driveways and private lanes are not a rider's crossings.
"""
import array
import base64
import json
import sys
import urllib.parse
import urllib.request
from math import atan2, cos, degrees, hypot, radians
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "src/server/water/fords.data.json"
ROADS = '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|road)$"]["service"!~"^(driveway|parking_aisle|drive-through)$"]["access"!~"^(private|no)$"]'
QUERY = (
    '[out:json][timeout:300][maxsize:1500000000];area["ISO3166-1"="US"][admin_level=2]->.us;'
    f'node["ford"]["ford"!="no"](area.us)->.n;way(bn.n){ROADS}->.w;node.n(w.w);out;.w out geom;'
    f'way["ford"]["ford"!="no"]{ROADS}(area.us);out tags geom;'
)
WET = {"yes", "intermittent", "seasonal", "stream", "ford", "tidal", "wet_crossing"}
# Longer than this, the whole road was tagged and not the crossing on it.
LONGEST_METERS = 300
# The road's direction is read over this much of it, each way.
REACH_METERS = 15


def load():
    if len(sys.argv) > 1:
        return json.loads(Path(sys.argv[1]).read_text())
    request = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": QUERY}).encode(),
        headers={"User-Agent": "generic-map-client"},
    )
    with urllib.request.urlopen(request, timeout=400) as answer:
        return json.load(answer)


def flat_meters(a, b):
    return (b["lon"] - a["lon"]) * cos(radians(a["lat"])) * 111_320, (b["lat"] - a["lat"]) * 111_320


def point_at(line, wanted):
    """The point this many meters along the road, or its end."""
    for a, b in zip(line, line[1:]):
        step = hypot(*flat_meters(a, b))
        if step > 0 and wanted <= step:
            share = max(0, wanted / step)
            return {"lat": a["lat"] + (b["lat"] - a["lat"]) * share, "lon": a["lon"] + (b["lon"] - a["lon"]) * share}
        wanted -= step
    return line[-1]


def crossing(line, along):
    """Where it is and which way the road runs there."""
    at = point_at(line, along)
    east, north = flat_meters(point_at(line, along - REACH_METERS), point_at(line, along + REACH_METERS))
    if east == north == 0:
        return None
    return round(at["lat"] * 1e5), round(at["lon"] * 1e5), int(degrees(atan2(east, north)) % 180 // 2) % 90


def lengths(line):
    along = [0.0]
    for a, b in zip(line, line[1:]):
        along.append(along[-1] + hypot(*flat_meters(a, b)))
    return along


def main():
    answer = load()
    wet = {found["id"] for found in answer["elements"] if found["type"] == "node" and found["tags"].get("ford") in WET}
    places = set()
    for road in answer["elements"]:
        if road["type"] != "way":
            continue
        line = road["geometry"]
        along = lengths(line)
        # Both a road with a crossing on it and a crossing drawn as a piece of road.
        for node, meters in zip(road.get("nodes", []), along):
            if node in wet:
                places.add(crossing(line, meters))
        if road["tags"].get("ford") in WET and along[-1] <= LONGEST_METERS:
            places.add(crossing(line, along[-1] / 2))
    places.discard(None)
    if len(places) < 40_000:
        sys.exit(f"Only {len(places)} found: not writing a list with holes in it.")
    ordered = sorted(places)
    flat = array.array("i", [value for lat, lon, _ in ordered for value in (lat, lon)])
    if sys.byteorder == "big":
        flat.byteswap()
    as_of = answer["osm3s"]["timestamp_osm_base"][:10]
    text = {"asOf": as_of, "places": base64.b64encode(flat.tobytes()).decode(), "runs": base64.b64encode(bytes(run for _, _, run in ordered)).decode()}
    OUT.write_text(json.dumps(text) + "\n")
    print(f"{len(places)} crossings as of {as_of}, {OUT.stat().st_size // 1000} KB")


main()
