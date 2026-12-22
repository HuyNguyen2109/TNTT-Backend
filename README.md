# TNTT Backend

Production-grade TypeScript backend: Express 5, PostgreSQL via parameterized
`pg` queries, Redis cache/rate limiting, BullMQ jobs, Zod validation, Pino
structured logging.

## Local setup

```bash
cp .env.example .env
docker compose up -d          # PostgreSQL 16 + Redis 7 with healthchecks
npm install
npm run migrate               # versioned SQL migrations (idempotent)
npm run dev                   # tsx watch src/server.ts
```

### Shared database on talos-cloud-01 (PgBouncer TLS)

The shared database is published through `pgbouncer-public` at
`140.245.100.82:5432`, which requires TLS 1.3 with a verified server
certificate (`client_tls_sslmode = require`). Only the public CA certificate is
needed by clients — do **not** configure `sslcert`/`sslkey` (the server
certificate/private key are server-side only).

Fetch/copy the CA from the PgBouncer cert mount on talos-cloud-01 into
`certs/pgbouncer-ca.crt` (the leaf `certs/pgbouncer-server.crt` is optional
reference only), then use `sslmode=verify-full` with `sslrootcert`. All
certificate and key files (`*.crt`, `*.cer`, `*.der`, `*.pem`, `*.key`,
`*.p12`, `*.pfx`, `*.jks`, `certs/`) are treated as sensitive, are listed in
`.gitignore`, and must never be committed or pushed:

```dotenv
DATABASE_URL=postgresql://tntt:<password>@140.245.100.82:5432/tntt?sslmode=verify-full&sslrootcert=/root/workspace/TNTT-Backend/certs/pgbouncer-ca.crt
```

`pg` reads `sslrootcert` and verifies the `pgbouncer` certificate against the
`PgBouncer Root CA` plus the `140.245.100.82` IP SAN. A new role must also have
its SCRAM verifier added to PgBouncer's `userlist.txt` and PgBouncer reloaded
(`SIGHUP`).

Build and run:

```bash
npm run build
npm start
```

Quality gates:

```bash
npm run typecheck             # tsc --noEmit, strict mode
npm test                      # Vitest unit + Supertest integration tests
```

## API surface

| Method | Path | Description |
| --- | --- | --- |
| GET | `/health` and `/api/v1/health` | PostgreSQL + Redis readiness probe |
| POST | `/api/v1/users/register` | Public registration (creates a `Member`) |
| POST | `/api/v1/users/login` | Validates credentials and returns a JWT |
| POST | `/api/v1/auth/sso/verify` | Verifies an OIDC ID token from the BFF and returns a backend JWT for an existing user |
| GET | `/api/v1/users` | Paginated list (Bearer JWT, cache-aside) |
| GET | `/api/v1/users/me` | Authenticated user's profile (Bearer JWT, cache-aside) |
| GET | `/api/v1/users/:id` | Profile by id (Bearer JWT, cache-aside) |
| PATCH | `/api/v1/users/:id` | Update profile (self or Admin/root; role and `sso_link_verified` changes Admin-only) |
| DELETE | `/api/v1/users/:id` | Delete user (Admin/root only) |

Success responses use `{ success: true, data, meta? }`; errors use
`{ success: false, error: { code, message, details?, requestId? } }`. Cache keys
follow `<APP_NAME>:<domain>:<id>:<sub-resource>` (for example
`tntt:user:42:profile`) and every Redis write carries a TTL.

## SSO / OIDC

The BFF performs the OIDC login with the IdP and forwards the ID token as
`Authorization: Bearer <ID token>` to `POST /api/v1/auth/sso/verify`, plus the
OAuth access token in the optional `X-OIDC-Access-Token` header. The backend
verifies the ID token and only signs a backend JWT for an already provisioned
user (no auto-provisioning; there is no username fallback).

