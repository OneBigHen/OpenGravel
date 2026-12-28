# Place search index

"Where to?" is answered from one read-only SQLite file built here from Overture Maps
(businesses, towns, roads and the outdoors; OpenStreetMap contributors for much of it).

```
python3 -m venv v && v/bin/pip install duckdb
v/bin/python fetch-overture.py work                      # about 15 minutes, 320 MB
v/bin/python build-place-index.py work places-v1.sqlite  # about 4 minutes, 460 MB
```

Opening hours come from OpenStreetMap and from the chains themselves (All The Places, CC0): `python3 fetch-hours.py work-hours place-hours-v1.tsv` (6 minutes), copied to
`/var/lib/opengravel/place-hours-v1.tsv` the same way. Without it, places show no hours.

Copy the file to `/var/lib/opengravel/places-v1.sqlite.part` on the server, then `mv` it into place
(`OGV_PLACE_INDEX_PATH` names another path). The server looks for a missing file once a minute, but keeps an
open one: restart `ogv.service` after replacing it. Without the file, search asks Photon and TomTom as before.

`numbered` holds the numbers on the signs ("PA 32", "US 202"): one row a town, with what the road is called there.

The file covers everywhere the router has roads and a few miles more, and says so in `meta` (`area`). Widen the
router and this box (`fetch-overture.py`) together: ground outside it is answered "not checked", never "nothing there".

House numbers and businesses outside the riding area are not in it; those questions still go to them.
Rebuild every few months: businesses open and close. The release is pinned in `fetch-overture.py`.

## Emergency rooms

`python3 -I infra/places/build-emergency-rooms.py` writes `src/application/safety/emergency-rooms.data.json`: US hospitals OpenStreetMap marks as having an emergency room. The emergency card carries it, so it works with no signal. Run it again every few months: hospitals close. Never use the place index for this; it files clinics and lab offices as hospitals.
