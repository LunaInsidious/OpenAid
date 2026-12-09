#!/usr/bin/env bash
# Start/stop the Node services in the background. PIDs and logs live in .local/.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p .local/pids .local/logs

SERVICES=(mock-gov api worker web)
cmd_for() {
  case "$1" in
    mock-gov) echo "pnpm --filter @openaid/mock-gov -s start" ;;
    api)      echo "pnpm --filter @openaid/api -s start" ;;
    worker)   echo "pnpm --filter @openaid/api -s worker" ;;
    web)      echo "pnpm --filter @openaid/web -s dev" ;;
  esac
}
running() { [[ -f ".local/pids/$1" ]] && kill -0 "$(cat ".local/pids/$1")" 2>/dev/null; }

start() {
  for s in "${SERVICES[@]}"; do
    if running "$s"; then echo "$s already running"; continue; fi
    # setsid-like: own process group so stop can kill the whole tree
    set -m
    nohup $(cmd_for "$s") > ".local/logs/$s.log" 2>&1 &
    echo $! > ".local/pids/$s"
    set +m
    echo "started $s (pid $(cat ".local/pids/$s"))"
    if [[ "$s" == "mock-gov" ]]; then sleep 2; fi
  done
}
stop() {
  for s in "${SERVICES[@]}"; do
    if running "$s"; then kill -- -"$(cat ".local/pids/$s")" 2>/dev/null || kill "$(cat ".local/pids/$s")"; echo "stopped $s"; fi
    rm -f ".local/pids/$s"
  done
}
status() { for s in "${SERVICES[@]}"; do running "$s" && echo "$s: running" || echo "$s: stopped"; done; }

"${1:?usage: services.sh start|stop|status}"
