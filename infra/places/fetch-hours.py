#!/usr/bin/env python3
"""Opening hours for gas, food and shops: OpenStreetMap by way of Overpass, and
what the chains post themselves, collected by All The Places (alltheplaces.xyz, CC0).

    fetch-hours.py WORK_DIR OUT.tsv       # about 6 minutes, no packages needed

Then copy OUT.tsv to /var/lib/opengravel/place-hours-v1.tsv on the server
(OGV_PLACE_HOURS_PATH) and restart it. One line a place: name, "gas" or "other",
latitude, longitude, and the weekly hours as minute spans counted from Monday
00:00 ("540-1260,1980-2700"). Hours this can't read in full are left out: no
hours is better than wrong ones. Read by src/server/geocoding/place-hours.ts.
"""
import io
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import zipfile
from collections import defaultdict

# The box of fetch-overture.py: all of it keeps Eastern time.
SOUTH, WEST, NORTH, EAST = 38.0, -81.3, 43.1, -73.0
SERVERS = ["https://overpass-api.de/api/interpreter", "https://overpass.private.coffee/api/interpreter"]
WANTED = [
    ("amenity", "fuel|restaurant|fast_food|cafe|bar|pub|ice_cream|biergarten"),
    ("shop", "convenience|bakery|motorcycle|motorcycle_repair|coffee|deli|gas"),
    ("tourism", "museum|attraction"),
]
RUNS = "https://data.alltheplaces.xyz/runs/latest.json"
ASK_AS = {"User-Agent": "place-hours-builder/1.0"}
# Left out on purpose, checked 2026-12-27: Shell, Valero and Kwik Fill call every last pump 24 hours; Sunoco lists open pumps as
# shut all week; Royal Farms writes 24 hours as midnight to noon; Mirabito posts its offices; Costco, BJ's and Giant Eagle post the
# store or the pharmacy, not the pump. Burger King, Starbucks, Taco Bell, Wendy's and Sonic are asked, and dropped while they post a holiday week.
CHAINS = """alltown_us arbys_us bob_evans_us bp burger_king carvel_us chick_fil_a circle_k dennys_us dominos_pizza_us exxon_mobil
    five_guys_us friendlys_us harley_davidson ihop kfc_us krispy_kreme_us loves_us lukoil panera_bread_us perkins_us pilot_flying_j
    pizza_hut_us popeyes primanti_bros_us quickchek_us seven_eleven_ca_us sheetz sonic_drivein_us speedway_us starbucks_us
    stewarts_shops_us taco_bell_us waffle_house_us wawa wendys""".split()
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


def holiday_week(weeks):
    """Whether a chain posted one odd week for all of them: many shops with a Tuesday, Wednesday or Thursday unlike the day before and the day after."""
    def hours(week, day):
        return [(start - day * DAY, end - day * DAY) for start, end in week if day * DAY <= start < (day + 1) * DAY]
    timed = [week for week in weeks if week != [(0, WEEK)]]
    return len(timed) >= 20 and any(
        sum(hours(week, day) not in (hours(week, day - 1), hours(week, day + 1)) for week in timed) > len(timed) * 0.25 for day in (1, 2, 3))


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


class Remote(io.RawIOBase):
    """A big file on a web server, read a piece at a time: the zip is 3.6 GB and this wants 25 MB of it."""

    def __init__(self, url):
        self.url, self.at = url, 0
        with urllib.request.urlopen(urllib.request.Request(url, method="HEAD", headers=ASK_AS), timeout=60) as answer:
            self.size = int(answer.headers["Content-Length"])

    def seekable(self):
        return True

    def readable(self):
        return True

    def tell(self):
        return self.at

    def seek(self, offset, whence=0):
        self.at = offset + (0, self.at, self.size)[whence]
        return self.at

    def readinto(self, buffer):
        if self.at >= self.size:
            return 0
        last = min(self.size, self.at + len(buffer)) - 1
        ask = urllib.request.Request(self.url, headers={**ASK_AS, "Range": f"bytes={self.at}-{last}"})
        with urllib.request.urlopen(ask, timeout=60) as answer:
            data = answer.read()
        buffer[: len(data)] = data
        self.at += len(data)
        return len(data)


