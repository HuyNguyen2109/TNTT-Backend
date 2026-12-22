-- Rollback for 0002_sso_identity.sql.
DROP INDEX IF EXISTS users_email_lower_unique_idx;
DROP INDEX IF EXISTS users_sso_subject_unique_idx;
ALTER TABLE users DROP COLUMN IF EXISTS sso_subject;
