# Twisty-road catalogue

`build-twisty-roads.py` makes the file behind the "Twisty roads" map layer and the road names in a ride's
details (`CURVATURE_DB_PATH`). It needs Python with `osmium` and about 8 GB of memory for four states.

```
curl -O https://download.geofabrik.de/north-america/us/pennsylvania-latest.osm.pbf   # and new-jersey, maryland, delaware
python3 -m venv venv && venv/bin/pip install osmium
venv/bin/python build-twisty-roads.py twisty-roads-v1.sqlite *.osm.pbf               # about 6 minutes
```

Install: copy the file to `/var/lib/opengravel/`, point `CURVATURE_DB_PATH` in `/etc/opengravel/ogv.env` at it and
restart `ogv.service`. The app opens it read-only and only once, so give a new build a new file name. Going back is
pointing the variable at the file before.

Data © OpenStreetMap contributors, ODbL. How a road is judged is written at the top of the script. The ratings say
what the shape of the road is, nothing about its surface today, its traffic or whether it is open.

# Lanes before a turn

`python3 build-turn-lanes.py` asks OpenStreetMap (Overpass) for the painted lane arrows in PA, NJ, MD, DE, DC, NY, VA
and WV and writes `src/server/water/lanes.data.json`, which ships with the app. Run it again to refresh them; the file
says its date. A lane nobody mapped an arrow for stays blank. Data © OpenStreetMap contributors, ODbL.

# Motorcycle crashes on bends

`python3 -I build-bend-crashes.py FOLDER` downloads PennDOT's public crash files for 2018 to 2025 (about 200 MB, no
account) and writes `src/server/water/bend-crashes.data.json`, which ships with the app. Each summer PennDOT adds a
year: move `YEARS` on and run it again. Only Pennsylvania's are read so far (other states publish theirs in
other shapes), and the app says nothing about bends elsewhere. Places sit on our roads: half within 1 m and 95 % within 5 m (400 checked).
