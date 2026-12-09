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
