-- Link accounts to verified OIDC subjects.
-- Note: duplicate emails must be cleaned before applying the unique email index.
ALTER TABLE users ADD COLUMN sso_subject TEXT;
CREATE UNIQUE INDEX users_sso_subject_unique_idx ON users (sso_subject) WHERE sso_subject IS NOT NULL;
CREATE UNIQUE INDEX users_email_lower_unique_idx ON users (LOWER(email)) WHERE email IS NOT NULL;
