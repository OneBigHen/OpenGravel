#!/usr/bin/env python3
"""Turn fetched Overture tables into the place search index (one SQLite file).

    fetch-overture.py WORK_DIR            # about 20 minutes, mostly waiting on S3
    build-place-index.py WORK_DIR OUT.sqlite

Then copy OUT.sqlite to /var/lib/opengravel/places-v1.sqlite on the server
(OGV_PLACE_INDEX_PATH). The server opens it read-only.

Rows are written most important first, and full-text matches come back in row
order, so a LIMIT keeps the best rows without sorting every match.
Read by src/server/geocoding/place-index.ts: change both together.
"""
import math
import re
import sqlite3
import sys
import unicodedata
from collections import defaultdict

import duckdb

VERSION = 1
work, out = sys.argv[1], sys.argv[2]
db = duckdb.connect()
AREA = open(f"{work}/area.txt").read().strip()
WEST, SOUTH, EAST, NORTH = map(float, AREA.split(","))

STATES = dict(zip(
    "Alabama Alaska Arizona Arkansas California Colorado Connecticut Delaware Florida Georgia Hawaii Idaho Illinois Indiana Iowa Kansas Kentucky Louisiana Maine Maryland Massachusetts Michigan Minnesota Mississippi Missouri Montana Nebraska Nevada New_Hampshire New_Jersey New_Mexico New_York North_Carolina North_Dakota Ohio Oklahoma Oregon Pennsylvania Rhode_Island South_Carolina South_Dakota Tennessee Texas Utah Vermont Virginia Washington West_Virginia Wisconsin Wyoming District_of_Columbia".split(),
    "AL AK AZ AR CA CO CT DE FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY DC".split()))
STATE_NAME = {code: name.replace("_", " ") for name, code in STATES.items()}


def words(text):
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower().replace("'", "").replace("’", "")
    return re.sub(r"[^a-z0-9]+", " ", text).strip()


# --- what a kind of place is called, and the words a rider types for it ------
# (kind, words) by Overture category; the first match on the category or its parents wins.
KINDS = [
    ("gas", {"gas_station", "fueling_station", "truck_gas_station", "truck_stop", "fuel_dock"}, "gas fuel petrol station"),
    ("moto", {"motorcycle_dealer", "motorcycle_repair", "motorcycle_parts_store", "motorcycle_rental_service", "motorsports_store", "motorsport_vehicle_dealer", "motorsport_vehicle_repair"}, "motorcycle motorbike dealer repair"),
    ("charge", {"ev_charging_station"}, "ev charging charger"),
    ("coffee", {"coffee_shop", "cafe", "coffee_roastery"}, "coffee cafe espresso"),
    ("camp", {"campground", "rv_park", "campsite"}, "campground camping campsite"),
    ("lodging", {"hotel", "motel", "inn", "bed_and_breakfast", "lodge", "resort", "hostel", "cottage", "cabin", "accommodation", "lodging"}, "hotel motel lodging"),
    ("beer", {"brewery", "winery", "distillery", "beer_garden", "cidery"}, "brewery winery"),
    ("bar", {"bar", "pub", "tavern"}, "bar pub"),
    ("treat", {"ice_cream_shop", "ice_cream_and_frozen_yoghurt", "donuts", "donut_shop", "bakery"}, "ice cream bakery"),
    ("food", {"restaurant", "casual_eatery", "fast_food_restaurant", "diner", "food_and_drink", "pizzaria", "sandwich_shop", "bar_and_grill_restaurant", "breakfast_and_brunch_restaurant"}, "food restaurant eat"),
    ("hospital", {"hospital", "emergency_room", "urgent_care_clinic"}, "hospital emergency"),
    ("shop", {"convenience_store", "grocery_store", "supermarket", "hardware_store", "auto_parts_store", "automotive_parts_and_accessories"}, "store"),
    ("view", {"lookout", "scenic_point", "scenic_viewpoint", "observatory", "lighthouse", "waterfall"}, "view overlook"),
    ("peak", {"mountain"}, "mountain peak"),
    ("park", {"park", "national_park", "state_park", "nature_reserve", "forest", "hiking_trail", "trail", "recreation_area", "beach", "lake", "botanical_garden"}, "park"),
    ("sight", {"museum", "landmark_and_historical_building", "historic_site", "monument", "tourist_attraction", "attractions_and_activities", "zoo", "amusement_park", "castle", "bridge", "battlefield", "stadium_arena", "race_track"}, "museum attraction"),
]