When the ID token carries no verified `email` claim (Zitadel's default when
"User Info inside ID Token" is disabled), the backend calls the discovered
`userinfo_endpoint` with the access token, requires the returned `sub` to
equal the ID token `sub` and `email_verified === true`, then resolves/link the
account by that email. The BFF never stores the access token in its session.

Account resolution is bound to the immutable OIDC `sub`:

- Returning identities are matched by `users.sso_subject = sub` regardless of
  `sso_link_verified`, even if the token's email is missing, unverified, or has
  changed.
- On first login, an existing account can only be linked via a verified email
  (`email_verified === true`) when the account is eligible for SSO linking
  (`users.sso_link_verified = true`). The account's `sso_subject` is bound
  atomically; binding does not change `updated_at`.
- Accounts already bound to a different subject return
  `403 SSO_IDENTITY_CONFLICT`; rebinding is never performed. The conditional
  `UPDATE` re-checks `sso_link_verified = true` and the verified email to
  prevent a time-of-check/time-of-use race.
- Changing a user's email through `PATCH /api/v1/users/:id` resets
  `sso_link_verified` to `false` (unless an Admin/root explicitly sends
  `sso_link_verified: true` in the same request), so a self-service email
  change cannot be used to hijack a future SSO identity.
- Unknown subjects, accounts without a verified email match, and ineligible
  accounts return `403 USER_NOT_FOUND`.

`users.sso_subject` is added by migration `0002_sso_identity.sql` and is never
included in public `User` responses. Migration 0002 also adds unique partial
indexes on `sso_subject` and `LOWER(email)`; clean duplicate emails before
applying it to an existing database. Duplicate email conflicts return
`409 EMAIL_TAKEN`; duplicate usernames return `409 USERNAME_TAKEN`.

`users.sso_link_verified` is added by migration `0003_sso_link_eligibility.sql`
to prevent pre-hijacking via unverified self-registered emails. Existing
accounts are grandfathered as `true` at migration time. New public
registrations default to `false` and cannot be used for first-time SSO linking
until an Admin/root verifies the account with
`PATCH /api/v1/users/:id { "sso_link_verified": true }`; unverified
public-registration accounts receive `403 USER_NOT_FOUND` on first SSO login
and are never auto-bound.

`sso_subject` bindings are stored globally for the single configured
`OIDC_ISSUER_URL`. Changing the issuer or realm requires clearing
`users.sso_subject` values (or migrating them to the new issuer's subjects),
because old bindings are not valid for the new issuer.

`OIDC_ISSUER_URL` is the discovery base (`<issuer>/.well-known/openid-configuration`,
`http`/`https`). With discovery enabled (the default), the issuer returned by
the discovery document is authoritative and used for exact `iss` validation;
a trailing slash difference between the configured URL and the discovered
issuer is tolerated (for example Zitadel publishes `https://idp.example.com`
while a config may use `https://idp.example.com/`). If `OIDC_JWKS_URI` is set,
discovery is skipped for JWKS/ID-token verification and `OIDC_ISSUER_URL` must
match the token `iss` exactly; the userinfo fallback (when the ID token has no
verified email) still requires discovery to locate `userinfo_endpoint`.
The SSO verify rate limiter (`sso-verify` scope) keys by request IP, which is
the BFF IP behind the BFF proxy; tune `RATE_LIMIT_MAX` if the shared BFF bucket
needs a higher limit.

| Variable | Required | Description |
| --- | --- | --- |
| `OIDC_ISSUER_URL` | yes | Discovery base / expected issuer (`http`/`https`); discovery uses `<issuer>/.well-known/openid-configuration` and its `issuer` is used for `iss` validation (userinfo fallback also uses discovery) |
| `OIDC_CLIENT_ID` | yes | Expected `aud` value |
| `OIDC_JWKS_URI` | no | Explicit `http`/`https` JWKS URL; skips discovery for token verification only when set (then `OIDC_ISSUER_URL` is the exact expected `iss`; userinfo fallback still needs discovery) |
