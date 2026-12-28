# Hotbox

Hotbox is a last-mile logistics platform for Nigeria. It combines NDAPS-style
alphanumeric postcodes, a network of hubs and dropzones, shipment tracking,
custody transfers, rider dispatch, enterprise KYC, and wallet payments.

> **Status:** Phase 0 (security) is complete and verified. Phase 1 (delivery
> process) is in progress. Phase 2 (architecture and operations) is planned.
> See `fix-plan.md` for the full roadmap and open decisions.

## Architecture

| Layer | Technology | Location |
|---|---|---|
| Backend API | Node.js, Express, PostgreSQL (`pg`) | `backend/` |
| Frontend | React, Vite, Tailwind CSS, Leaflet | `frontend/` |
| Mobile | React Native, Expo | `mobile/` |
| Database | Supabase PostgreSQL | `supabase/` (schema and migrations) |

The browser uses a 30-minute HttpOnly, SameSite=Lax session cookie. Production
sets Secure and uses the __Host- prefix. Web requests go through
`frontend/src/lib/api.js` with the X-Hotbox-Client header. Use a same-origin
deployment with HTTPS. Native clients continue to use bearer tokens.

### Postcode standard

Hotbox uses Nigeria's National Digital Alphanumeric Postcode (NDAPS) format,
for example `FC-01-A03-FK-01`. Legacy six-digit numeric codes are deprecated
across models, UI placeholders, tests, and documentation.

## Repository layout

```
backend/            Express API, services, middleware, tests
frontend/           React/Vite single-page app
mobile/             Expo app (Phase 2)
supabase/           Schema and SQL migrations
.github/workflows/  CI pipeline
docker-compose.yml  Local container orchestration
```

## Prerequisites

- Node.js 24 LTS (backend and frontend)
- npm 10 or newer
- A Supabase PostgreSQL database URL
- Docker and Docker Compose (only for containerised runs)

## Backend setup

```bash
cd backend
cp .env.example .env
# Fill in DATABASE_URL, JWT_SECRET, CORS_ORIGINS, and payment keys.
chmod 600 .env
npm install
npm start
```

The API listens on `PORT` (default `5000`). Health check:

```bash
curl http://localhost:5000/api/health
```

## Frontend setup

```bash
cd frontend
npm install
npm run dev      # http://localhost:3000, proxies /api to localhost:5000
npm run build    # production bundle in dist/
```

## Environment variables

Copy `backend/.env.example` to `backend/.env`. Never commit `.env`.

| Variable | Required | Purpose |
|---|---|---|
| `PORT` | No | API port (default `5000`) |
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `DATABASE_URL` | Yes | Supabase PostgreSQL connection string |
| `DATABASE_CA_CERT` | No | Path to a custom CA certificate |
| `JWT_SECRET` | Yes | Token signing key; generate with `openssl rand -hex 48` |
| `CORS_ORIGINS` | No | Additional trusted HTTPS origins, comma-separated. Defaults to same origin. |
| `APP_BASE_URL` | Outside Render | Canonical web origin for checkout and reset links. Defaults to `RENDER_EXTERNAL_URL`. |
| `ALLOW_HEADER_AUTH` | No | Development only; never `true` in production |
| `PAYSTACK_SECRET_KEY` | Payments | Verifies wallet top-ups |
| `POSTCODE_API_KEY` / `NIPOST_API_KEY` | No | NIPOST postcode lookup |
| `SMTP_*`, `GMAIL_*`, `RESEND_API_KEY` | No | Email delivery |
| `TERMII_*`, `TWILIO_*` | No | SMS and WhatsApp delivery |

Frontend (`frontend/.env.example`):

| Variable | Required | Purpose |
|---|---|---|
| `VITE_API_BASE` | No | Absolute API base URL. When unset, the frontend calls same-origin `/api` paths and the dev proxy or production nginx forwards them to the backend. |

## Release checks

Run these commands from the repository root with Node 24.

```sh
(cd frontend && npm ci && npm run lint && npm test && npm run build)
(cd backend && npm ci && npm test)
```

For `cd backend && npm run test:recovery`, set DATABASE_URL to a disposable
empty PostgreSQL database on localhost. This creates a test storage schema,
applies migrations, exercises the legacy upgrade and mocks Paystack.
Use a new database each run. Never point this test at Supabase.
The recovery suite enforces 80% aggregate line coverage across migration,
money, wallet, purchase and profile code. In backend, run `npm run test:coverage`
to enforce 80% each for lines, branches and functions across loaded source
files. The unit suite uses local HTTP requests with test doubles for storage,
database queries and external providers. The integration suite uses a
disposable PostgreSQL database, including concurrent contact verification.

