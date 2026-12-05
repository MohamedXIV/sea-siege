#!/usr/bin/env bash
# Explicit local validation only. Never called by normal build/test or CI.
set -euo pipefail
usage() {
  echo "Usage: bash scripts/run-isolated-runtime.sh [--leaderboard-only|--all-smoke|--ranked-only|--playable-only] [--archive /path/to/spacetime-x86_64-unknown-linux-gnu.tar.gz]"
  echo "Linux x86_64 / WSL. Run npm ci and npm ci --prefix spacetimedb first."
  echo "Uses fixed localhost:33017, fresh temporary HOME/data, keeps evidence; never deploys to Maincloud."
}
mode=leaderboard-only
archive=""
while (($#)); do
  case "$1" in
    --leaderboard-only) mode=leaderboard-only; shift ;;
    --all-smoke) mode=all-smoke; shift ;;
    --ranked-only) mode=ranked-only; shift ;;
    --playable-only) mode=playable-only; shift ;;
    --archive) (($# >= 2)) || { usage; exit 2; }; archive="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage; exit 2 ;;
  esac
done
[[ "$(uname -s)" == Linux && "$(uname -m)" == x86_64 ]] || { echo "Use Linux x86_64 / WSL"; exit 2; }
if [[ -n "$archive" ]]; then archive="$(realpath "$archive")"; test -f "$archive"; fi
cd "$(dirname "${BASH_SOURCE[0]}")/.."
test -z "$(git status --porcelain --untracked-files=all)" || { echo "Worktree changes present; use a clean checkout to obtain exact-head evidence"; exit 2; }
sha="$(git rev-parse HEAD)"
version=2.14.0
for prefix in . ./spacetimedb; do
  node -e 'const p=process.argv[1],v=process.argv[2];const lock=require(p+"/package-lock.json").packages["node_modules/spacetimedb"].version;const installed=require(p+"/node_modules/spacetimedb/package.json").version;if(lock!==v||installed!==v)throw Error("Expected locked installed SDK "+v+" in "+p)' "$prefix" "$version"
done
# Refuse an occupied port before starting a server; never stop someone else's process.
node -e 'const s=require("node:net").createServer();s.once("error",e=>{console.error("Port 33017 unavailable:",e.message);process.exitCode=1});s.listen(33017,"127.0.0.1",()=>s.close())'
# VM sandboxes can mount /tmp noexec. Probe before unpacking binaries.
make_exec_dir() {
  local dir probe
  dir="$(mktemp -d "$1/sea-siege-standalone.XXXXXXXX")" || return 1
  probe="$dir/.exec-probe"
  if ! printf '#!/bin/sh\nexit 0\n' > "$probe" || ! chmod 700 "$probe" || ! "$probe" 2>/dev/null; then
    rm -f "$probe"; rmdir "$dir"
    return 1
  fi
  rm -f "$probe"
  realpath "$dir"
}
if ! run_dir="$(make_exec_dir "${TMPDIR:-/tmp}")"; then
  echo "Temporary directory is not executable/writable; trying HOME." >&2
  run_dir="$(make_exec_dir "$HOME")" || { echo 'Use TMPDIR pointing to a writable executable filesystem.' >&2; exit 2; }
fi
report="$run_dir/report"
mkdir -p "$report" "$run_dir/bin" "$run_dir/home/keys" "$run_dir/home/config" "$run_dir/home/share"
printf 'head=%s\nmode=%s\nversion=%s\n' "$sha" "$mode" "$version" > "$report/checkpoint.txt"
server_pid=""
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$server_pid" ]]; then
    kill "$server_pid" 2>/dev/null || true
    wait "$server_pid" 2>/dev/null || true
  fi
  if ((status!=0)) && [[ -f "$report/server.log" ]]; then tail -n 80 "$report/server.log" || true; fi
  printf 'exit_status=%s\n' "$status" >> "$report/checkpoint.txt"
  echo "Isolated evidence (and temporary files) retained: $run_dir"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
if [[ -z "$archive" ]]; then
  archive="$run_dir/spacetime.tar.gz"
  curl --fail --location --retry 3 --output "$archive" "https://github.com/clockworklabs/SpacetimeDB/releases/download/v$version/spacetime-x86_64-unknown-linux-gnu.tar.gz"
fi
printf '%s  %s\n' "2d8950dc3c67910aa80aa7612efddb5ee6ed53c443573f617b3ad65fef2aa084" "$archive" | sha256sum --check | tee "$report/archive-checksum.txt"
tar -xzf "$archive" -C "$run_dir/bin"
CLI="$(find "$run_dir/bin" -type f -name spacetimedb-cli -print -quit)"
if [[ -z "$CLI" ]]; then CLI="$(find "$run_dir/bin" -type f -name spacetime -print -quit)"; fi
SERVER="$(find "$run_dir/bin" -type f -name spacetimedb-standalone -print -quit)"
test -n "$CLI" && test -n "$SERVER"
chmod +x "$CLI" "$SERVER"
export HOME="$run_dir/home" XDG_CONFIG_HOME="$run_dir/home/config" XDG_DATA_HOME="$run_dir/home/share"
export RUNTIME_CLI="$CLI" SEA_SIEGE_RUNTIME_REPORT_DIR="$report" SEA_SIEGE_RUNTIME_PROFILE=smoke
export NO_PROXY="127.0.0.1,localhost" no_proxy="127.0.0.1,localhost"
"$CLI" --version | tee "$report/cli-version.txt"
"$SERVER" --version | tee "$report/server-version.txt"
"$CLI" generate --lang typescript --module-path ./spacetimedb --out-dir ./src/module_bindings 2>&1 | tee "$report/bindings.log"
"$SERVER" start --listen-addr 127.0.0.1:33017 --data-dir "$HOME/data" --jwt-key-dir "$HOME/keys" --non-interactive >"$report/server.log" 2>&1 &
server_pid=$!
ready=false
for attempt in $(seq 1 60); do
  kill -0 "$server_pid"
  if curl --noproxy '*' --fail --silent --max-time 2 http://127.0.0.1:33017/v1/health >"$report/health.json"; then ready=true; break; fi
  sleep 1
done
[[ "$ready" == true ]] || { echo "Standalone readiness timed out"; exit 1; }
kill -0 "$server_pid"
node -e 'const h=require(process.argv[1]);if(h.version!=="2.14.0"||!h.schedulable)throw Error("Unexpected Standalone health");console.log("Standalone ready:",h.version)' "$report/health.json"
if [[ "$mode" == playable-only ]]; then
  "$CLI" publish --no-config --server http://127.0.0.1:33017 --module-path ./spacetimedb --yes=skip-login sea-siege-playable-alpha-ci 2>&1 | tee "$report/publish.log"
  SEA_SIEGE_PLAYABLE_RUNTIME=1 npm run test:client -- tests/playable-alpha-runtime.test.ts --reporter=verbose 2>&1 | tee "$report/tests.log"
elif [[ "$mode" == ranked-only ]]; then
  npm run test:client -- tests/ranked-runtime.test.ts --reporter=verbose 2>&1 | tee "$report/tests.log"
elif [[ "$mode" == all-smoke ]]; then
  "$CLI" publish --no-config --server http://127.0.0.1:33017 --module-path ./spacetimedb --yes=skip-login sea-siege-runtime-ci 2>&1 | tee "$report/publish.log"
  npm run test:client -- tests/runtime-profile.test.ts --reporter=verbose 2>&1 | tee "$report/tests.log"
else
  npm run test:client -- tests/runtime-profile.test.ts -t "real isolated leaderboard B-tree range probe" --reporter=verbose 2>&1 | tee "$report/tests.log"
fi
# Exit success only if the actual focused probe ran, not merely a skipped test.
if [[ "$mode" == playable-only ]]; then
  grep -Fq "REAL_PLAYABLE_ALPHA_JOURNEY:" "$report/tests.log"
elif [[ "$mode" == ranked-only ]]; then
  grep -Fq "REAL_RANKED_LIFECYCLE:" "$report/tests.log"
else
  grep -Fq "REAL_LEADERBOARD_PROBE:" "$report/tests.log"
fi
if [[ "$mode" == all-smoke ]]; then
  for marker in REAL_MATCHMAKING_RETRY REAL_MATCH_PLACEMENTS REAL_COMPETITIVE_EVIDENCE REAL_RATING_DISABLED; do
    grep -Fq "$marker:" "$report/tests.log" || { echo "Missing runtime evidence marker: $marker"; exit 1; }
  done
fi
test "$sha" = "$(git rev-parse HEAD)"
test -z "$(git status --porcelain --untracked-files=all)"
echo "Verified isolated runtime mode=$mode HEAD=$sha"
