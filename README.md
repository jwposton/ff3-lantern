# FF3 Lantern

Self-hosted companion for [Firefly III](https://www.firefly-iii.org/) — reports, categorization, and bill planning. Pick a date range and explore spending trends, Sankey flows, month-over-month variance, and transaction drilldowns.

Release notes: [CHANGELOG.md](CHANGELOG.md)

## Prerequisites

- [Docker](https://docs.docker.com/get-docker/) and Docker Compose v2
- A running Firefly III instance with API access
- Optional: [jq](https://jqlang.github.io/jq/) for JSON checks in `scripts/verify-foundation.sh` (falls back to `python3`)

## Ports (host)

| Service  | Host port | Container | Notes |
|----------|-----------|-----------|-------|
| Backend  | 18001     | 8000      | Direct API access (optional; CORS-restricted) |
| Frontend | 5174      | 80        | Production nginx static SPA + `/api` proxy |

## Configuration

Copy `.env.example` to `.env` and fill in values. **Never commit `.env`** — the Firefly token stays server-side only.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `FIREFLY_BASE_URL` | Yes | — | Base URL of your Firefly III instance (trailing slash optional) |
| `FIREFLY_API_TOKEN` | Yes | — | Personal access token from Firefly III (see below) |
| `CORS_ALLOWED_ORIGINS` | No | localhost dev fallback | Comma-separated browser origins allowed to call the API directly on `:18001` |
| `GITHUB_OWNER` | No | `jwposton` | GitHub org/user for ghcr.io image pulls |
| `FF3LANTERN_TAG` | No | `latest` | Image tag when pulling pre-built images from ghcr.io |
| `FF3LANTERN_DATA_PATH` | No | `./data` | Host directory bind-mounted for the SQLite sidecar (`ff3lantern.db` at `{path}/ff3lantern.db`) |
| `PUID` / `PGID` | No | `1000` / `1000` | UID/GID the backend container runs as; sidecar files are created with this ownership |
| `FIREFLY_REFERENCE_CACHE_TTL_SECONDS` | No | `7200` (2h) | In-process cache TTL for Firefly accounts, categories, and budgets |

The backend image sets `FF3LANTERN_DATA_DIR=/data` internally; compose only configures the host bind mount via `FF3LANTERN_DATA_PATH`.

### Firefly personal access token

1. Sign in to Firefly III as a user with access to the data you want to analyze.
2. Open **Profile** (top-right) → **OAuth** → **Personal access tokens**.
3. Create a token with a descriptive name (e.g. `ff3-lantern`).
4. Copy the token immediately — Firefly shows it only once.
5. Paste into `.env` as `FIREFLY_API_TOKEN`.

Set `FIREFLY_BASE_URL` to your Firefly instance URL, e.g. `https://firefly.example.com`.

**Production deep links:** Sankey and transaction links use `firefly_base_url` returned by the API at runtime from `FIREFLY_BASE_URL`. No frontend build-time `VITE_FIREFLY_BASE_URL` is required in production.

### Automation environment variables

Used by AI categorization and loan split features (v1.1+). See [Automations](#automations) below.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `OPENROUTER_API_KEY` | No | — | OpenRouter API key for AI suggest; when empty, queue is read-only |
| `OPENROUTER_MODEL` | No | `openai/gpt-4o-mini` | Model id sent to OpenRouter for categorization |
| `FF3LANTERN_RULE_GROUP` | No | `FF3 Lantern AI` | Firefly rule group for user-approved AI rules (created automatically if missing) |
| `FF3LANTERN_AI_TAG` | No | `ai-categorized` | Tag applied on direct apply and AI-created rules |
| `FF3LANTERN_CATEGORIZE_IGNORE_TAG` | No | `categorize-ignore` | Tag applied when you **Ignore** a transaction on the Categorize page (excludes it from the queue) |
| `FF3LANTERN_LOAN_SPLITS_SINCE` | No | — | Forward-only start date for loan split queue (`YYYY-MM-DD`) |
| `FF3LANTERN_LOAN_TAG` | No | `loan-split` | Tag applied after loan split apply |

## Authentication

Auth mode is `none` (the default), `local`, or `oidc`. Settings are env-only and are read when the backend process starts, so changing `.env` does nothing until the backend container restarts. An invalid mode value stops the backend. Do not publish the API on the public internet. There is no screen for switching auth mode or editing OIDC settings.

| Mode | Behavior |
|------|----------|
| `none` | No sign-in. The sidebar shows **Auth disabled**. Ordinary API routes stay on the trusted-network model. Admin HTTP returns 401. |
| `local` | Username and password. Needs the bootstrap username and password when the user table is empty. |
| `oidc` | Authorization Code plus PKCE against an external identity provider. |

### Auth disabled badge

Shown to every visitor while `GET /api/auth/config` reports `secured` false, which is auth mode `none`. It cannot be dismissed. Expanded sidebar text is **Auth disabled**, with a link whose words are **Enable authentication** and whose target is `/about#authentication`. The collapsed control is a shield button with aria-label **Auth disabled** and tooltip **Auth disabled — see About to enable authentication**. The badge is hidden when mode is `local` or `oidc`. About `#authentication` already tells the operator to set `FF3LANTERN_AUTH_MODE` to `local` or `oidc`, restart, and read `.env.example`.

### Environment variables

Copy the commented keys in `.env.example`. Only `FF3LANTERN_AUTH_MODE=none` is active in that file. The words `on` and `off` are not accepted boolean words.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `FF3LANTERN_AUTH_MODE` | No | `none` | `none`, `local`, or `oidc`. Any other value stops the backend. |
| `FF3LANTERN_COOKIE_SECURE` | No | `false` | `true` only for `1`, `true`, or `yes`, and only when the public URL is https. `false`, `0`, `no`, and empty stay false. |
| `FF3LANTERN_BOOTSTRAP_ADMIN_USERNAME` | Local first boot, zero users | unset | Both this and the password are required, or startup exits. Ignored once any user exists. Not used to create an OIDC user. |
| `FF3LANTERN_BOOTSTRAP_ADMIN_PASSWORD` | Local first boot, zero users | unset | At least 12 characters and at most 72 UTF-8 bytes, or startup exits. The created user must change it at first sign-in. |
| `FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL` | No | unset | OIDC promotion only. Case-insensitive match of the ID-token email. A missing value logs a warning and does not exit. |
| `OIDC_ISSUER` | When mode is `oidc` | unset | IdP root URL. Trailing slash stripped. Not a discovery path. |
| `OIDC_CLIENT_ID` | When mode is `oidc` | unset | Expected ID-token audience. |
| `OIDC_CLIENT_SECRET` | When mode is `oidc` | unset | Plaintext shared secret. Do not paste an Authelia digest. |
| `OIDC_REDIRECT_URI` | When mode is `oidc` | unset | Browser-visible callback. Exact string match, including scheme and host. |
| `OIDC_SCOPES` | No | `openid email profile` | Keep `openid` and `email`. `profile` is requested and not read. |
| `FF3LANTERN_OIDC_AUTO_PROVISION` | No | `true` when unset | `false`, `0`, or `no` refuses unknown users. |
| `FF3LANTERN_OIDC_DEFAULT_ROLE_SLUG` | No | `viewer` | JIT role slug. The seeded slug is `viewer`, not the display name Viewer. |
| `FF3LANTERN_ACCESS_LOG_RETENTION_DAYS` | No | `90` | Days to keep access-log rows. Invalid, blank, or non-positive values fall back to 90 and do not exit. |

### Local sign-in

1. Set `FF3LANTERN_AUTH_MODE=local`.
2. Set both `FF3LANTERN_BOOTSTRAP_ADMIN_USERNAME` and `FF3LANTERN_BOOTSTRAP_ADMIN_PASSWORD` before the first start against an empty user table.
3. Restart the backend.

A missing pair, or a password outside 12 characters to 72 UTF-8 bytes, exits the process. The created user has `must_change_password` and is sent to `/change-password`. The pair is ignored once any user exists.

Five failed attempts lock that username for 15 minutes. The counter is in memory, per username, and is not an environment variable.

When the role table is empty, startup seeds system admin, Viewer (slug `viewer`), and Member (slug `member`).

### OpenID Connect

`OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, and `OIDC_REDIRECT_URI` are required together. Startup exits if any of them is missing.

`OIDC_ISSUER` is the IdP root with a trailing slash stripped. Discovery is that issuer plus `/.well-known/openid-configuration`. The ID-token `iss` must equal the normalized issuer. For Authelia this is the site root, for example `https://auth.example.com`.

`OIDC_CLIENT_ID` is the expected `aud`.

`OIDC_CLIENT_SECRET` is the plaintext shared secret. It is sent as HTTP Basic (`client_secret_basic`) and also signs the short-lived `ff3lantern_oidc` cookie. Do not paste a digest that starts with a `pbkdf2` or `argon2` marker. Do not change the secret while a login is in flight.

`OIDC_REDIRECT_URI` is sent verbatim and is case-sensitive. Behind the frontend proxy it is `https://<lantern-public-host>/api/auth/oidc/callback`. Direct to the backend port it is `http://<host>:18001/api/auth/oidc/callback`.

Keep `openid` and `email` in `OIDC_SCOPES`. `profile` is requested and not read. Leaving `FF3LANTERN_OIDC_AUTO_PROVISION` unset means auto-provision is on. `false`, `0`, or `no` refuses unknown users. The JIT slug must be a real role slug. The default is `viewer`.

The callback reads only `sub` and `email` from the ID token. It does not call UserInfo. It ignores groups, `name`, and `preferred_username`. A missing email or an unknown role slug redirects to `/login?error=oidc`. Match order is `oidc_sub`, then email, then just-in-time provision as `viewer` when auto-provision is on.

`FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL` promotes that login to the admin role only when no enabled system admin exists. Later logins do not re-promote. A missing value logs a warning and does not exit.

Session cookies are `ff3lantern_access` (900 seconds), `ff3lantern_refresh` (604800 seconds), and `ff3lantern_oidc` (600 seconds). Each is HttpOnly, `SameSite=Lax`, and `Path=/`. `Secure` follows `FF3LANTERN_COOKIE_SECURE`. Put Authelia and Lantern on one parent site, for example `auth.example.com` and `lantern.example.com`, so the Lax transaction cookie is sent on the return from the IdP.

The SSO control navigates to `/api/auth/oidc/login`. Success on `GET /api/auth/oidc/callback` redirects to `/`. Set `FF3LANTERN_COOKIE_SECURE=true` only for an https public URL. On plain http the browser drops Secure cookies and the next request is unauthenticated.

### Authelia

Example hosts only. Put these values in `.env`, then restart the backend. `OIDC_CLIENT_SECRET` is the plaintext shared secret, not the digest Authelia stores.

```bash
FF3LANTERN_AUTH_MODE=oidc
FF3LANTERN_COOKIE_SECURE=true
OIDC_ISSUER=https://auth.example.com
OIDC_CLIENT_ID=ff3-lantern
OIDC_CLIENT_SECRET=<plaintext shared secret>
OIDC_REDIRECT_URI=https://lantern.example.com/api/auth/oidc/callback
FF3LANTERN_BOOTSTRAP_ADMIN_EMAIL=you@example.com
```

Authelia `configuration.yml` fragment for a confidential authorization-code client:

```yaml
identity_providers:
  oidc:
    claims_policies:
      ff3_lantern:
        id_token: ['email']
    clients:
      - client_id: 'ff3-lantern'
        client_name: 'FF3 Lantern'
        # Digest of the plaintext secret stored in OIDC_CLIENT_SECRET.
        # Generate it with Authelia's client-secret FAQ. Do not paste this digest into Lantern.
        client_secret: '$pbkdf2-sha512$...'
        public: false
        # pkce_challenge_method S256 also turns PKCE on for this client.
        pkce_challenge_method: 'S256'
        token_endpoint_auth_method: 'client_secret_basic'
        consent_mode: 'explicit'
        redirect_uris:
          - 'https://lantern.example.com/api/auth/oidc/callback'
        scopes:
          - 'openid'
          - 'email'
          - 'profile'
        grant_types:
          - 'authorization_code'
        response_types:
          - 'code'
        claims_policy: 'ff3_lantern'
```

The redirect URI is one string. A host, scheme, or path change must be edited in both places. Do not set `sector_identifier_uri`. Do not grant `groups` or `offline_access`. Do not set `require_pushed_authorization_requests` to true. Explicit consent shows a first consent prompt. UserInfo is not called, and without `email` on the ID token a successful IdP login still ends at `/login?error=oidc`. Unknown users become `viewer` when auto-provision is on and the email claim is present. Pre-creating a user by email binds `sub` on first login.

## System logs

System logs are the backend process log. The access log is a separate security audit in the sidecar database. They are different screens.

| | Access log | System logs |
|--|------------|-------------|
| What it is | Sign-in, session, and admin actions | Backend logger output |
| Where it lives | Sidecar table `lantern_access_log` | `{data}/logs/lantern-backend.log`, rotating |
| Who can open it | System admin, and only when auth is on | System admin, and only when auth is on |
| When auth is off | The screen says admin tools are off | The screen says admin tools are off. The API is not found. Use `docker compose logs backend` |

The file is `{FF3LANTERN_DATA_DIR}/logs/lantern-backend.log`. In Docker that directory is on the `FF3LANTERN_DATA_PATH` mount (`/data/logs/lantern-backend.log` in the container). `docker compose logs backend` still shows stdout. The in-app viewer reads the rotating file, and it redacts bearer tokens and common secret assignments on the way out. The file on disk is not redacted.

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `FF3LANTERN_LOG_MAX_BYTES` | No | `10485760` | Rotate the live file after this many bytes. Invalid or non-positive values use the default. |
| `FF3LANTERN_LOG_BACKUP_COUNT` | No | `5` | How many rotated files to keep (`lantern-backend.log.1` and so on). |

Open **System logs** at `/manage/admin/logs` when auth is `local` or `oidc` and you are a system admin. Filter by level, search, turn on live tail, or download the last 1,000 lines. The nav item is not shown while auth is off, and it is not shown to other roles.

## Automations

FF3 Lantern **proposes** categorizations and loan splits; **you approve** every write. Firefly III remains the system of record — nothing is written without an explicit click in the Manage UI.

### Manage routes

| Route | Purpose |
|-------|---------|
| `/manage/categorize` | Uncategorized queue, AI suggest, direct category apply, or graduate to a Firefly rule |
| `/manage/loans` | Loan profile editor and payment split review queue |

### Approval workflow

- **No autonomous writes** — OpenRouter and rule engines only suggest; apply/create endpoints run after user action.
- When `OPENROUTER_API_KEY` is missing, the categorize queue still loads but **Suggest** is hidden (read-only).
- Direct apply updates one transaction (`PUT` via Firefly API) and tags it with `FF3LANTERN_AI_TAG`.
- **Ignore** tags a transaction with `FF3LANTERN_CATEGORIZE_IGNORE_TAG` so it leaves the pending queue without category/budget (e.g. reconciliation or opening-balance rows).
- **Rule graduation:** edit title and `description_contains`, run **Preview matches** to see test-hit counts, then **Create rule**. Rules are created in `FF3LANTERN_RULE_GROUP` with category, optional budget, and the AI tag action.
- **Backfill is opt-in, default off** — a checkbox applies the rule to existing transactions in the selected date range via a separate trigger call only after you check it.
- Loan splits apply forward from `FF3LANTERN_LOAN_SPLITS_SINCE`; loan profiles live in Firefly account notes (no sidecar profile DB).

### Health

`GET /health` reports `openrouter_configured` and `sidecar_writable` so operators can verify automation prerequisites without opening the UI.

### Design references

- [AI-assisted categorization & rules](docs/features/ai-categorization.md)
- [Loan & mortgage payment split automation](docs/features/loan-payment-splits.md)

## Quick start (standalone)

Works on a LAN or VPN with no reverse proxy — one URL serves the UI and proxied API.

```bash
cp .env.example .env
# edit .env with FIREFLY_BASE_URL and FIREFLY_API_TOKEN

mkdir -p data
chown "${PUID:-1000}:${PGID:-1000}" data   # match PUID/PGID in .env if you change them

docker compose up -d --build
curl -sf http://localhost:18001/health
curl -sf http://localhost:5174/health
```

Open http://localhost:5174 in a browser.

The frontend container serves a static build and proxies `/api` and `/health` to the backend. HTTPS is not required for VPN-only access; use HTTP on the host port.

## Local development (Vite hot reload)

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

This overlay swaps the production nginx image for the Vite dev server on port 5174.

## Release deployment (pre-built images)

Multi-arch images (`linux/amd64`, `linux/arm64`) publish to GitHub Container Registry when a `v*` tag is pushed (see `.github/workflows/publish.yml`):

```text
ghcr.io/<your-github-user>/ff3-lantern-backend:1.0.0
ghcr.io/<your-github-user>/ff3-lantern-frontend:1.0.0
```

Pull and run without a local build:

```bash
cp .env.example .env
# edit .env

export GITHUB_OWNER=your-github-user
export FF3LANTERN_TAG=1.0.0   # or latest

docker compose pull
docker compose up -d
```

After the first publish, set each package to **Public** under GitHub → Packages if anonymous pulls fail.

Ensure the repository has **Actions → Workflow permissions → Read and write packages** enabled for `GITHUB_TOKEN`.

## Config export/import

Lantern stores worksheet layout, portal links, bill discovery settings, related account profiles, and Bill Share parties, fractions, and pins in the SQLite sidecar (`ff3lantern.db` under `FF3LANTERN_DATA_PATH`). Export/import moves that durable configuration as a portable `lantern-config.v1` JSON bundle — worksheet registry and bill groups, funding buckets, external portal links, discover settings, referenced account profiles, and Bill Share rules. Ephemeral worksheet state (current-month refresh snapshots, AI suggestions, audit log) and issued Bill Share PDFs are not included.

### Volume backup (primary recovery)

Back up the sidecar file on a schedule alongside your Firefly database:

```bash
cp "${FF3LANTERN_DATA_PATH:-./data}/ff3lantern.db" /path/to/backups/ff3lantern-$(date +%F).db
```

If you bind-mount `FF3LANTERN_DATA_PATH` to the host, copying that file is the fastest full recovery path. Restore by stopping the stack, replacing `ff3lantern.db`, and starting again.

### Periodic JSON export (complement)

A periodic export gives you a human-readable snapshot you can diff, archive off-host, or restore onto a fresh sidecar. It does **not** replace volume backup — keep both.

```bash
# Write bundle to the sidecar volume (/data in the container)
docker compose exec backend python scripts/export_lantern_config.py --output /data/lantern-config.json

# Optional label recorded in the bundle header (e.g. hostname or environment)
docker compose exec backend python scripts/export_lantern_config.py \
  --output /data/lantern-config.json \
  --label "debian-03-prod"
```

Store export files securely — they contain worksheet layout metadata and portal URLs (no Firefly API tokens).

### Import (preview, then confirm)

Import only writes into an **empty** durable sidecar (no existing worksheet layout, portal links, or discover settings). Validation checks the bundle against the **live** Firefly instance on the target — missing bill or account IDs block the write.

**CLI** — preview prints a validation report to stdout; add `--confirm` to write after zero errors:

```bash
# Preview only (no writes)
docker compose exec backend python scripts/import_lantern_config.py --input /data/lantern-config.json

# Write after reviewing the preview report
docker compose exec backend python scripts/import_lantern_config.py --input /data/lantern-config.json --confirm
```

**API** — same two-step flow via `confirm` on the request body:

| Method | Path | Behavior |
|--------|------|----------|
| `GET` | `/api/admin/config/export` | File download (`Content-Disposition: attachment`) |
| `POST` | `/api/admin/config/import` | Body: bundle JSON + `"confirm": false` (preview) or `"confirm": true` (write) |

Those HTTP calls need a system-admin session cookie, which exists only after `local` or `oidc` is on.

Example preview (replace host/port with your deployment):

```bash
curl -sf -X POST http://localhost:18001/api/admin/config/import \
  -H 'Content-Type: application/json' \
  -d @lantern-config.json
```

Confirm write:

```bash
jq '. + {"confirm": true}' lantern-config.json | \
  curl -sf -X POST http://localhost:18001/api/admin/config/import \
    -H 'Content-Type: application/json' \
    -d @-
```

### Admin routes and the trusted network

Default `FF3LANTERN_AUTH_MODE=none` has no sign-in. The sidebar shows **Auth disabled**, linking to About `#authentication`. Ordinary API routes stay on the trusted-network model. Admin HTTP paths `/api/admin/config/*`, `/api/admin/roles/*`, `/api/admin/users/*`, and `/api/admin/access-log` return 401 in `none` because they require a system-admin session. While mode is `none`, use the CLI commands already in this section (`export_lantern_config.py` and `import_lantern_config.py`). When mode is `local` or `oidc`, those same paths require a signed-in system admin, and other routes use role permissions. Paths do not change. Still do not expose the API to the public internet. How to enable `local` or `oidc` is [Authentication](#authentication).

There is no in-app upload/download UI for config bundles in this release; use the CLI or API above.

## Upgrading from v1.x (FF3Analytics)

v2.0.0 is a **breaking** rename to **FF3 Lantern**. Your Firefly ledger data is unchanged; update deployment config and images as follows.

### Environment variables

Rename every `FF3ANALYTICS_*` variable in `.env` to `FF3LANTERN_*` with the same value. There are no compatibility aliases — old names are ignored.

| v1.x | v2.x |
|------|------|
| `FF3ANALYTICS_TAG` | `FF3LANTERN_TAG` |
| `FF3ANALYTICS_DATA_PATH` | `FF3LANTERN_DATA_PATH` |
| `FF3ANALYTICS_DATA_DIR` | *(set in image only — do not configure)* |
| `FF3ANALYTICS_RULE_GROUP` | `FF3LANTERN_RULE_GROUP` |
| `FF3ANALYTICS_AI_TAG` | `FF3LANTERN_AI_TAG` |
| `FF3ANALYTICS_CATEGORIZE_IGNORE_TAG` | `FF3LANTERN_CATEGORIZE_IGNORE_TAG` |
| `FF3ANALYTICS_LOAN_SPLITS_SINCE` | `FF3LANTERN_LOAN_SPLITS_SINCE` |
| `FF3ANALYTICS_LOAN_TAG` | `FF3LANTERN_LOAN_TAG` |
| `FF3ANALYTICS_PAYMENT_WORKSHEET_*` | `FF3LANTERN_PAYMENT_WORKSHEET_*` |

Default rule group for **new** installs is `FF3 Lantern AI` (was `FF3Analytics AI`). Existing Firefly rule groups are not renamed.

### Docker images

```bash
export GITHUB_OWNER=your-github-user
export FF3LANTERN_TAG=2.0.0

docker compose pull
docker compose up -d
```

Images are now `ghcr.io/<owner>/ff3-lantern-backend` and `ghcr.io/<owner>/ff3-lantern-frontend`. v1 `ff3analytics-*` images remain on ghcr for rollback.

### Sidecar database

The SQLite file defaults to `ff3lantern.db`. On first startup, if `ff3analytics.db` exists in your data directory and `ff3lantern.db` does not, the backend renames it automatically.

### Firefly account note markers

Loan and payment-worksheet profiles embedded in account notes use `ff3lantern:` markers on write. v2 still reads legacy `ff3analytics:` markers; they are upgraded to the new marker the next time you save a profile.

### GitHub repository

The repo is renamed to [`jwposton/ff3-lantern`](https://github.com/jwposton/ff3-lantern). GitHub redirects old URLs; update your clone remote:

```bash
git remote set-url origin git@github.com:jwposton/ff3-lantern.git
```

## Behind a reverse proxy (nginx, SWAG, Caddy)

The same images work behind an external reverse proxy with TLS and optional auth (e.g. Authelia). This section is edge TLS and edge auth while Lantern mode can stay `none`. In-app OIDC is [Authentication](#authentication), which still shows the Auth disabled badge when mode is `none`.

**Option A — path split at the edge (recommended when you already run SWAG/nginx):**

```nginx
location /api/ {
    proxy_pass http://backend:8000;
}
location / {
    proxy_pass http://frontend:80;
}
```

**Option B — single upstream to frontend:** point the edge proxy at the frontend container only; in-container nginx proxies `/api` to the backend.

In both cases:

- Terminate TLS at the edge proxy, not inside the app containers.
- Set `CORS_ALLOWED_ORIGINS=https://analytics.example.com` in `.env` if browsers may hit the backend directly on `:18001`.
- Do not publish backend/frontend ports to the public internet unless intentional.

## Backend tests

```bash
cd backend
pip install -r requirements.txt -r requirements-dev.txt
FF3LANTERN_DATA_DIR=./data pytest tests/ -q
```

Local `uvicorn` (outside Docker) also uses `./data` unless you set `FF3LANTERN_DATA_DIR`.

## Supported Firefly versions

Lantern is tested against real Firefly III API responses in CI (not mocked fixtures). The integration smoke walks the Firefly calls Lantern makes on its success paths: accounts, transactions, categories, budgets, rules, bills, and loan-profile writes. `DELETE` for a bill or rule runs only when registration rolls back, so the smoke does not force that failure. Supported versions are those that pass the [integration workflow](.github/workflows/integration.yml):

| Context | Firefly image tag |
|---------|-------------------|
| Pull requests to `main` | `fireflyiii/core:version-6.6.3` (pinned) |
| Nightly schedule | `version-6.5`, `version-6.6`, `version-6.6.3`, `latest` |

When connected, `GET /health` includes `firefly_version` from Firefly’s `/api/v1/about` endpoint.

Run the same smoke suite locally:

```bash
bash scripts/integration-smoke.sh
```

Optional: `FIREFLY_TAG=version-6.6.3 INTEGRATION_KEEP_STACK=1 bash scripts/integration-smoke.sh` leaves the stack running for debugging.

## Verification

```bash
bash scripts/verify-foundation.sh
```

Runs prod-default `docker compose up -d --build`, waits for backend health (`:18001/health`) and proxied frontend health (`:5174/health`), checks proxied API returns 422 without query params, verifies SPA deep links, ensures responses do not leak `FIREFLY_API_TOKEN`, then tears down.

## Troubleshooting

### CORS errors in the browser

- Symptom: API calls fail from the browser with CORS policy errors when using direct backend access on `:18001`.
- Fix: Add your browser origin to `CORS_ALLOWED_ORIGINS` in `.env`, e.g. `https://analytics.example.com,http://localhost:5174`. Restart the backend container.

### Empty charts or no data

- Confirm `FIREFLY_API_TOKEN` is set and valid (regenerate in Firefly if unsure).
- Confirm `FIREFLY_BASE_URL` has no typo and matches your Firefly instance URL.
- Widen the date range — some reports need transactions in the selected period.
- Check backend logs: `docker compose logs backend`.

### Health check failures

- Backend: `curl -sf http://localhost:18001/health` should return `{"status":"ok",...}`.
- Frontend (proxied): `curl -sf http://localhost:5174/health` should return the same JSON via nginx.
- If containers fail to start: `docker compose logs` and confirm ports 18001 and 5174 are free.

### Token misconfiguration

- `FIREFLY_API_TOKEN` must be the raw token string, not wrapped in quotes with extra whitespace.
- `FIREFLY_BASE_URL` should be the Firefly **web** URL (e.g. `https://firefly.example.com`), not the API path.
- Never commit `.env` or paste tokens into issue trackers.

## Icon attributions

Navigation icons from [The Noun Project](https://thenounproject.com/) (CC BY 3.0):

| Icon | Creator | Used for |
|------|---------|----------|
| [Sankey Chart](https://thenounproject.com/browse/icons/term/sankey-chart/) | Kirby Wu | Sankey report nav |
| [age picture diagram](https://thenounproject.com/browse/icons/term/age-picture-diagram/) | birdpeople | Variance report nav |

Other sidebar icons are from [Lucide](https://lucide.dev/). See the in-app **About** page (`/about`) for live previews and links.
