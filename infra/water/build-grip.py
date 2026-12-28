#!/usr/bin/env python3
"""Rails that cross a US road at a sharp angle, and bridges with a bare steel deck, for `/api/water-crossings`.

  python3 -I infra/water/build-grip.py FOLDER

FOLDER keeps one OpenStreetMap (ODbL) answer per state, `PA.json`; a state that
is missing is asked for first, one at a time. Writes
src/server/water/grip.data.json: `rails` and `decks`, each with places and runs
laid out as in build-fords.py. A tire is caught by rails met at less than 45
degrees; tracks met squarely are left out. The federal inventory calls many of
these "60-90": aerial photos of three of them (PA, 2026-12-28) showed the map right.
"""
import array
import base64
import json
import sys
import time
import urllib.parse
import urllib.request
from math import atan2, cos, degrees, hypot, radians
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "src/server/water/grip.data.json"
STATES = (
    "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY"
).split()
ROADS = '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|track|road|trunk_link|primary_link|secondary_link)$"]["service"!~"^(driveway|parking_aisle|drive-through)$"]["access"!~"^(private|no)$"]'
QUERY = (
    '[out:json][timeout:240][maxsize:1000000000];area["ISO3166-2"="US-%s"]->.a;'
    'node["railway"~"^(level_crossing|tram_level_crossing)$"](area.a)->.n;'
    f"way(bn.n){ROADS}->.w;"
    'way(bn.n)["railway"~"^(rail|light_rail|tram|disused|preserved|narrow_gauge)$"]->.r;'
    ".n out;.w out geom;.r out geom;"
    f'way["surface"~"^(metal|metal_grid)$"]{ROADS}(area.a);out tags geom;'
)
SHARP_DEGREES = 45
# Less than this and the rails run down the street, not across it.
ALONG_DEGREES = 8
# The direction of a road or a rail is read over this much of it, each way.
REACH_METERS = 12
# A long deck is marked this often, so its near end is told whichever way it is ridden.
DECK_EVERY_METERS = 50
DRIVEN = {"motorway", "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "living_street", "service", "track", "road", "trunk_link", "primary_link", "secondary_link"}
OFF_LIMITS = {"private", "no"}


def answer_for(folder, state):
    saved = folder / f"{state}.json"
    for wait in (15, 60, 180):
        if saved.exists():
            try:
                answer = json.loads(saved.read_text())
                # Overpass answers 200 with a remark when it ran out of time.
                if answer["elements"] and "remark" not in answer:
                    return answer
            except ValueError:
                pass
        request = urllib.request.Request(
            "https://overpass-api.de/api/interpreter",
            data=urllib.parse.urlencode({"data": QUERY % state}).encode(),
            headers={"User-Agent": "generic-map-client"},
        )
        try:
            with urllib.request.urlopen(request, timeout=300) as told:
                saved.write_bytes(told.read())
        except OSError as problem:
            print(state, problem)
        time.sleep(wait)
    sys.exit(f"No whole answer for {state}: not writing a list with holes in it.")


def flat_meters(a, b):
    return (b["lon"] - a["lon"]) * cos(radians(a["lat"])) * 111_320, (b["lat"] - a["lat"]) * 111_320


def direction(line, at):
    """Degrees from north, 0 to 180, around this point of the line; None for one with no length."""

    def reach(step):
        here, gone = at, 0.0
        while 0 <= here + step < len(line) and gone < REACH_METERS:
            gone += hypot(*flat_meters(line[here], line[here + step]))
            here += step
        return line[here]

    east, north = flat_meters(reach(-1), reach(1))
    return None if east == north == 0 else degrees(atan2(east, north)) % 180


def place(point, way):
    return round(point["lat"] * 1e5), round(point["lon"] * 1e5), int(way // 2) % 90


def sharp_rails(answer):
    """Road and rail share the crossing's node."""
    nodes = {found["id"] for found in answer["elements"] if found["type"] == "node"}
    roads, rails = {}, {}
    for way in answer["elements"]:
        if way["type"] != "way" or "nodes" not in way:
            continue
        side = roads if "highway" in way["tags"] else rails
        for at, node in enumerate(way["nodes"]):
            if node in nodes:
                side.setdefault(node, []).append((way["geometry"][at], direction(way["geometry"], at)))
    for node, ridden in roads.items():
        for point, road in ridden:
            for _, rail in rails.get(node, []):
                if road is None or rail is None:
                    continue
                turned = abs(road - rail)
                if ALONG_DEGREES <= min(turned, 180 - turned) < SHARP_DEGREES:
                    yield place(point, road)


def steel_decks(answer):
    for way in answer["elements"]:
        tags = way.get("tags", {})
        if way["type"] != "way" or tags.get("highway") not in DRIVEN or tags.get("access") in OFF_LIMITS or tags.get("surface") not in ("metal", "metal_grid"):
            continue
        # Plates on a road are not a deck.
        if tags.get("bridge", "no") == "no" and tags["surface"] != "metal_grid":
            continue
        line = way["geometry"]
        for a, b in zip(line, line[1:]):
            east, north = flat_meters(a, b)
            if east == north == 0:
                continue
            steps = max(1, int(hypot(east, north) // DECK_EVERY_METERS))
            for step in range(steps + 1):
                share = step / steps
                yield place({"lat": a["lat"] + (b["lat"] - a["lat"]) * share, "lon": a["lon"] + (b["lon"] - a["lon"]) * share}, degrees(atan2(east, north)) % 180)


def packed(places):
    ordered = sorted(places)
    flat = array.array("i", [value for lat, lon, _ in ordered for value in (lat, lon)])
    if sys.byteorder == "big":
        flat.byteswap()
    return {"places": base64.b64encode(flat.tobytes()).decode(), "runs": base64.b64encode(bytes(run for _, _, run in ordered)).decode()}


def main():
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    rails, decks, as_of = set(), set(), []
    for state in STATES:
        answer = answer_for(folder, state)
        rails.update(sharp_rails(answer))
        decks.update(steel_decks(answer))
        as_of.append(answer["osm3s"]["timestamp_osm_base"][:10])
    if len(rails) < 10_000 or len(decks) < 1_000:
        sys.exit(f"Only {len(rails)} rails and {len(decks)} deck points: not writing a list with holes in it.")
    OUT.write_text(json.dumps({"asOf": min(as_of), "rails": packed(rails), "decks": packed(decks)}) + "\n")
    print(f"{len(rails)} sharp crossings, {len(decks)} deck points as of {min(as_of)}, {OUT.stat().st_size // 1000} KB")


main()
