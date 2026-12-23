#!/usr/bin/env python3
"""Build the twisty-road catalogue (CURVATURE_DB_PATH) from OpenStreetMap extracts.

  build-twisty-roads.py OUT.sqlite STATE.osm.pbf [STATE.osm.pbf ...]

A twisty road here is one a rider would go out of their way for: a paved public
through road whose bends keep coming. The catalogue before this one rated any
curved line, so a map near Philadelphia lit up housing estates.

How a road is judged:
  1. Ways of one name (or number) are joined end to end into whole roads.
  2. The line is resampled every 25 m and the turn over 75 m gives a radius.
     A right angle at a junction is a corner, not a bend, and does not count.
  3. A long straight ends a stretch. Each stretch is cut to where its bends are.
  4. Side streets, driveways' lanes, signals and stop signs per km say whether
     it runs through a settlement; those stretches are dropped or marked down.
Ratings are ranks on the old scale: 600 worth showing, 900 twisty, 1200 very twisty.
"""
import json
import math
import sqlite3
import sys
from collections import defaultdict

import osmium

ROADS = {"primary", "secondary", "tertiary", "unclassified", "residential"}
STREETS = {"residential", "living_street", "service"}
UNPAVED = {"gravel", "fine_gravel", "compacted", "dirt", "ground", "unpaved", "earth", "grass", "sand", "mud", "pebblestone"}
CLOSED = {"no", "private", "forestry", "agricultural", "delivery", "customers", "permit"}
# A numbered or through road is kept up and flows; a residential lane rarely does.
CLASS_WORTH = {"primary": 1.0, "secondary": 1.15, "tertiary": 1.15, "unclassified": 1.0, "residential": 0.8}
STEP = 25.0
MIN_METERS = 1_900
STRAIGHT_METERS = 1_300


def usable(tags):
    if tags.get("highway") not in ROADS or tags.get("area") == "yes":
        return False
    if tags.get("surface") in UNPAVED or tags.get("tracktype") not in (None, "grade1"):
        return False
    gate = tags.get("motorcycle") or tags.get("motor_vehicle") or tags.get("vehicle") or tags.get("access")
    return gate not in CLOSED


def road_key(tags):
    name = (tags.get("name") or "").strip()
    ref = (tags.get("ref") or "").split(";")[0].strip()
    return name or ref


class Reader(osmium.SimpleHandler):
    def __init__(self):
        super().__init__()
        self.seen = set()
        self.ways = []
        self.side = defaultdict(int)
        self.uses = defaultdict(int)
        self.stops = set()

    def node(self, n):
        if n.tags.get("highway") in ("traffic_signals", "stop", "mini_roundabout", "crossing") or "traffic_calming" in n.tags:
            self.stops.add(n.id)

    def way(self, w):
        highway = w.tags.get("highway")
        if highway is None or w.id in self.seen:
            return
        self.seen.add(w.id)
        if highway in STREETS and w.tags.get("service") not in ("driveway", "parking_aisle"):
            ends = {w.nodes[0].ref, w.nodes[-1].ref}
            for ref in ends:
                self.side[ref] += 1
        if highway in ROADS or highway in STREETS or highway in ("trunk", "motorway"):
            for n in w.nodes:
                self.uses[n.ref] += 1
        if not usable(w.tags):
            return
        key = road_key(w.tags)
        if not key or w.tags.get("junction") in ("roundabout", "circular"):
            return
        try:
            points = [(n.ref, n.lon, n.lat) for n in w.nodes]
        except osmium.InvalidLocationError:
            return
        if len(points) >= 2:
            self.ways.append((key, highway, w.tags.get("ref") or "", points))


def meters(a, b):
    k = math.cos(math.radians((a[1] + b[1]) / 2)) * 111_320
    return math.hypot((b[0] - a[0]) * k, (b[1] - a[1]) * 110_540)


