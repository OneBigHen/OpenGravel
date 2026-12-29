#!/usr/bin/env python3
"""The arrows painted on the lanes before a junction, for the ride's turn card.

  python3 -I infra/roads/build-turn-lanes.py FOLDER

FOLDER keeps one OpenStreetMap (ODbL) answer per state, `PA.json`; a state that is
missing is asked for first, one at a time. Writes src/server/water/lanes.data.json:
`places` holds the end of each marked stretch, where its traffic leaves it, as pairs of
little-endian int32 (latitude and longitude times 100,000), `runs` one byte each, the way that traffic
drives in steps of 2 degrees from north, `kinds` a little-endian uint16 each, its row
in `patterns`. A pattern is the lanes from left to right, `left|through|through;right`.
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

OUT = Path(__file__).resolve().parents[2] / "src/server/water/lanes.data.json"
STATES = "PA NJ MD DE DC NY VA WV".split()
ROADS = '["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link)$"]["access"!~"^(private|no)$"]'
QUERY = (
    '[out:json][timeout:240][maxsize:1000000000];area["ISO3166-2"="US-%s"]->.a;'
    f'(way["turn:lanes"]{ROADS}(area.a);way["turn:lanes:forward"]{ROADS}(area.a);way["turn:lanes:backward"]{ROADS}(area.a););out tags geom;'
)
KNOWN = {"left", "slight_left", "sharp_left", "through", "right", "slight_right", "sharp_right", "reverse", "merge_to_left", "merge_to_right", "none"}
# The way traffic drives is read over this much of the road before its end.
REACH_METERS = 25
MOST_LANES = 8


def answer_for(folder, state):
    saved = folder / f"{state}.json"
    for wait in (15, 60, 180, 1):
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
            print(state, problem, flush=True)
        time.sleep(wait)
    sys.exit(f"No whole answer for {state}: not writing a list with holes in it.")


def pattern(text):
    """The lanes as this file writes them, or None where the tag says nothing a rider can use."""
    lanes = []
    for lane in text.split("|"):
        ways = sorted({way.strip() or "none" for way in lane.split(";")})
        if not set(ways) <= KNOWN:
            return None
        ways = [way for way in ways if way != "none"]
        lanes.append(";".join(ways))
    # One lane, or arrows on none of them, helps nobody choose.
    return "|".join(lanes) if 2 <= len(lanes) <= MOST_LANES and any(lanes) else None


def heading(line):
    """Degrees from north, 0 to 360, in which traffic comes to the end of the line."""
    end, gone, at = line[-1], 0.0, len(line) - 1
    while at > 0 and gone < REACH_METERS:
        a, b = line[at - 1], line[at]
        gone += hypot((b["lon"] - a["lon"]) * cos(radians(a["lat"])) * 111_320, (b["lat"] - a["lat"]) * 111_320)
        at -= 1
    east, north = (end["lon"] - line[at]["lon"]) * cos(radians(end["lat"])), end["lat"] - line[at]["lat"]
    return None if east == north == 0 else degrees(atan2(east, north)) % 360


def approaches(answer):
    for way in answer["elements"]:
        if way["type"] != "way" or len(way.get("geometry") or []) < 2:
            continue
        tags, line = way["tags"], way["geometry"]
        oneway = tags.get("oneway", "yes" if tags["highway"] == "motorway" or tags.get("junction") == "roundabout" else "no")
        told = []
        if oneway in ("yes", "1", "true"):
            told.append((tags.get("turn:lanes") or tags.get("turn:lanes:forward"), line))
        elif oneway == "-1":
            told.append((tags.get("turn:lanes") or tags.get("turn:lanes:backward"), line[::-1]))
        else:
            # `turn:lanes` alone on a two-way road does not say whose lanes they are.
            told += [(tags.get("turn:lanes:forward"), line), (tags.get("turn:lanes:backward"), line[::-1])]
        for text, ridden in told:
            lanes = pattern(text) if text else None
            way_on = heading(ridden) if lanes else None
            if way_on is not None:
                yield round(ridden[-1]["lat"] * 1e5), round(ridden[-1]["lon"] * 1e5), int(way_on // 2) % 180, lanes


def written(kind, values):
    flat = array.array(kind, values)
    if sys.byteorder == "big":
        flat.byteswap()
    return base64.b64encode(flat.tobytes()).decode()


def main():
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    found, as_of = set(), []
    for state in STATES:
        answer = answer_for(folder, state)
        before = len(found)
        found.update(approaches(answer))
        as_of.append(answer["osm3s"]["timestamp_osm_base"][:10])
        print(state, len(answer["elements"]), "roads,", len(found) - before, "approaches", flush=True)
    if len(found) < 10_000:
        sys.exit(f"Only {len(found)} approaches: not writing a list with holes in it.")
    ordered = sorted(found)
    patterns = sorted({lanes for *_, lanes in ordered})
    row = {lanes: at for at, lanes in enumerate(patterns)}
    OUT.write_text(json.dumps({
        "asOf": min(as_of), "patterns": patterns,
        "places": written("i", [value for lat, lon, *_ in ordered for value in (lat, lon)]),
        "runs": base64.b64encode(bytes(run for _, _, run, _ in ordered)).decode(),
        "kinds": written("H", [row[lanes] for *_, lanes in ordered]),
    }) + "\n")
    print(f"{len(ordered)} approaches, {len(patterns)} patterns as of {min(as_of)}, {OUT.stat().st_size // 1000} KB")


main()