def kind_of(category, taxonomy, parents):
    chain = [c for c in [taxonomy, category, *reversed(parents or [])] if c]
    for step in chain:
        for kind, names, extra in KINDS:
            if step in names:
                return kind, extra
    return "place", ""


def label(text):
    return (text or "place").replace("_", " ").capitalize()


def spoken(text):
    """A name shouted by its source ("FAST FILL #1"), said normally."""
    if (text.isupper() and len(text) > 5) or text.islower():
        return re.sub(r"[A-Za-z]+('[A-Za-z])?", lambda m: m.group(0).upper() if len(m.group(0)) < 3 else m.group(0).capitalize(), text)
    return text


rows = []  # (weight, name, more, what, kind, town, county, region, street, brand, lat, lon)

# --- towns -------------------------------------------------------------------
towns = defaultdict(list)
CELL = 0.1
seen = {}
order = {"locality": 0, "localadmin": 1, "borough": 2, "neighborhood": 3, "macrohood": 4, "microhood": 5, "county": 6}
for name, subtype, region, population, prominence, hier, lon, lat in sorted(db.execute(
        f"select name,subtype,region,population,prominence,hier,lon,lat from '{work}/division.parquet' where name is not null and region is not null").fetchall(),
        key=lambda r: (order.get(r[1], 9), -(r[3] or 0))):
    code = region.removeprefix("US-")
    if code not in STATE_NAME or (subtype in ("neighborhood", "macrohood", "microhood") and not (WEST < lon < EAST and SOUTH < lat < NORTH)):
        continue
    county = next((h for h in reversed(hier or []) if h != name and re.search(r"(County|Parish)$", h or "")), "")
    twin = seen.setdefault((words(name), code), [])
    if any(abs(a - lat) < 0.15 and abs(b - lon) < 0.15 for a, b in twin):
        continue  # a borough and its township, or a town mapped twice
    twin.append((lat, lon))
    what = {"county": "County", "locality": "Town", "localadmin": "Township", "borough": "Borough"}.get(subtype, "Neighborhood")
    if (population or 0) >= 50000 and subtype != "county":
        what = "City"
    weight = 0.45 + 0.09 * math.log10(max(population or 0, 10)) - (0.2 if subtype not in ("locality", "borough", "localadmin") else 0) - (0.06 if subtype == "localadmin" else 0) - (0.2 if not population else 0)
    rows.append((weight, name, "", what, "town", "", county, code, "", "", lat, lon))
    # A pin is named after a town people know, not the nearest hamlet.
    if subtype in ("locality", "borough", "localadmin") and population:
        towns[(int(lat / CELL), int(lon / CELL))].append((lat, lon, name, county, code, population or 0))


def nearest_town(lat, lon, within=None):
    row, col = int(lat / CELL), int(lon / CELL)
    best = None
    for dy in range(-3, 4):
        for dx in range(-3, 4):
            for t in towns.get((row + dy, col + dx), ()):
                if within and t[4] != within:
                    continue
                miles = math.hypot((t[0] - lat) * 69, (t[1] - lon) * 69 * math.cos(math.radians(lat)))
                # A big town reaches further than a hamlet.
                reach = miles - min(2.0, 0.35 * math.log10(max(t[5], 10)))
                if best is None or reach < best[0]:
                    best = (reach, t)
    return (best[1][2], best[1][3], best[1][4]) if best else ("", "", "")