def join(ways):
    """Ways of one road, end to end; a fork ends the piece."""
    ends = defaultdict(list)
    for index, way in enumerate(ways):
        ends[way[3][0][0]].append(index)
        ends[way[3][-1][0]].append(index)
    used = set()

    def grow(points, classes, refs):
        while True:
            at = points[-1][0]
            options = [i for i in ends[at] if i not in used]
            if len(options) != 1 or len(ends[at]) != 2:
                return points
            used.add(options[0])
            _, highway, ref, line = ways[options[0]]
            points = points + (line[1:] if line[0][0] == at else line[-2::-1])
            classes.append(highway)
            refs.append(ref)

    for index in range(len(ways)):
        if index in used:
            continue
        used.add(index)
        classes, refs = [ways[index][1]], [ways[index][2]]
        points = grow(list(ways[index][3]), classes, refs)
        points = grow(points[::-1], classes, refs)
        yield points, classes, refs


def resample(points):
    """(lon, lat) every STEP metres, and how far along each original node is."""
    out, along, total, carried = [(points[0][1], points[0][2])], [0.0], 0.0, STEP
    for a, b in zip(points, points[1:]):
        p, q = (a[1], a[2]), (b[1], b[2])
        length = meters(p, q)
        while length > 0 and carried <= length:
            t = carried / length
            out.append((p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t))
            carried += STEP
        carried -= length
        total += length
        along.append(total)
    return out, along, total


def bearing(a, b):
    k = math.cos(math.radians(a[1]))
    return math.atan2((b[0] - a[0]) * k, b[1] - a[1])


def bend_weights(line, corners):
    """How much each 25 m of road bends: 0 on a straight, up to 2 in a hairpin."""
    n = len(line)
    heading = [bearing(line[i], line[i + 1]) for i in range(n - 1)]
    turn = [0.0] * n
    for i in range(1, n - 1):
        d = heading[i] - heading[i - 1]
        turn[i] = (d + math.pi) % (2 * math.pi) - math.pi
    out = [0.0] * n
    for i in range(1, n - 1):
        lo, hi = max(1, i - 1), min(n - 2, i + 1)
        total = abs(sum(turn[lo:hi + 1]))
        radius = (hi - lo + 1) * STEP / total if total > 1e-6 else 1e9
        out[i] = 2.0 if radius < 40 else 1.6 if radius < 70 else 1.2 if radius < 110 else 0.8 if radius < 175 else 0.35 if radius < 260 else 0.0
    for at in corners:
        j = int(round(at / STEP))
        lo, hi = max(1, j - 1), min(n - 2, j + 1)
        # Most of the turn happens right at the junction: a corner to stop for.
        if j < n and lo <= hi and abs(sum(turn[lo:hi + 1])) > math.radians(50):
            for i in range(max(0, j - 3), min(n, j + 4)):
                out[i] = 0.0
    return out


def stretches(weights):
    """Runs of bends with no long straight in them, as (first, last) sample."""
    gap = int(STRAIGHT_METERS / STEP)
    first = last = None
    for i, weight in enumerate(weights):
        if weight <= 0:
            continue
        if first is None:
            first = i
        elif i - last > gap:
            yield first, last
            first = i
        last = i
    if first is not None:
        yield first, last


def simplify(line, tolerance=6.0):
    keep, stack = {0, len(line) - 1}, [(0, len(line) - 1)]
    while stack:
        a, b = stack.pop()
        if b - a < 2:
            continue
        k = math.cos(math.radians(line[a][1])) * 111_320
        ax, ay, bx, by = line[a][0] * k, line[a][1] * 110_540, line[b][0] * k, line[b][1] * 110_540
        dx, dy = bx - ax, by - ay
        size = math.hypot(dx, dy)
        worst, at = 0.0, None
        for i in range(a + 1, b):
            px, py = line[i][0] * k - ax, line[i][1] * 110_540 - ay
            off = abs(px * dy - py * dx) / size if size > 0 else math.hypot(px, py)
            if off > worst:
                worst, at = off, i
        if at is not None and worst > tolerance:
            keep.add(at)
            stack += [(a, at), (at, b)]
    return [line[i] for i in sorted(keep)]


