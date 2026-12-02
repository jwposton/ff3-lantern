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

Lantern stores worksheet layout, portal links, bill discovery settings, and related account profiles in the SQLite sidecar (`ff3lantern.db` under `FF3LANTERN_DATA_PATH`). Export/import moves that durable configuration as a portable `lantern-config.v1` JSON bundle — worksheet registry and bill groups, funding buckets, external portal links, discover settings, and referenced account profiles. Ephemeral worksheet state (current-month refresh snapshots, AI suggestions, audit log) is not included.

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

### Trusted network (no in-app auth yet)

Admin config routes are **not** gated by in-app authentication in this release — the same trusted-network assumption as the rest of the API when `FF3LANTERN_AUTH_MODE=none`. Do not expose `/api/admin/config/*` to the public internet. In-app auth and RBAC (Phase 33) will protect these routes without changing their paths.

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

The same images work behind an external reverse proxy with TLS and optional auth (e.g. Authelia).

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
