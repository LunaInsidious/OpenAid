-- The resident DB belongs to the Mock Government and is a separate database with its own role,
-- so the Aid API cannot read residents directly.
CREATE ROLE mockgov LOGIN PASSWORD 'mockgov-local-only';
CREATE DATABASE resident OWNER mockgov;
REVOKE CONNECT ON DATABASE resident FROM PUBLIC;
-- Separate aid DB per XRPL network so local and Testnet data never mix.
CREATE DATABASE aid_testnet OWNER openaid;
