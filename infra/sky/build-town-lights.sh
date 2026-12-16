#!/usr/bin/env bash
# Downloads the US Census files (public domain) and builds town-lights.json for
# the dark-sky run. Put the result beside osm-places.json in the Discover data
# directory (the directory of OGV_DISCOVER_OSM_PLACES).
#
# Usage: infra/sky/build-town-lights.sh /path/to/discover-dir
set -euo pipefail
out_dir="${1:?usage: build-town-lights.sh discover-dir}"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
gaz="https://www2.census.gov/geo/docs/maps-data/data/gazetteer/2020_Gazetteer"
curl -fsSL -o "$work/sub-est2023.csv" https://www2.census.gov/programs-surveys/popest/datasets/2020-2023/cities/totals/sub-est2023.csv
for kind in place cousubs counties; do
  curl -fsSL -o "$work/$kind.zip" "$gaz/2020_Gaz_${kind}_national.zip"
  unzip -q -o "$work/$kind.zip" -d "$work"
done
node "$(dirname "$0")/build-town-lights.mjs" "$work/town-lights.json" "$work"
mv "$work/town-lights.json" "$out_dir/town-lights.json"