# --- the outdoors, from the map itself ------------------------------------------
OUTDOOR = [
    ("land", {"peak": ("Peak", "peak", "mountain summit", .3), "cliff": ("Cliff", "view", "rock", .2), "valley": ("Valley", "place", "", .12), "ridge": ("Ridge", "place", "mountain", .2), "mountain_range": ("Mountain", "place", "", .2), "beach": ("Beach", "park", "", .22), "cave_entrance": ("Cave", "sight", "", .2), "island": ("Island", "place", "", .15), "wood": ("Woods", "park", "forest", .12), "forest": ("Forest", "park", "", .2)}),
    ("infrastructure", {"viewpoint": ("Overlook", "view", "viewpoint overlook vista", .42), "camp_site": ("Campground", "camp", "camping campsite", .3), "caravan_site": ("Campground", "camp", "camping rv", .28), "trailhead": ("Trailhead", "park", "", .25), "picnic_site": ("Picnic area", "park", "", .2), "information": ("Visitor center", "sight", "", .15), "airport": ("Airport", "place", "", .4), "international_airport": ("Airport", "place", "", .6), "dam": ("Dam", "sight", "", .25), "bridge": ("Bridge", "sight", "", .2), "motorcycle_parking": ("Motorcycle parking", "moto", "", .2), "observation": ("Lookout", "view", "tower fire", .3), "ferry_terminal": ("Ferry", "place", "", .3)}),
    ("land_use", {"national_park": ("National park", "park", "", .5), "state_park": ("State park", "park", "", .45), "park": ("Park", "park", "", .24), "protected": ("Protected land", "park", "state forest game lands", .3), "nature_reserve": ("Nature reserve", "park", "", .3), "wilderness": ("Wilderness", "park", "", .3), "camp_site": ("Campground", "camp", "camping campsite", .32), "recreation_ground": ("Recreation area", "park", "", .2), "resort": ("Ski area", "park", "ski resort", .35), "winter_sports": ("Ski area", "park", "ski resort", .35), "theme_park": ("Theme park", "sight", "", .35), "zoo": ("Zoo", "sight", "", .3), "track": ("Race track", "sight", "raceway", .2), "military": ("Military land", "place", "", .1), "aboriginal_land": ("Tribal land", "place", "", .15), "forest": ("Forest", "park", "", .3)}),
    ("water", {"lake": ("Lake", "park", "", .28), "reservoir": ("Lake", "park", "reservoir", .3), "waterfall": ("Waterfall", "view", "falls", .4), "river": ("River", "place", "", .12), "pond": ("Pond", "place", "", .1), "spring": ("Spring", "place", "", .1), "bay": ("Bay", "place", "", .15)}),
]
taken = set()
mapped = defaultdict(list)  # the map's own parks, peaks and overlooks, by name
for table, classes in OUTDOOR:
    size = "area" if table in ("land_use", "water") else "0"
    for name, subtype, klass, wikidata, _, lon, lat in db.execute(f"select name,subtype,class,wikidata,{size} area,lon,lat from '{work}/{table}.parquet' order by area desc").fetchall():
        found = classes.get(klass) or classes.get(subtype)
        if found is None:
            continue
        what, kind, extra, weight = found
        if re.search(r"\bstate park\b", name, re.I):
            what, weight = "State park", max(weight, .45)
        elif re.search(r"\b(state|national) forest\b", name, re.I):
            what, weight = "Forest", max(weight, .42)
        elif subtype == "bridge" and (klass == "covered" or re.search(r"\bcovered bridge\b", name, re.I)):
            what, weight, extra = "Covered bridge", .42, "covered bridge"
        if subtype == "bridge" and re.search(r"\b(road|rd|street|st|avenue|ave|drive|lane|highway|route|turnpike|expressway|boulevard|trail|line|way|pike|parkway)( (north|south|east|west))?$", name, re.I):
            continue  # the road on the bridge, not the bridge
        key = (words(name), round(lat, 2), round(lon, 2), what)
        if key[0] == "" or len(key[0]) < 3 or key in taken:
            continue
        taken.add(key)
        town, county, code = nearest_town(lat, lon)
        # A park mapped in pieces is one place: the largest piece, which comes first.
        if kind in ("park", "camp") and any(abs(a - lat) < .2 and abs(b - lon) < .25 for a, b in mapped[(key[0], code)]):
            continue
        mapped[(key[0], code)].append((lat, lon))
        rows.append((weight + (0.1 if wikidata else 0), name, " ".join([what, extra]).strip(), what, kind, town, county, code, "", "", lat, lon))

