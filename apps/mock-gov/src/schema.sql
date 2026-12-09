CREATE TABLE IF NOT EXISTS households (
  id          text PRIMARY KEY,
  zone_code   text NOT NULL
);
CREATE TABLE IF NOT EXISTS residents (
  id               text PRIMARY KEY,
  resident_number  text NOT NULL UNIQUE,
  pin_hash         text NOT NULL,
  full_name        text NOT NULL,
  birth_date       date NOT NULL,
  household_id     text NOT NULL REFERENCES households(id),
  address_line     text NOT NULL
);
CREATE TABLE IF NOT EXISTS credential_issuances (
  jti         text PRIMARY KEY,
  resident_id text NOT NULL REFERENCES residents(id),
  audience    text NOT NULL,
  issued_at   timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz
);
-- XRPL eligibility credentials this government issued to residents' aid wallets (D-16). Deleted on revocation.
CREATE TABLE IF NOT EXISTS xrpl_credentials (
  jti          text NOT NULL REFERENCES credential_issuances(jti),
  address      text NOT NULL,
  create_hash  text NOT NULL,
  delete_hash  text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  deleted_at   timestamptz,
  PRIMARY KEY (jti, address)
);
-- Damage certificates (罹災証明) per household: the municipality's survey of the dwelling (D-19).
CREATE TABLE IF NOT EXISTS damage_certificates (
  household_id  text PRIMARY KEY REFERENCES households(id),
  level         text NOT NULL CHECK (level IN ('total','large_half','medium_half','half','quasi_half')),
  issued_at     timestamptz NOT NULL DEFAULT now()
);
-- The certificate's credential on each live aid wallet of the household's residents.
CREATE TABLE IF NOT EXISTS xrpl_damage_credentials (
  address       text NOT NULL,
  level         text NOT NULL,
  household_id  text NOT NULL REFERENCES households(id),
  create_hash   text NOT NULL,
  delete_hash   text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  deleted_at    timestamptz,
  PRIMARY KEY (address, level)
);
