#!/usr/bin/env bash
# Builds the road detail layer (infra/maps/road-detail.yml) for one region, from the
# OpenStreetMap file fetch-osm.sh left. Usage: build-detail.sh [region] [name]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
REGION="${1:-riding-area}"
# shellcheck source=/dev/null
source "$ROOT/infra/maps/regions/$REGION.env"

DATA_ROOT="${OGV_MAP_DATA_ROOT:-$ROOT/infra/maps/data}"
NAME="${2:-detail-$(date +%Y%m%d)}"
INPUT="$DATA_ROOT/source/$REGION_ID.osm.pbf"

[[ -f "$INPUT" ]] || { echo "missing $INPUT; run infra/maps/scripts/fetch-osm.sh $REGION first" >&2; exit 1; }
mkdir -p "$DATA_ROOT/out"
cp "$ROOT/infra/maps/road-detail.yml" "$DATA_ROOT/road-detail.yml"

docker run --rm -e JAVA_TOOL_OPTIONS="-Xmx8g" -v "$DATA_ROOT:/data" "$PLANETILER_IMAGE" \
  generate-custom --schema=/data/road-detail.yml --osm-path="/data/source/$REGION_ID.osm.pbf" \
  --output="/data/out/$NAME.pmtiles" --minzoom=14 --maxzoom=14 \
  --bounds="$BBOX_WEST,$BBOX_SOUTH,$BBOX_EAST,$BBOX_NORTH" --force

ls -lh "$DATA_ROOT/out/$NAME.pmtiles"