# --- businesses and destinations ----------------------------------------------
# Trades and offices nobody rides to; they are most of the file and crowd out the rest.
OFFICES = re.compile(r"home_service|financial_service|real_estate|professional_service|technical_service|attorney|legal_service|corporate|construction|media_service|design_service|event_or_party|b2b|supplier|manufacturer|family_service|social_or_community|civic_organization|behavioral|wellness_service|travel_service|^atm$|laboratory|diagnostics|counsel|insurance|advertis|software|consult")
RIDER = {"gas", "moto", "coffee", "food", "camp", "lodging", "beer", "treat", "view", "park", "sight", "bar", "peak"}
for name, brand, cat, tax, hier, conf, street, town, region, sites, phones, socials, lon, lat in db.execute(f"""
        select name,brand,cat,tax,hier,confidence,street,town,region,coalesce(sites,0),coalesce(phones,0),coalesce(socials,0),lon,lat
        from '{work}/place.parquet' where name is not null and coalesce(status,'open')<>'permanently_closed' and confidence>=0.5
        order by confidence desc, coalesce(sites,0)+coalesce(phones,0) desc""").fetchall():
    kind, extra = kind_of(cat, tax, hier)
    if conf < (0.5 if kind in RIDER else 0.77) or (kind == "place" and OFFICES.search(f"{cat or ''}")) or (kind == "place" and cat is None):
        continue
    key = (words(brand if brand and re.match(r"\d", name) else name), round(lat, 3), round(lon, 3))
    if key[0] == "" or key in taken:
        continue
    taken.add(key)
    near_town, county, code = nearest_town(lat, lon)
    region = (region or "").removeprefix("US-")
    if region and region not in ("PA", "NJ", "NY", "DE", "MD", "DC", "VA", "WV", "OH", "CT", "MA", "VT"):
        continue  # an address in Florida under a pin in Pennsylvania
    if region in STATE_NAME and town:
        code, near_town = region, spoken(town)
    if brand and re.match(r"\d", name):
        name = brand  # listed under its own street address
    numbered = bool(re.match(r"\d", street or ""))
    # A listing with no real address, for something the map has under the same
    # name: the map's pin is the right one ("Hickory Run State Park" was also
    # listed 30 miles from the park).
    twins = mapped.get((key[0], code), ())
    if 0 < len(twins) <= 3 and (not numbered or any(abs(a - lat) < .03 and abs(b - lon) < .04 for a, b in twins)):
        continue
    # The place's own name says the town again ("Wawa Lehighton"); nothing to add.
    more = " ".join(x for x in (brand if words(brand) not in key[0] else "", label(tax or cat), extra) if x)
    weight = 0.12 + 0.2 * (conf - 0.5) + (0.12 if kind in RIDER else 0) + (0.05 if brand else 0) + 0.02 * min(sites + socials, 3)
    if kind in ("view", "park", "sight", "peak"):
        weight += 0.12
    if not numbered:
        weight -= 0.08
    rows.append((weight, spoken(name), more, label(tax or cat), kind, near_town or "", county, code, spoken(street or "") if numbered else "", brand or "", lat, lon))

# --- roads: one row for each name in each town, at the middle of its longest run ----
roads = defaultdict(list)
for name, klass, lon, lat in db.execute(f"select name,class,lon,lat from '{work}/road.parquet'").fetchall():
    if klass in ("residential", "living_street", "unknown"):
        continue  # half the file, and a street without its number is a question for an address lookup
    town, county, code = nearest_town(lat, lon)
    if town:
        roads[(name, town, county, code)].append((klass, lat, lon))
