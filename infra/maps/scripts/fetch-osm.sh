#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
# The region is a file in ../regions: `fetch-osm.sh riding-area`.
REGION="${1:-pa-nj}"
# shellcheck source=/dev/null
source "$ROOT/infra/maps/regions/$REGION.env"

DATA_ROOT="${OGV_MAP_DATA_ROOT:-$ROOT/infra/maps/data}"
SOURCE_DIR="$DATA_ROOT/source"
mkdir -p "$SOURCE_DIR"

need() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "missing required command: $1" >&2
    exit 1
  }
}

need curl

# osmium from this machine, or from a throwaway container where it is not installed.
osm() {
  if command -v osmium >/dev/null 2>&1; then
    (cd "$SOURCE_DIR" && osmium "$@")
  else
    need docker
    docker run --rm -v "$SOURCE_DIR:/data" -w /data debian:bookworm-slim sh -c \
      'apt-get update -qq && apt-get install -qq -y osmium-tool >/dev/null && osmium "$@"' osmium "$@"
  fi
}

fetch() {
  local url="$1"
  local dest="$2"
  if [[ -f "$dest" && "${REFRESH:-0}" != "1" ]]; then
    echo "using existing $dest"
    return
  fi
  local tmp="$dest.part"
  rm -f "$tmp"
  echo "downloading $url"
  curl --fail --location --retry 4 --retry-delay 2 --continue-at - --output "$tmp" "$url"
  mv "$tmp" "$dest"
}

PARTS=()
for url in $OSM_URLS; do
  fetch "$url" "$SOURCE_DIR/${url##*/}"
  PARTS+=("${url##*/}")
done

MERGED="$SOURCE_DIR/$REGION_ID.osm.pbf"
echo "merging ${#PARTS[@]} extracts -> $MERGED"
osm merge --overwrite "${PARTS[@]}" -o "$REGION_ID.osm.pbf"

echo "checking merged PBF"
osm fileinfo "$REGION_ID.osm.pbf" | sed -n '1,30p'
echo "ready: $MERGED"