def rate(points, classes, reader):
    line, along, total = resample(points)
    if total < MIN_METERS:
        return
    joined = [at for (ref, _, _), at in zip(points, along) if reader.uses[ref] >= 2]
    streets = [at for (ref, _, _), at in zip(points, along) if reader.side[ref] > 0]
    halts = [at for (ref, _, _), at in zip(points, along) if ref in reader.stops]
    weights = bend_weights(line, joined)
    quiet = sum(1 for c in classes if c == "residential") / len(classes)
    for first, last in stretches(weights):
        size = (last - first) * STEP
        if size < MIN_METERS:
            continue
        km = size / 1000
        inside = lambda marks: sum(1 for at in marks if first * STEP <= at <= last * STEP)
        side, stop = inside(streets) / km, inside(halts) / km
        # A residential road with a street every few hundred metres is an estate.
        if side > 5 or stop > 1.5 or (quiet > 0.5 and side > 2.5):
            continue
        bends = sum(weights[first:last + 1]) * STEP / size
        yield line[first:last + 1], size, bends, side, stop


def worth(classes, meters_long, bends, side, stop):
    """How much a rider would want this stretch: its bends, kept up for long, on a quiet main road."""
    # A mile of bends is over before it starts; about six miles is a road to ride for.
    length = min(1.0, 0.45 + 0.55 * math.log(meters_long / 1_900) / math.log(9_500 / 1_900))
    share = sum(CLASS_WORTH[c] for c in classes) / len(classes)
    return bends * length * share * max(0.5, 1 - 0.05 * side - 0.12 * stop)


def ratings(values):
    """Rank to rating: the best 15% are worth showing (600), 4% are twisty (900), 1% very twisty (1200)."""
    ranked = sorted(values, reverse=True)
    steps = [(0.0, 1500), (0.01, 1200), (0.04, 900), (0.15, 600), (0.5, 300)]
    marks = [(ranked[int((len(ranked) - 1) * share)], score) for share, score in steps]

    def rating(value):
        for (high, top), (low, bottom) in zip(marks, marks[1:]):
            if value >= low:
                return bottom + (top - bottom) * (value - low) / (high - low) if high > low else top
        return 0
    return rating


def main():
    out, *inputs = sys.argv[1:]
    reader = Reader()
    for path in inputs:
        reader.apply_file(path, locations=True, idx="flex_mem")
        print(path, len(reader.ways), "ways", flush=True)
    by_road = defaultdict(list)
    for way in reader.ways:
        by_road[way[0]].append(way)
    found = []
    for key, ways in by_road.items():
        for points, classes, refs in join(ways):
            for line, size, bends, side, stop in rate(points, classes, reader):
                found.append((worth(classes, size, bends, side, stop), key, size, line, bends, side, stop, points[0][0], classes))
    found.sort(key=lambda row: -row[0])
    print(len(found), "stretches", flush=True)
    db = sqlite3.connect(out)
    db.executescript("""drop table if exists segments;
        create table segments (id text primary key, name text, score real, mid_lat real, mid_lon real, surface text default 'unknown', geometry text,
          west real, south real, east real, north real, meters real, bends real, streets_per_km real, stops_per_km real);""")
    rating = ratings([row[0] for row in found])
    for value, key, size, line, bends, side, stop, seed, _ in found:
        score = rating(value)
        if score < 300:
            continue
        slim = [[round(x, 5), round(y, 5)] for x, y in simplify(line)]
        lons, lats = [p[0] for p in slim], [p[1] for p in slim]
        middle = line[len(line) // 2]
        db.execute("insert or replace into segments values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (
            f"osm:{seed}:{round(middle[0], 4)}:{round(middle[1], 4)}", key, round(score), middle[1], middle[0], "paved-or-unknown", json.dumps(slim, separators=(",", ":")),
            min(lons), min(lats), max(lons), max(lats), size, bends, side, stop))
    db.executescript("create index idx_loc on segments(mid_lat, mid_lon); create index idx_score on segments(score desc); create index idx_box on segments(west, east, south, north);")
    db.commit()
    print(db.execute("select count(*), sum(score >= 600), sum(score >= 900), sum(score >= 1200) from segments").fetchone())


if __name__ == "__main__":
    main()
