#!/usr/bin/env python3
"""Opening hours for gas, food and shops, from OpenStreetMap by way of Overpass.

    fetch-hours.py WORK_DIR OUT.tsv       # about 3 minutes, no packages needed

Then copy OUT.tsv to /var/lib/opengravel/place-hours-v1.tsv on the server
(OGV_PLACE_HOURS_PATH) and restart it. One line a place: name, "gas" or "other",
latitude, longitude, and the weekly hours as minute spans counted from Monday
00:00 ("540-1260,1980-2700"). Hours this can't read in full are left out: no
hours is better than wrong ones. Read by src/server/geocoding/place-hours.ts.
"""
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

# The box of fetch-overture.py: all of it keeps Eastern time.
SOUTH, WEST, NORTH, EAST = 38.0, -81.3, 43.1, -73.0
SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]
WANTED = [
    ("amenity", "fuel|restaurant|fast_food|cafe|bar|pub|ice_cream|biergarten"),
    ("shop", "convenience|bakery|motorcycle|motorcycle_repair|coffee|deli|gas"),
    ("tourism", "museum|attraction"),
]
DAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"]
DAY = 24 * 60
WEEK = 7 * DAY
RULE = re.compile(r"^(?P<days>(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)(?:\s*[-,]\s*(?:Mo|Tu|We|Th|Fr|Sa|Su|PH))*)?\s*:?\s*(?P<times>.*)$")
TIME = re.compile(r"^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$")


def days_of(text):
    """The weekdays named, 0 for Monday. A public holiday is no weekday."""
    if text is None:
        return list(range(7))
    out = []
    for part in re.split(r"\s*,\s*", text):
        ends = re.split(r"\s*-\s*", part)
        if "PH" in ends:
            if len(ends) > 1:
                return None
            continue
        first, last = DAYS.index(ends[0]), DAYS.index(ends[-1])
        out += [(first + step) % 7 for step in range((last - first) % 7 + 1)]
    return out


def week_of(text):
    """Merged (start, end) minutes from Monday 00:00, or None when any of it is not understood."""
    text = text.strip()
    if text == "24/7":
        return [(0, WEEK)]
    # "Mo 9:00-17:00, Tu 9:00-12:00" is two rules; "11:00-14:00, 17:00-21:00" is one.
    text = re.sub(r",\s*(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b[^;]*?\d)(?<=\d,)", ";", text)
    text = re.sub(r"(?<=\d),\s+(?=(?:Mo|Tu|We|Th|Fr|Sa|Su|PH)\b)", ";", text)
    text = re.sub(r"(?<=off),\s*|(?<=closed),\s*", ";", text)
    week = [[] for _ in range(7)]
    for rule in filter(None, (part.strip() for part in text.split(";"))):
        found = RULE.match(rule)
        days = days_of(found["days"])
        times = found["times"].strip()
        if days is None or times == "":
            return None
        spans = []
        if times not in ("off", "closed"):
            for part in re.split(r"\s*,\s*", times):
                clock = TIME.match(part)
                if clock is None:
                    return None
                start = int(clock[1]) * 60 + int(clock[2])
                end = int(clock[3]) * 60 + int(clock[4])
                if start >= DAY or end > 30 * 60 or int(clock[2]) > 59 or int(clock[4]) > 59:
                    return None
                spans.append((start, end if end > start else end + DAY))
        for day in days:
            week[day] = spans
    flat = sorted((day * DAY + start, day * DAY + end) for day, spans in enumerate(week) for start, end in spans)
    merged = []
    for start, end in flat:
        if merged and start <= merged[-1][1]:
            merged[-1] = (merged[-1][0], max(end, merged[-1][1]))
        else:
            merged.append((start, end))
    if len(merged) == 1 and merged[0][1] - merged[0][0] >= WEEK:
        return [(0, WEEK)]
    return merged or None