def fetch_chains(work):
    """Each chain's own list, cut to the box."""
    missing = [chain for chain in CHAINS if not os.path.exists(os.path.join(work, f"chain-{chain}.json"))]
    if not missing:
        return
    with urllib.request.urlopen(urllib.request.Request(RUNS, headers=ASK_AS), timeout=60) as answer:
        run = json.load(answer)
    archive = zipfile.ZipFile(io.BufferedReader(Remote(run["output_url"]), 1 << 20))
    names = set(archive.namelist())
    for chain in missing:
        inside = f"output/{chain}.geojson"
        if inside not in names or archive.getinfo(inside).file_size == 0:
            print(f"{chain}: not in this run")
            continue
        kept = []
        for feature in json.loads(archive.read(inside))["features"]:
            tags, spot = feature["properties"], (feature.get("geometry") or {}).get("coordinates")
            if not spot or not tags.get("opening_hours") or not isinstance(spot[0], (int, float)):
                continue
            if WEST <= spot[0] <= EAST and SOUTH <= spot[1] <= NORTH:
                kept.append({"type": "chain", "id": f"{chain}/{len(kept)}", "lat": spot[1], "lon": spot[0],
                             "tags": {key: tags[key] for key in ("name", "brand", "amenity", "opening_hours") if tags.get(key)}})
        with open(os.path.join(work, f"chain-{chain}.json"), "w") as out:
            json.dump(kept, out)


def main(work, out_path):
    fetch(work)
    fetch_chains(work)
    lines, unread, seen = [], 0, set()
    posted = defaultdict(list)
    for name in sorted(os.listdir(work)):
        if not name.endswith(".json"):
            continue
        with open(os.path.join(work, name)) as source:
            elements = json.load(source)
        if name.startswith("chain-"):
            if name[6:-5] not in CHAINS:
                continue
            if holiday_week([week for week in (week_of(item["tags"]["opening_hours"]) for item in elements) if week]):
                print(f"{name[6:-5]}: posts a holiday week, left out")
                continue
        for item in elements:
            if (item["type"], item["id"]) in seen:
                continue
            seen.add((item["type"], item["id"]))
            tags, at = item["tags"], item.get("center", item)
            title = tags.get("name") or tags.get("brand") or ""
            if item["type"] == "chain":
                # "Sunoco #0363" or "Speedway 6712": the sign out front has no number.
                title = tags.get("brand") or title
            fuel = tags.get("amenity") == "fuel"
            week = week_of(tags["opening_hours"])
            if week is None or "lat" not in at or (title == "" and not fuel):
                unread += week is None
                continue
            # What the chain posts comes first (the files are read in that order); the map's own hours for the same door are older.
            word = re.split(r"[^a-z0-9]+", title.lower() + " ")[0]
            row, column = int(at["lat"] * 500), int(at["lon"] * 500)
            if item["type"] == "chain":
                posted[row, column].append((word, at["lat"], at["lon"]))
            elif any(word == other and abs(lat - at["lat"]) < 0.0011 and abs(lon - at["lon"]) < 0.0014
                     for y in (-1, 0, 1) for x in (-1, 0, 1) for other, lat, lon in posted.get((row + y, column + x), ())):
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
    usual = week_of("Mo-Su 06:00-22:00")
    assert not holiday_week([usual] * 40) and holiday_week([usual] * 20 + [week_of("Mo-Su 06:00-22:00; Th 06:00-18:00")] * 20)
    for unclear in ("Apr-Oct 09:00-17:00", "sunrise-sunset", "17:00+", "by appointment", "Mo[1] 09:00-12:00", "Mo-Fr", "09:00-17:00 \"call\""):
        assert week_of(unclear) is None, unclear


if __name__ == "__main__":
    check()
    main(sys.argv[1], sys.argv[2])
