#!/usr/bin/env bash
# Entrypoint of the app container: converge the ledger and DBs, then run every OpenAid process.
# Exits (and so stops the container) as soon as any process dies.
set -euo pipefail
cd /app

until node -e "require('net').connect(6006,'127.0.0.1').on('connect',()=>process.exit(0)).on('error',()=>process.exit(1))"; do
  echo "waiting for xrpld on :6006"; sleep 1
done

pids=()
run() { "$@" & pids+=($!); }

# Standalone xrpld closes a ledger only when asked; the clock must run before bootstrap submits anything.
run pnpm --filter @openaid/xrpl -s exec tsx scripts/ledger-clock.ts ws://localhost:6006 1000
(cd packages/xrpl && npx tsx scripts/bootstrap.ts ../../infra/xrpl/local.yaml ../../.local/xrpl-state.local.json)
pnpm --filter @openaid/mock-gov -s migrate
pnpm --filter @openaid/api -s migrate
pnpm --filter @openaid/api -s seed

run pnpm --filter @openaid/mock-gov -s start
sleep 2 # the API fetches the Mock Government's JWKS
run pnpm --filter @openaid/api -s start
run pnpm --filter @openaid/api -s worker
# JMA flood forecasts (D-20): the live feed when the container can reach JMA; otherwise it logs and retries.
run pnpm --filter @openaid/api -s jma-watch
# Each demo donor signs its own escrows with its own agent (D-03); the API and worker hold no donor key.
for d in city prefecture nation; do
  run env DONOR_ORG="org-$d" DONOR_ALIAS="donor_$d" DONOR_STATE_FILE=/app/.local/xrpl-state.local.json pnpm --filter @openaid/api -s donor-agent
done
run pnpm --filter @openaid/web -s exec vite preview --port 5173 --strictPort --host 0.0.0.0

echo "OpenAid is up: http://localhost:5173"
wait -n "${pids[@]}"
echo "a process exited; stopping" >&2
exit 1
