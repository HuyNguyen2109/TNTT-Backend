-- Gate first-time SSO email linking to provisioned/verified accounts.
-- Existing accounts are grandfathered as trusted at migration time; new
-- public registrations default to false and require Admin/root verification.
ALTER TABLE users ADD COLUMN sso_link_verified BOOLEAN NOT NULL DEFAULT false;
UPDATE users SET sso_link_verified = true;
