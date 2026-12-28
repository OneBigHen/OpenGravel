#!/usr/bin/env python3
"""US hospitals with an emergency room, for the emergency card.

  python3 -I infra/places/build-emergency-rooms.py [saved-overpass.json]

Writes src/application/safety/emergency-rooms.data.json from OpenStreetMap, where
people mark which hospitals have one. Our own place file can't be used: it calls
pain clinics and lab offices hospitals. Hospitals for one kind of patient
(children, women, veterans, hearts, planned surgery) are left out: a grown rider
with a broken leg needs the general one, and those stand in towns that have it.
"""
import json
import re
import sys
import urllib.parse
import urllib.request
from math import cos, hypot, radians
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "src/application/safety/emergency-rooms.data.json"
QUERY = '[out:json][timeout:170];area["ISO3166-1"="US"][admin_level=2]->.us;nwr["amenity"="hospital"](area.us);out tags center;'
NOT_FOR_RIDERS = re.compile(
    r"psychiat|behavio|rehabilitation|veterinar|animal|surgical|surgery|orthop|spine|cancer|metro pavia clinic"
    r"|\bchild(?:ren)?(?:['’]?s)?\b|\bwom[ae]n(?:['’]?s)?\b|(?<!sacred )\bheart (?:and vascular |& surgical )?(?:hospital|center)"
    r"|\bVA\b|veteran['’]?s['’]? (?:affairs|administration|health|hospital)", re.I)
# A general hospital with one of those words in its name.
GENERAL = re.compile(r"brigham and women|heart of ", re.I)
CLOSED = ("disused", "abandoned", "closed", "demolished", "was:")


def load():
    if len(sys.argv) > 1:
        return json.loads(Path(sys.argv[1]).read_text())
    request = urllib.request.Request(
        "https://overpass-api.de/api/interpreter",
        data=urllib.parse.urlencode({"data": QUERY}).encode(),
        headers={"User-Agent": "generic-map-client"},
    )
    with urllib.request.urlopen(request, timeout=180) as answer:
        return json.load(answer)


def phone_of(tags):
    said = re.split(r"[;,/]", tags.get("phone") or tags.get("contact:phone") or "")[0]
    digits = re.sub(r"\D", "", re.split(r"(?:ext|x)", said, flags=re.I)[0])
    digits = digits[1:] if len(digits) == 11 and digits[0] == "1" else digits
    return digits if len(digits) == 10 else ""


def main():
    answer = load()
    rooms = []
    for found in answer["elements"]:
        tags = found["tags"]
        name = " ".join(tags.get("name", "").split())
        special = tags.get("healthcare:speciality", "")
        if tags.get("emergency") != "yes" or name == "" or any(key.startswith(CLOSED) for key in tags):
            continue
        if special in ("psychiatry", "paediatrics", "ophthalmology", "physiatry", "orthopaedics", "cardiology"):
            continue
        if NOT_FOR_RIDERS.search(name) and not GENERAL.search(name):
            continue
        at = found.get("center", found)
        rooms.append([name, round(at["lat"], 4), round(at["lon"], 4), phone_of(tags)])
    # One campus drawn twice is one place to go; the one with a phone number stays.
    rooms.sort(key=lambda room: (room[3] == "", room[0]))
    kept, near = [], {}
    for room in rooms:
        cell = (round(room[1] * 50), round(room[2] * 50))
        beside = [other for dy in (-1, 0, 1) for dx in (-1, 0, 1) for other in near.get((cell[0] + dy, cell[1] + dx), [])]
        if any(hypot(room[1] - o[1], (room[2] - o[2]) * cos(radians(room[1]))) * 111_320 < 250 for o in beside):
            continue
        near.setdefault(cell, []).append(room)
        kept.append(room)
    if len(kept) < 4000:
        sys.exit(f"Only {len(kept)} found: not writing a list with holes in it.")
    kept.sort(key=lambda room: (room[1], room[2]))
    as_of = answer["osm3s"]["timestamp_osm_base"][:10]
    OUT.write_text(json.dumps({"asOf": as_of, "rooms": kept}, ensure_ascii=False, separators=(",", ":")).replace("],[", "],\n[") + "\n")
    print(f"{len(kept)} emergency rooms as of {as_of}, {sum(room[3] != '' for room in kept)} with a phone number, {OUT.stat().st_size // 1000} KB")


main()
