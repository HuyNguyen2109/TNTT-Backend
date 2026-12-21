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
| GET | `/api/v1/users` | Paginated list (Bearer JWT, cache-aside) |
| GET | `/api/v1/users/:id` | Profile by id (Bearer JWT, cache-aside) |
| PATCH | `/api/v1/users/:id` | Update profile (self or Admin/root; role changes Admin-only) |
| DELETE | `/api/v1/users/:id` | Delete user (Admin/root only) |

Success responses use `{ success: true, data, meta? }`; errors use
`{ success: false, error: { code, message, details?, requestId? } }`. Cache keys
follow `<APP_NAME>:<domain>:<id>:<sub-resource>` (for example
`tntt:user:42:profile`) and every Redis write carries a TTL.