RANK = {"motorway": .16, "trunk": .16, "primary": .16, "secondary": .15, "tertiary": .13, "unclassified": .11, "track": .1, "residential": .08}
for (name, town, county, code), parts in roads.items():
    parts.sort(key=lambda p: (p[1], p[2]))
    klass, lat, lon = parts[len(parts) // 2]
    rows.append((RANK.get(klass, .07) + min(.03, .002 * len(parts)), name, "road", "Road", "road", town, county, code, "", "", lat, lon))

# --- numbered roads: one row for each number in each town, with what it is called there ----
SIGNS = {"US:I": "I-", "US:US": "US ", **{f"US:{code}": f"{code} " for code in STATE_NAME}}
numbered_roads = defaultdict(list)
for name, klass, lon, lat, network, ref in db.execute(f"select name,class,lon,lat,network,ref from '{work}/numbered.parquet'").fetchall():
    if network not in SIGNS or not re.fullmatch(r"\d{1,4}[A-Z]?", ref):
        continue
    # A state's road along its border belongs to its own side of the river.
    town, county, code = nearest_town(lat, lon, network[3:] if network[3:] in STATE_NAME else None)
    if town:
        numbered_roads[(SIGNS[network] + ref, town, county, code)].append((klass, lat, lon, name))
for (sign, town, county, code), parts in numbered_roads.items():
    parts.sort(key=lambda p: (p[1], p[2]))
    klass, lat, lon, _ = parts[len(parts) // 2]
    called = defaultdict(int)
    for part in parts:
        # "Route 611" is the number again, not a name.
        if part[3] and not re.search(r"\d", part[3]):
            called[part[3]] += 1
    local = max(called, key=called.get) if called else ""
    rows.append((RANK.get(klass, .1) + .03, sign, "", "Road", "road", town, county, code, local, "", lat, lon))

rows.sort(key=lambda r: -r[0])
con = sqlite3.connect(out)
con.executescript("""
pragma journal_mode=off; pragma synchronous=off; pragma page_size=8192;
create table place(id integer primary key, name text not null, what text not null, kind text not null, town text not null, region text not null, street text not null, brand text not null, lat real not null, lon real not null, weight real not null);
create virtual table place_text using fts5(name, more, area, cells, content='', columnsize=0, detail=column, tokenize='unicode61 remove_diacritics 2', prefix='2 3 4');
create table meta(key text primary key, value text not null);
""")


def cells(lat, lon):
    return f"f{math.floor(lat * 20)}x{math.floor(-lon * 20)} g{math.floor(lat * 4)}x{math.floor(-lon * 4)}"


for start in range(0, len(rows), 50000):
    chunk = list(enumerate(rows[start:start + 50000], start + 1))
    con.executemany("insert into place values(?,?,?,?,?,?,?,?,?,?,?)", [
        (i, r[1], r[3], r[4], r[5] or r[6], r[7], r[8], r[9], round(r[10], 5), round(r[11], 5), round(r[0], 3)) for i, r in chunk])
    con.executemany("insert into place_text(rowid,name,more,area,cells) values(?,?,?,?,?)", [
        (i, words(r[1]), words(r[2] + " " + ("k" + r[4])), words(f"{r[5]} {r[6]} {r[7]} {STATE_NAME.get(r[7], '')}"), cells(r[10], r[11])) for i, r in chunk])
con.execute("insert into place_text(place_text) values('optimize')")
con.execute("create virtual table place_words using fts5vocab(place_text, 'col')")
# Every word a name uses at least twice: what a typo is corrected to.
con.execute("create table word(first text not null, word text not null, uses integer not null)")
con.execute("insert into word select substr(term,1,1), term, doc from place_words where col='name' and doc>=2 and length(term) between 4 and 24 and term not glob '*[0-9]*'")
con.execute("create index word_first on word(first)")
con.execute("drop table place_words")
con.executemany("insert into meta values(?,?)", [("version", str(VERSION)), ("rows", str(len(rows))), ("area", AREA), ("source", "Overture Maps Foundation, OpenStreetMap contributors")])
con.commit()
con.execute("vacuum")
con.close()
counts = defaultdict(int)
for r in rows:
    counts[r[4]] += 1
print(len(rows), dict(counts))