In frontend, `npm run test:coverage` produces a separate V8 report in
`coverage/`. CI enforces 80% aggregate line and statement coverage and
uploads the report for seven days. Branch and function coverage are reported
separately. The browser tests use jsdom and simulated API responses. They do
not send live payments, messages or parcel requests.

## Database rollout

1. Back up the database and rehearse on a staging copy with Supabase Storage.
   Set DATABASE_URL and, if needed, DATABASE_CA_CERT for the trusted root.
2. On a fresh Supabase database run `cd backend && npm run migrate`. The
   runner uses a sample-free bootstrap and ordered, checksummed migrations.
   Do not apply the demo schema snapshot to an existing database.
3. For an existing installation without a migration ledger, verify which
   consecutive migrations are already present. Only if versions 1–20 are
   confirmed, use `npm run migrate -- --baseline=20` once. For a verified
   version 19 installation use 19 instead. The runner converts legacy
   roles before enforcing the replacement constraint in step 20.
4. Apply migration 22 before deploying the contact verification routes.
   Check that the backend can write verification_codes with row security
   enabled. Configure and test email and SMS delivery in staging. Only local
   development can show a fallback code if delivery fails.
5. Run migrate again and verify no new entries. Check payment_intents exists.
   Finish reconciling outstanding pre-upgrade checkouts before switching
   traffic. Never infer a missing intent's owner from the payment email.
6. Rehearse a checkout with test keys and a signed test webhook in staging.
   Confirm one wallet credit and one purchase, including after a reload.
   A credited receipt can be resumed by reference without a new top-up.
   Enable live traffic only after checking the receipt and wallet ledger.

## Docker

```bash
cp backend/.env.example backend/.env   # configure first
docker compose up --build
```

- API: http://localhost:5000
- Frontend: http://localhost:8080

The frontend container proxies `/api` to the backend service. Both images use
multi-stage builds and run as non-root where the base image allows it.

## Deployment

Recommended production setup:

1. Set `NODE_ENV=production`, a strong `JWT_SECRET` and the canonical HTTPS origin.
   Configure `CORS_ORIGINS` only when additional trusted origins are required.
2. Serve the frontend static build behind a CDN or reverse proxy.
3. Run the backend behind a reverse proxy with TLS and HTTP/2.
4. Point `DATABASE_URL` at the Supabase pooler and keep the bundled CA in place.
5. Set `PAYSTACK_SECRET_KEY` before enabling wallet top-ups.

### Render

The repository ships a Render Blueprint (`render.yaml`) that deploys the API
and the built frontend as a single web service:

1. Open <https://dashboard.render.com/blueprints> and connect this repository.
2. Render reads `render.yaml` and prompts for `DATABASE_URL` (the Supabase
   PostgreSQL connection string). `JWT_SECRET` is generated automatically.
3. Check the service URL and Paystack callback, then test `/api/health` and `/api/ready`.
   Verify a frontend-only staging change triggers a build and confirm Node 24 in the logs.

The build installs both packages and runs `vite build`; the start command runs
the API, which serves `frontend/dist` when it is present. Free-plan services
sleep after inactivity, so the first request can take a few seconds; upgrade to
a paid plan if the free build runs out of memory.

Phase 2 adds RLS review, pagination, backup runbooks, and mobile API
configuration.

## Observability

- The backend emits structured JSON logs (one object per line) with `timestamp`,
  `level`, `message`, and request context (`method`, `route`, `requestId`, `statusCode`,
  `durationMs`, `ip`).
- `GET /api/health` is the liveness probe; `GET /api/ready` is the readiness
  probe and returns `503` when the database is unreachable.
- Authentication and authorization failures are logged at `warn` level with the
  caller IP and path, so they can be alerted on from any log aggregator.
- Point an uptime monitor (for example UptimeRobot or Better Stack) at
  `https://<host>/api/ready`.

## Database operations

Connection model (service role vs. RLS), pagination conventions, audit
triggers, and the migration/backup/restore runbooks are documented in
[`docs/database-operations.md`](docs/database-operations.md).

## Security

- `.env` is gitignored. Rotate any credential that has ever been committed or
  shared.
- Authentication uses JWTs; the `x-user-id` bypass is disabled outside test.
- Wallet credits require a verified gateway reference and are idempotent.
- CI scans the repository for secrets with Gitleaks.

## License

MIT. See `LICENSE`.
