#!/usr/bin/env bash
# Builds the prize index from a built v2 graph. Run on the PC (WSL), never on docker-stable.
#   infra/graphhopper/moto/prize-index/build-prize-index.sh GRAPH_ROOT OUT.tsv
# GRAPH_ROOT holds graph-cache-v2/, og-ext/og-ext.jar and graphhopper-web-11.0.jar (see ../FROZEN.md).
# Then copy OUT.tsv to /var/lib/opengravel/prize-index-v1.tsv on the server (OGV_PRIZE_INDEX_PATH)
# and to data/scorecard/prize-index-v1.tsv for the scorecard.
set -euo pipefail
ROOT=${1:?graph root}
OUT=${2:?output tsv}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT
CP="$ROOT/og-ext/og-ext.jar:$ROOT/graphhopper-web-11.0.jar"
javac --release 17 -cp "$CP" -d "$WORK" "$HERE/PrizeIndex.java"
java -Xmx8g -cp "$WORK:$CP" com.opengravel.gh.PrizeIndex "$ROOT/graph-cache-v2" "$OUT" 2>&1 | grep -v DEBUG | tail -3
sha256sum "$OUT"
