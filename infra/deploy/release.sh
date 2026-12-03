#!/usr/bin/env bash
# Build and promote one immutable OpenGravel release on the production host.
#
# usage: infra/deploy/release.sh [git-ref]        (default: origin/main)
#        CANDIDATE_ONLY=1 infra/deploy/release.sh <ref>   build + leave the candidate running for QA
#
# 1. checks out <ref> into its own directory  $RELEASE_ROOT/og-release-<sha12>
# 2. npm ci + npm run build with the production environment (NEXT_PUBLIC_* are build-time)
# 3. starts the candidate on $CANDIDATE_PORT and smoke-checks it
# 4. points the systemd drop-in at the new directory, restarts, smoke-checks :$PORT
# The previous release directory is kept and recorded for infra/deploy/rollback.sh;
# older ones are removed by infra/deploy/prune.sh (KEEP_EXTRA_RELEASES, default 1).
set -euo pipefail

REF=${1:-origin/main}
SOURCE_REPO=${SOURCE_REPO:-/root/Vibe/wt/og-public}
RELEASE_ROOT=${RELEASE_ROOT:-/root/Vibe/wt}
ENV_FILE=${ENV_FILE:-/etc/opengravel/ogv.env}
NODE_HOME=${NODE_HOME:-/opt/opengravel-node24}
SERVICE=${SERVICE:-ogv.service}
DROPIN=${DROPIN:-/etc/systemd/system/ogv.service.d/opengravel.conf}
STATE_DIR=${STATE_DIR:-/var/lib/opengravel}
PORT=${PORT:-3200}
CANDIDATE_PORT=${CANDIDATE_PORT:-3299}
PUBLIC_ORIGIN=${PUBLIC_ORIGIN:-https://opengravel.henning.rodeo}
HERE=$(cd "$(dirname "$0")" && pwd)

export PATH="$NODE_HOME/bin:$PATH"
log() { printf '[release] %s\n' "$*"; }

git -C "$SOURCE_REPO" fetch -q origin
SHA=$(git -C "$SOURCE_REPO" rev-parse "$REF^{commit}")
DIR="$RELEASE_ROOT/og-release-${SHA:0:12}"
PREVIOUS=$(sed -n 's/^WorkingDirectory=//p' "$DROPIN" | tail -1)
log "ref $REF -> $SHA"
log "current release: ${PREVIOUS:-none}"

# Make room before building: a full disk fails `npm ci` halfway through.
"$HERE/prune.sh" "$DIR"
FREE_KB=$(df -Pk "$RELEASE_ROOT" | awk 'NR == 2 { print $4 }')
[ "$FREE_KB" -ge $(( ${MIN_FREE_GB:-3} * 1024 * 1024 )) ] || { log "only $((FREE_KB / 1024)) MB free under $RELEASE_ROOT; need ${MIN_FREE_GB:-3} GB"; exit 1; }

if [ ! -e "$DIR/.git" ]; then
  git -C "$SOURCE_REPO" worktree add -q --detach "$DIR" "$SHA"
fi
[ "$(git -C "$DIR" rev-parse HEAD)" = "$SHA" ] || { log "release dir $DIR is not at $SHA"; exit 1; }
[ -z "$(git -C "$DIR" status --porcelain --untracked-files=no)" ] || { log "release dir $DIR has local edits"; exit 1; }

cd "$DIR"
set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a
export NODE_ENV=production OGV_BUILD_ID=$SHA

if [ ! -f .next/BUILD_ID ] || [ "$(cat .ogv-release-sha 2>/dev/null)" != "$SHA" ]; then
  log "npm ci"
  npm ci --include=dev --no-audit --no-fund >"$DIR/.ogv-npm.log" 2>&1 || { tail -30 "$DIR/.ogv-npm.log"; exit 1; }
  log "npm run build"
  NODE_OPTIONS=--max-old-space-size=3072 npm run build >"$DIR/.ogv-build.log" 2>&1 || { tail -40 "$DIR/.ogv-build.log"; exit 1; }
  echo "$SHA" >.ogv-release-sha
fi

log "candidate on :$CANDIDATE_PORT"
# A candidate left running for QA (CANDIDATE_ONLY=1) still holds the port. Stop
# it; anything else on the port is not ours, so stop here. Without this the new
# candidate fails to bind and the smoke below tests the OLD build (2026-12-03).
# Production is never touched: not its port, and never ogv.service's process.
[ "$CANDIDATE_PORT" != "$PORT" ] || { log "CANDIDATE_PORT equals the production port $PORT; production untouched"; exit 1; }
PROD_PID=$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || echo 0)
port_pids() { ss -Htlnp "sport = :$1" 2>/dev/null | grep -oP 'pid=\K[0-9]+' | sort -u || true; }
for pid in $(port_pids "$CANDIDATE_PORT"); do
  cwd=$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)
  if [ "$pid" != "$PROD_PID" ] && [[ "$cwd" =~ ^${RELEASE_ROOT}/og-release-[0-9a-f]{12}$ ]]; then
    log "stopping old candidate pid $pid ($cwd) on :$CANDIDATE_PORT"
    kill "$pid" 2>/dev/null || true
    for _ in $(seq 1 20); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  else
    log ":$CANDIDATE_PORT is held by pid $pid ($cwd), not a leftover candidate; production untouched"
    exit 1
  fi
