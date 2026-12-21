-- Rollback for 0003_sso_link_eligibility.sql.
ALTER TABLE users DROP COLUMN IF EXISTS sso_link_verified;
