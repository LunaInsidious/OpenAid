# OpenAid local development. Everything runs locally: Postgres (compose), rippled (xrpl-up), Node services.
SHELL := /bin/bash
# NETWORK=local (default, xrpl-up sandbox) or NETWORK=testnet (public Testnet, faucet-funded, own mock issuer).
NETWORK ?= local
ifeq ($(NETWORK),local)
AID_DB := aid
else ifeq ($(NETWORK),testnet)
AID_DB := aid_testnet
else
$(error NETWORK must be local or testnet)
endif
XRPL_STATE := .local/xrpl-state.$(NETWORK).json
# Exported values take precedence over .env (node --env-file keeps existing environment variables).
export XRPL_NETWORK := $(NETWORK)
export XRPL_STATE_FILE := $(CURDIR)/$(XRPL_STATE)
export AID_DATABASE_URL := postgres://openaid:openaid-local-only@127.0.0.1:55432/$(AID_DB)
PSQL := docker compose -f infra/compose.yaml exec -T postgres psql -U openaid

.PHONY: setup up bootstrap seed dev-up test test-e2e logs status down reset

setup:            ## install deps, create .env
	pnpm install
	@test -f .env || cp .env.example .env
	@mkdir -p .local

up:               ## start Postgres (+ local XRPL when NETWORK=local), bootstrap, seed, (re)start all services
	docker compose -f infra/compose.yaml up -d --wait
	@$(PSQL) -d aid -tAc "SELECT 1 FROM pg_database WHERE datname='$(AID_DB)'" | grep -q 1 || $(PSQL) -d aid -qc 'CREATE DATABASE $(AID_DB)'
	@if [ "$(NETWORK)" = local ]; then xrpl-up status >/dev/null 2>&1 || xrpl-up start --accounts 0; fi
	$(MAKE) bootstrap seed
	./scripts/services.sh stop
	./scripts/services.sh start
	@echo "[$(NETWORK)] web: http://localhost:5173   api: http://localhost:8787   mock-gov: http://localhost:8788"

bootstrap:        ## converge XRPL accounts/issuer/trust lines to infra/xrpl/$(NETWORK).yaml (idempotent)
	cd packages/xrpl && npx tsx scripts/bootstrap.ts ../../infra/xrpl/$(NETWORK).yaml ../../$(XRPL_STATE)

seed:             ## schemas + synthetic residents + demo disaster/programme (idempotent)
	pnpm --filter @openaid/mock-gov -s migrate
	pnpm --filter @openaid/api -s migrate
	pnpm --filter @openaid/api -s seed

test:             ## unit tests (no network)
	pnpm --filter @openaid/api -s test
	pnpm --filter @openaid/xrpl exec vitest run test/conditions.test.ts test/signing.test.ts

test-e2e:         ## token-escrow PoC + full scenario on a throwaway API/worker/DB (demo stack untouched; see scripts/e2e.sh)
	AID_DB=$(AID_DB) ./scripts/e2e.sh

logs:             ## tail service logs
	tail -n 50 -f .local/logs/*.log

status:
	@./scripts/services.sh status
	@xrpl-up status 2>/dev/null | grep -E "Mode|Ledger:|Faucet" || echo "xrpl: stopped"
	@docker compose -f infra/compose.yaml ps --format '{{.Service}}: {{.Status}}'

down:             ## stop everything (data kept)
	./scripts/services.sh stop
	docker compose -f infra/compose.yaml down
	-xrpl-up stop

reset:            ## wipe ALL local dev data: DBs, local ledger, local XRPL state. Testnet accounts (state file) are kept.
	./scripts/services.sh stop
	docker compose -f infra/compose.yaml down -v
	xrpl-up reset
	rm -f .local/xrpl-state.local.json .local/mockgov-signing-key.json .local/mockgov-pseudonym-secret
