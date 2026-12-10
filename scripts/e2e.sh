#!/usr/bin/env bash
# Runs the E2E suites against a throwaway API + worker, so the demo stack (aid DB, port 8787, its
# XRPL accounts) is never touched. Called by `make test-e2e`, which exports XRPL_NETWORK and AID_DB.
#   - DB:   <AID_DB>_e2e, dropped and re-seeded on every run
#   - API:  port 8797 (worker alongside it); both are stopped when this script exits
#   - XRPL: local  -> own issuer/operator/donors in .local/xrpl-state.e2e.json (own Mock RLUSD)
#           testnet -> the demo accounts (test RLUSD is faucet-limited, so a second set cannot be funded)
# Mock Government is shared: it must already be running (`make up`).
set -euo pipefail
cd "$(dirname "$0")/.."

: "${XRPL_NETWORK:?run via make test-e2e}" "${AID_DB:?run via make test-e2e}"
E2E_DB="${AID_DB}_e2e"
export API_PORT=8797
export AID_DATABASE_URL="postgres://openaid:openaid-local-only@127.0.0.1:55432/${E2E_DB}"
if [[ "$XRPL_NETWORK" == local ]]; then
  export XRPL_STATE_FILE="$PWD/.local/xrpl-state.e2e.json"
else
  export XRPL_STATE_FILE="$PWD/.local/xrpl-state.${XRPL_NETWORK}.json"
  # Two workers on separate DBs would sign for the same accounts and collide on Sequence.
  # Capture first: piping into `grep -q` SIGPIPEs services.sh, which pipefail turns into "no match".
  demo_status="$(./scripts/services.sh status)"
  if grep -qE '^(worker|donor-[a-z]+): running' <<<"$demo_status"; then
    echo "on $XRPL_NETWORK the e2e shares the demo's XRPL accounts; stop the demo worker and donor agents first (./scripts/services.sh stop)" >&2
    exit 1
  fi
fi
MOCKGOV_URL="$(grep '^MOCKGOV_URL=' .env | cut -d= -f2-)"
curl -sf "$MOCKGOV_URL/.well-known/jwks.json" >/dev/null || { echo "Mock Government is not reachable at $MOCKGOV_URL; run make up first" >&2; exit 1; }

PSQL=(docker compose -f infra/compose.yaml exec -T postgres psql -U openaid -d aid -q)
"${PSQL[@]}" -c "DROP DATABASE IF EXISTS ${E2E_DB} WITH (FORCE)" -c "CREATE DATABASE ${E2E_DB}"

# Idempotent. On test networks it also refills XRP the previous runs spent (operator: wallet activations).
(cd packages/xrpl && npx tsx scripts/bootstrap.ts "../../infra/xrpl/${XRPL_NETWORK}.yaml" "$XRPL_STATE_FILE")
pnpm --filter @openaid/api -s migrate
pnpm --filter @openaid/api -s seed

mkdir -p .local/logs
pids=()
cleanup() { for p in "${pids[@]}"; do kill -- -"$p" 2>/dev/null || true; done; }
trap cleanup EXIT
set -m
pnpm --filter @openaid/api -s start > .local/logs/e2e-api.log 2>&1 & pids+=($!)
pnpm --filter @openaid/api -s worker > .local/logs/e2e-worker.log 2>&1 & pids+=($!)
# The demo donors sign their own escrows (D-03): one agent each, with the test key the bootstrap made.
for d in city prefecture nation; do
  DONOR_ORG="org-$d" DONOR_ALIAS="donor_$d" DONOR_STATE_FILE="$XRPL_STATE_FILE" \
    pnpm --filter @openaid/api -s donor-agent > ".local/logs/e2e-donor-$d.log" 2>&1 & pids+=($!)
done
set +m

for _ in $(seq 1 30); do curl -sf "http://localhost:${API_PORT}/health" >/dev/null && break; sleep 1; done
curl -sf "http://localhost:${API_PORT}/health" >/dev/null || { echo "e2e API did not start; see .local/logs/e2e-api.log" >&2; exit 1; }

pnpm --filter @openaid/xrpl exec vitest run test/token-escrow.int.test.ts test/reconnect.int.test.ts
pnpm --filter @openaid/api -s test:e2e
