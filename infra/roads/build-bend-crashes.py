#!/usr/bin/env python3
"""Motorcycle crashes on Pennsylvania's bends, for `/api/water-crossings`.

  python3 -I infra/roads/build-bend-crashes.py FOLDER

FOLDER keeps PennDOT's public statewide files, `Statewide_2024.zip`; a year that
is missing is downloaded first, from https://gis.penndot.pa.gov/gishub/crashZip/Statewide/
(no account). Writes src/server/water/bend-crashes.data.json: one place per
crash with a motorcycle in it, on a curved road, away from an intersection and
not with a deer. `severe` is 1 where somebody died or was seriously hurt. Only
the place, the span of years and that one mark are kept.
"""
import array
import base64
import csv
import io
import json
import sys
import urllib.request
import zipfile
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

OUT = Path(__file__).resolve().parents[2] / "src/server/water/bend-crashes.data.json"
SOURCE = "https://gis.penndot.pa.gov/gishub/crashZip/Statewide/Statewide_%d.zip"
YEARS = range(2018, 2026)
# Pennsylvania, a little wider: a place outside it was typed wrong.
SOUTH, NORTH, WEST, EAST = 39.7, 42.3, -80.55, -74.65
# PennDOT's MAX_SEVERITY_LEVEL: 1 killed, 2 suspected serious injury.
SEVERE = {"1", "2"}


def rows(archive, table, year):
    name = next(name for name in archive.namelist() if name.endswith(f"{table}_{year}.csv"))
    return csv.DictReader(io.TextIOWrapper(archive.open(name), encoding="latin-1"))


def yes(value):
    return value.strip().startswith("1")


def crashes(folder, year):
    saved = folder / f"Statewide_{year}.zip"
    if not saved.exists():
        with urllib.request.urlopen(SOURCE % year, timeout=300) as told:
            data = told.read()
        saved.write_bytes(data)
    with zipfile.ZipFile(saved) as archive:
        wanted = {
            row["CRN"]
            for row in rows(archive, "FLAGS", year)
            if yes(row["MOTORCYCLE"]) and yes(row["CURVED_ROAD"]) and not yes(row["INTERSECTION"]) and not yes(row["DEER_RELATED"])
        }
        found = []
        for row in rows(archive, "CRASH", year):
            if row["CRN"] not in wanted:
                continue
            try:
                lat, lon = float(row["DEC_LATITUDE"]), float(row["DEC_LONGITUDE"])
            except ValueError:
                continue
            if SOUTH < lat < NORTH and WEST < lon < EAST:
                found.append((round(lat * 1e5), round(lon * 1e5), int(row["MAX_SEVERITY_LEVEL"].strip() in SEVERE)))
    return found


def main():
    folder = Path(sys.argv[1])
    folder.mkdir(parents=True, exist_ok=True)
    with ProcessPoolExecutor(3) as pool:
        by_year = list(pool.map(crashes, [folder] * len(YEARS), YEARS))
    for year, found in zip(YEARS, by_year):
        print(year, len(found))
        if len(found) < 300:
            sys.exit(f"Only {len(found)} in {year}: not writing a list with holes in it.")
    ordered = sorted(place for found in by_year for place in found)
    flat = array.array("i", [value for lat, lon, _ in ordered for value in (lat, lon)])
    if sys.byteorder == "big":
        flat.byteswap()
    OUT.write_text(json.dumps({
        "fromYear": YEARS[0], "toYear": YEARS[-1],
        "places": base64.b64encode(flat.tobytes()).decode(),
        "severe": base64.b64encode(bytes(severe for _, _, severe in ordered)).decode(),
    }) + "\n")
    print(f"{len(ordered)} crashes, {OUT.stat().st_size // 1000} KB")


if __name__ == "__main__":
    main()