def fetch(work):
    os.makedirs(work, exist_ok=True)
    lons = [WEST + (EAST - WEST) * i / 3 for i in range(4)]
    lats = [SOUTH + (NORTH - SOUTH) * i / 2 for i in range(3)]
    for a in range(2):
        for o in range(3):
            path = os.path.join(work, f"t{a}{o}.json")
            if os.path.exists(path):
                continue
            box = f"{lats[a]:.3f},{lons[o]:.3f},{lats[a + 1]:.3f},{lons[o + 1]:.3f}"
            asks = "".join(f'nwr["opening_hours"]["{key}"~"^({kinds})$"]({box});' for key, kinds in WANTED)
            query = f"[out:json][timeout:170];({asks});out center tags qt;"
            for attempt in range(6):
                try:
                    ask = urllib.request.Request(SERVERS[attempt % 2], data=urllib.parse.urlencode({"data": query}).encode(),
                                                 headers={"User-Agent": "place-hours-builder/1.0"})
                    answer = json.load(urllib.request.urlopen(ask, timeout=200))
                    if answer.get("remark"):
                        raise RuntimeError(answer["remark"])
                    with open(path + ".part", "w") as out:
                        json.dump(answer["elements"], out)
                    os.rename(path + ".part", path)
                    break
                except Exception as problem:  # a busy public server: wait, then ask the other one
                    print(path, "again:", str(problem)[:120])
                    time.sleep(8 * (attempt + 1))
            else:
                sys.exit(f"{path}: no answer")


def main(work, out_path):
    fetch(work)
    lines, unread, seen = [], 0, set()
    for name in sorted(os.listdir(work)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(work, name)) as source:
            elements = json.load(source)
        for item in elements:
            if (item["type"], item["id"]) in seen:
                continue
            seen.add((item["type"], item["id"]))
            tags, at = item["tags"], item.get("center", item)
            title = tags.get("name") or tags.get("brand") or ""
            fuel = tags.get("amenity") == "fuel"
            week = week_of(tags["opening_hours"])
            if week is None or "lat" not in at or (title == "" and not fuel):
                unread += week is None
                continue
            lines.append("\t".join([re.sub(r"\s+", " ", title), "gas" if fuel else "other", f"{at['lat']:.5f}", f"{at['lon']:.5f}",
                                    ",".join(f"{start}-{end}" for start, end in week)]))
    with open(out_path, "w") as out:
        out.write("\n".join(sorted(lines)) + "\n")
    print(f"{len(lines)} places with hours, {unread} not understood")


def check():
    nine_to_five = [(day * DAY + 540, day * DAY + 1020) for day in range(5)]
    assert week_of("Mo-Fr 09:00-17:00; PH off") == nine_to_five
    assert week_of("24/7") == week_of("Mo-Su 00:00-24:00") == [(0, WEEK)]
    assert week_of("Fr-Sa 12:00-02:00") == [(4 * DAY + 720, 5 * DAY + 120), (5 * DAY + 720, 6 * DAY + 120)]
    assert week_of("Mo 11:30-14:00,16:00-22:00") == week_of("Mo 11:30-14:00, 16:00-22:00") == [(690, 840), (960, 1320)]
    assert week_of("Mo 15:00-23:00, We-Th,Su 12:00-24:00")[1:] == [(2 * DAY + 720, 3 * DAY), (3 * DAY + 720, 4 * DAY), (6 * DAY + 720, 7 * DAY)]
    assert week_of("Mo-Su 08:00-20:00; Tu off") == [(d * DAY + 480, d * DAY + 1200) for d in (0, 2, 3, 4, 5, 6)]
    assert week_of("We-Mo 11:00-16:00") == [(d * DAY + 660, d * DAY + 960) for d in (0, 2, 3, 4, 5, 6)]
    for unclear in ("Apr-Oct 09:00-17:00", "sunrise-sunset", "17:00+", "by appointment", "Mo[1] 09:00-12:00", "Mo-Fr", "09:00-17:00 \"call\""):
        assert week_of(unclear) is None, unclear


if __name__ == "__main__":
    check()
    main(sys.argv[1], sys.argv[2])