done
[ -z "$(port_pids "$CANDIDATE_PORT")" ] || { log ":$CANDIDATE_PORT is still held; production untouched"; exit 1; }
OGV_BUILD_ID=$SHA node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port "$CANDIDATE_PORT" >"$DIR/.ogv-candidate.log" 2>&1 &
CANDIDATE=$!
trap 'kill $CANDIDATE 2>/dev/null || true' EXIT
for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "http://127.0.0.1:$CANDIDATE_PORT/api/health" 2>/dev/null && break
  sleep 1
done
kill -0 "$CANDIDATE" 2>/dev/null || { log "candidate exited at start; production untouched"; tail -20 "$DIR/.ogv-candidate.log"; exit 1; }
[ "$(port_pids "$CANDIDATE_PORT")" = "$CANDIDATE" ] || { log "the new candidate (pid $CANDIDATE) does not own :$CANDIDATE_PORT; production untouched"; exit 1; }
SERVED=$(curl -fsS "http://127.0.0.1:$CANDIDATE_PORT/api/health" 2>/dev/null | grep -oP '"buildId":"\K[0-9a-f]+' || true)
[ "$SERVED" = "$SHA" ] || { log "candidate answers as build '${SERVED:-none}', expected $SHA; production untouched"; exit 1; }
"$HERE/smoke.sh" "http://127.0.0.1:$CANDIDATE_PORT" || { log "candidate smoke failed; production untouched"; tail -20 "$DIR/.ogv-candidate.log"; exit 1; }
if [ "${CANDIDATE_ONLY:-0}" = 1 ]; then
  trap - EXIT
  log "candidate left running for QA: http://127.0.0.1:$CANDIDATE_PORT (pid $CANDIDATE); production untouched"
  exit 0
fi
kill "$CANDIDATE" 2>/dev/null || true
wait "$CANDIDATE" 2>/dev/null || true
trap - EXIT

log "promote"
mkdir -p "$STATE_DIR"
[ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "$DIR" ] && echo "$PREVIOUS" >"$STATE_DIR/previous-release"
cat >"$DROPIN" <<UNIT
[Service]
WorkingDirectory=$DIR
ExecStart=
ExecStart=$NODE_HOME/bin/node $DIR/node_modules/next/dist/bin/next start --hostname 0.0.0.0 --port $PORT
Environment=OGV_BUILD_ID=$SHA
Environment=OGV_PUBLIC_ORIGIN=$PUBLIC_ORIGIN
UNIT
systemctl daemon-reload
systemctl restart "$SERVICE"
for _ in $(seq 1 60); do
  curl -fsS -o /dev/null "http://127.0.0.1:$PORT/api/health" 2>/dev/null && break
  sleep 1
done
if ! "$HERE/smoke.sh" "http://127.0.0.1:$PORT"; then
  log "production smoke failed after promote; rolling back"
  "$HERE/rollback.sh"
  exit 1
fi
"$HERE/smoke.sh" "$PUBLIC_ORIGIN" || log "WARNING: public origin smoke failed (origin is up locally; check the tunnel/proxy)"
"$HERE/prune.sh" "$DIR" || log "WARNING: pruning old releases failed"
log "live: $SHA in $DIR (previous: ${PREVIOUS:-none})"
