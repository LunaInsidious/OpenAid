-- Aid DB. XRPL-derived columns (tx hashes, escrow sequence) are a projection; the ledger is authoritative.

CREATE TABLE IF NOT EXISTS organizations (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  roles         text[] NOT NULL,                       -- donor | coordinator | verifier | auditor
  xrpl_alias    text UNIQUE,                           -- key in the XRPL state file (donors only)
  xrpl_address  text UNIQUE
);

CREATE TABLE IF NOT EXISTS disasters (
  id           text PRIMARY KEY,
  name         text NOT NULL,
  kind         text NOT NULL,
  region       text NOT NULL,
  occurred_at  timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS zones (
  disaster_id  text NOT NULL REFERENCES disasters(id),
  code         text NOT NULL,                          -- stable area code, shared across disasters (re-hit detection)
  name         text NOT NULL,
  PRIMARY KEY (disaster_id, code)
);

-- Raw multi-source observations per zone. Synthetic in the prototype; source/provenance recorded.
CREATE TABLE IF NOT EXISTS zone_observations (
  id           bigserial PRIMARY KEY,
  disaster_id  text NOT NULL,
  zone_code    text NOT NULL,
  source       text NOT NULL,                          -- e.g. river_gauge, rainfall, sar_satellite, inundation_model, field_reports
  observed_at  timestamptz NOT NULL,
  payload      jsonb NOT NULL,
  provenance   text NOT NULL,
  FOREIGN KEY (disaster_id, zone_code) REFERENCES zones(disaster_id, code)
);

-- Append-only: a re-assessment inserts a new row; the latest row per zone is current.
CREATE TABLE IF NOT EXISTS damage_assessments (
  id             bigserial PRIMARY KEY,
  disaster_id    text NOT NULL,
  zone_code      text NOT NULL,
  score          numeric(4,3) NOT NULL CHECK (score >= 0 AND score <= 1),
  severity       text NOT NULL,
  confidence     numeric(4,3) NOT NULL,
  model_version  text NOT NULL,
  inputs         jsonb NOT NULL,                       -- observation ids + feature values used
  explanation    jsonb NOT NULL,                       -- per-feature contributions
  assessed_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (disaster_id, zone_code) REFERENCES zones(disaster_id, code)
);

CREATE TABLE IF NOT EXISTS programmes (
  id             text PRIMARY KEY,
  disaster_id    text NOT NULL REFERENCES disasters(id),
  name           text NOT NULL,
  household_cap  numeric(20,6) NOT NULL CHECK (household_cap > 0),   -- across all donors of the programme
  opens_at       timestamptz NOT NULL,
  closes_at      timestamptz NOT NULL
);

-- One donor's money and rules inside a programme. Funds never mix across contributions.
CREATE TABLE IF NOT EXISTS contributions (
  id              text PRIMARY KEY,
  programme_id    text NOT NULL REFERENCES programmes(id),
  donor_org_id    text NOT NULL REFERENCES organizations(id),
  budget          numeric(20,6) NOT NULL CHECK (budget >= 0),
  policy_version  int NOT NULL,
  priority        int NOT NULL,                        -- order in which donors fill the household cap
  UNIQUE (programme_id, donor_org_id)
);

CREATE TABLE IF NOT EXISTS policy_versions (
  contribution_id  text NOT NULL REFERENCES contributions(id),
  version          int NOT NULL,
  policy           jsonb NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (contribution_id, version)
);

CREATE TABLE IF NOT EXISTS beneficiaries (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subject             text NOT NULL UNIQUE,            -- pairwise pseudonym from the credential issuer
  household_ref       text NOT NULL,                   -- pairwise pseudonym; never written to XRPL
  zone_code           text NOT NULL,
  attributes          jsonb NOT NULL,                  -- minimal verified claims
  credential_jti      text NOT NULL,
  credential_expires  timestamptz NOT NULL,
  wallet_address      text UNIQUE,
  wallet_verified_at  timestamptz,
  wallet_activated_at timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token           text PRIMARY KEY,
  beneficiary_id  uuid NOT NULL REFERENCES beneficiaries(id),
  expires_at      timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS wallet_challenges (
  nonce           text PRIMARY KEY,
  beneficiary_id  uuid NOT NULL REFERENCES beneficiaries(id),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz
);

-- Running total per household per programme; row lock serialises concurrent applications.
CREATE TABLE IF NOT EXISTS household_grants (
  programme_id   text NOT NULL REFERENCES programmes(id),
  household_ref  text NOT NULL,
  committed      numeric(20,6) NOT NULL DEFAULT 0 CHECK (committed >= 0),
  PRIMARY KEY (programme_id, household_ref)
);

-- reserved -> locking -> locked -> disbursing -> disbursed
--                     \-> failed                  locked -> expired -> reverting -> reverted
CREATE TABLE IF NOT EXISTS allocations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  programme_id          text NOT NULL REFERENCES programmes(id),
  contribution_id       text NOT NULL REFERENCES contributions(id),
  beneficiary_id        uuid NOT NULL REFERENCES beneficiaries(id),
  household_ref         text NOT NULL,
  amount                numeric(20,6) NOT NULL CHECK (amount > 0),
  state                 text NOT NULL CHECK (state IN ('reserved','locking','locked','disbursing','disbursed','failed','expired','reverting','reverted')),
  policy_version        int NOT NULL,
  damage_assessment_id  bigint REFERENCES damage_assessments(id),
  decision              jsonb NOT NULL,                -- eligibility + amount breakdown
  destination           text NOT NULL,
  escrow_owner          text NOT NULL,
  escrow_sequence       int,
  condition             text NOT NULL,
  fulfillment           text NOT NULL,                 -- secret until EscrowFinish; never exposed via API
  claim_deadline        timestamptz NOT NULL,          -- = Escrow CancelAfter
  create_tx_hash        text,
  finish_tx_hash        text,
  cancel_tx_hash        text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
-- One live grant per household per donor contribution. Reverted/failed ones free the slot.
CREATE UNIQUE INDEX IF NOT EXISTS allocations_one_live_per_household
  ON allocations (contribution_id, household_ref) WHERE state NOT IN ('failed','reverted');

-- Outbox of XRPL writes. Only the worker processes it. The signed blob is stored before submission.
CREATE TABLE IF NOT EXISTS xrpl_jobs (
  id                    bigserial PRIMARY KEY,
  allocation_id         uuid REFERENCES allocations(id),
  beneficiary_id        uuid REFERENCES beneficiaries(id),
  kind                  text NOT NULL CHECK (kind IN ('escrow_create','escrow_finish','escrow_cancel','activate_wallet')),
  status                text NOT NULL CHECK (status IN ('queued','submitted','succeeded','failed')),
  signer                text NOT NULL,                 -- alias in XRPL state file
  tx_hash               text,
  tx_blob               text,
  sequence              int,
  last_ledger_sequence  int,
  result_code           text,
  ledger_index          int,
  attempts              int NOT NULL DEFAULT 0,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS xrpl_jobs_one_open_per_allocation
  ON xrpl_jobs (allocation_id, kind) WHERE status IN ('queued','submitted');
-- allocation_id is NULL for wallet activation, so it needs its own guard against double funding.
CREATE UNIQUE INDEX IF NOT EXISTS xrpl_jobs_one_activation_per_beneficiary
  ON xrpl_jobs (beneficiary_id) WHERE kind = 'activate_wallet';

CREATE TABLE IF NOT EXISTS audit_logs (
  id       bigserial PRIMARY KEY,
  at       timestamptz NOT NULL DEFAULT now(),
  actor    text NOT NULL,
  action   text NOT NULL,
  subject  text,
  data     jsonb NOT NULL DEFAULT '{}'
);

-- ---------- Donor registration and individual gifts ----------

-- xrpl_ready_at: the donor's account is funded and its trust line set (signed by the donor itself).
ALTER TABLE organizations ADD COLUMN IF NOT EXISTS xrpl_ready_at timestamptz;

ALTER TABLE xrpl_jobs ADD COLUMN IF NOT EXISTS org_id text REFERENCES organizations(id);
ALTER TABLE xrpl_jobs ADD COLUMN IF NOT EXISTS destination text;   -- test_funds only
ALTER TABLE xrpl_jobs ADD COLUMN IF NOT EXISTS amount jsonb;        -- test_funds only: XRPL Amount (drops or token)
ALTER TABLE xrpl_jobs DROP CONSTRAINT IF EXISTS xrpl_jobs_kind_check;
-- issue_credential: the operator used to issue eligibility credentials; the Mock Government does now (D-16).
DELETE FROM xrpl_jobs WHERE kind = 'issue_credential';
ALTER TABLE xrpl_jobs ADD CONSTRAINT xrpl_jobs_kind_check CHECK (kind IN
  ('escrow_create','escrow_finish','escrow_cancel','activate_wallet','activate_donor','donor_trust_set','test_funds'));
CREATE UNIQUE INDEX IF NOT EXISTS xrpl_jobs_one_setup_step_per_org
  ON xrpl_jobs (org_id, kind) WHERE kind IN ('activate_donor','donor_trust_set');
-- Local test faucet: each address gets XRP once (operator) and tokens once (issuer).
CREATE UNIQUE INDEX IF NOT EXISTS xrpl_jobs_one_test_funding_per_address
  ON xrpl_jobs (destination, signer) WHERE kind = 'test_funds';

-- An individual's gift to a donor organisation, earmarked for one of its contributions. Recorded only from a
-- validated Payment found on the ledger (tx_hash is the proof); its delivered amount is added to the budget.
CREATE TABLE IF NOT EXISTS gifts (
  tx_hash          text PRIMARY KEY,
  contribution_id  text NOT NULL REFERENCES contributions(id),
  giver_address    text NOT NULL,                      -- the individual's wallet: pseudonymous, already public
  amount           numeric(20,6) NOT NULL CHECK (amount > 0),
  ledger_index     int NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS gifts_by_giver ON gifts (giver_address);

-- Eligibility credentials are issued by the Mock Government and read from the ledger (D-16); nothing kept here.
ALTER TABLE beneficiaries DROP COLUMN IF EXISTS xrpl_credential_issued_at;
ALTER TABLE beneficiaries DROP COLUMN IF EXISTS xrpl_credential_tx_hash;
DROP INDEX IF EXISTS xrpl_jobs_one_credential_per_beneficiary;

-- Donor-held keys (D-03). The platform never stores a donor's key. A donor's transaction waits as a signing
-- request (unsigned_tx) until the donor returns the signed blob ('signed'; the worker then submits it) or
-- declines it ('declined'; the worker fails it and releases the reservation).
ALTER TABLE organizations DROP COLUMN IF EXISTS xrpl_seed;
ALTER TABLE xrpl_jobs ADD COLUMN IF NOT EXISTS unsigned_tx jsonb;
ALTER TABLE xrpl_jobs ADD COLUMN IF NOT EXISTS awaiting_since timestamptz;
ALTER TABLE xrpl_jobs DROP CONSTRAINT IF EXISTS xrpl_jobs_status_check;
ALTER TABLE xrpl_jobs ADD CONSTRAINT xrpl_jobs_status_check CHECK (status IN
  ('queued','awaiting_signature','signed','declined','submitted','succeeded','failed'));
DROP INDEX IF EXISTS xrpl_jobs_one_open_per_allocation;
CREATE UNIQUE INDEX IF NOT EXISTS xrpl_jobs_one_open_per_allocation
  ON xrpl_jobs (allocation_id, kind) WHERE status IN ('queued','awaiting_signature','signed','submitted');

-- A donor's standing pledge, made before a disaster: when a programme opens, the donor joins it at once with
-- this budget and policy (the same checks as joining by hand, ledger balance included). One active pledge per donor.
CREATE TABLE IF NOT EXISTS pledges (
  id            text PRIMARY KEY,
  donor_org_id  text NOT NULL REFERENCES organizations(id),
  budget        numeric(20,6) NOT NULL CHECK (budget >= 0),
  policy        jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS pledges_one_active_per_donor ON pledges (donor_org_id) WHERE cancelled_at IS NULL;
ALTER TABLE contributions ADD COLUMN IF NOT EXISTS pledge_id text REFERENCES pledges(id);

-- JMA 指定河川洪水予報 picked up from the feed by jma-watch (D-20) for a river linked to a city zone, at 警戒レベル 3
-- or above. Shown to the coordinator until a disaster is registered from it (disaster_id) or it is dismissed.
CREATE TABLE IF NOT EXISTS flood_alerts (
  id            bigserial PRIMARY KEY,
  area_code     text NOT NULL,
  area_name     text NOT NULL,
  zone_codes    text[] NOT NULL,
  level         int NOT NULL,
  kind_name     text NOT NULL,
  reported_at   timestamptz NOT NULL,
  file          text NOT NULL,
  sha256        text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  disaster_id   text REFERENCES disasters(id),
  dismissed_at  timestamptz,
  UNIQUE (sha256, area_code)
);
