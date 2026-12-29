# Penge — task runner
# Run `just` (no args) to see available recipes.

set shell := ["bash", "-eu", "-o", "pipefail", "-c"]
set dotenv-load := true

default:
    @just --list

# --- Bootstrap ----------------------------------------------------------------

# Install local toolchain (uv, pnpm, pre-commit) and project dependencies.
bootstrap:
    @echo "→ Checking required tools"
    @command -v uv >/dev/null || (echo "uv missing; install from https://docs.astral.sh/uv/"; exit 1)
    @command -v pnpm >/dev/null || (echo "pnpm missing; install via: corepack enable && corepack prepare pnpm@latest --activate"; exit 1)
    @command -v pre-commit >/dev/null || (echo "pre-commit missing; install via: uv tool install pre-commit"; exit 1)
    @command -v docker >/dev/null || (echo "docker missing"; exit 1)
    pre-commit install --install-hooks
    pre-commit install --hook-type commit-msg
    @echo "✓ bootstrap complete"

# --- Compose / dev infra ------------------------------------------------------

# Start local Postgres + Adminer.
up:
    docker compose up -d

# Stop local infra.
down:
    docker compose down

# Tail logs.
logs:
    docker compose logs -f

# --- Quality gates ------------------------------------------------------------

lint:
    pre-commit run --all-files

ci-setup-test:
    uv run --group dev pytest tests/scripts/test_ci_package_setup.py -q

ci-browser-deps:
    bash scripts/ci-package-setup.sh pnpm --filter @penge/web exec playwright install-deps chromium

test:
    uv run pytest tests/ -q

# Validate the fail-closed private Ask Penge isolated deployment seam.
# This intentionally does not claim multi-user HydraFusion or two-user
# readiness while #343-#346 isolated OAuth contracts remain unresolved.
private-ask-chat-deploy-check:
    ./deploy/host/validate-private-ask-chat.sh --seam
    uv run --group dev pytest \
        tests/deploy/test_private_ask_chat_deploy.py \
        tests/deploy/test_host_deploy.py -q

# Validate the isolated chat package without starting external services.
chat-check:
    pnpm --filter @penge/chat test
    pnpm --filter @penge/chat build
    pnpm --filter @penge/chat lint

# Run the local Copilot SDK Ask Penge server on http://127.0.0.1:3000 (see ADR-0058).
chat-local *FLAGS:
    PENGE_CHAT_RUNTIME_MODE=local pnpm --filter @penge/chat dev {{FLAGS}}

# Analyze local Penge financial data from the CLI via GitHub Copilot SDK + Penge MCP.
# Examples:
#   just ask "What is our net worth and savings rate in EUR and DKK?"
#   just ask --model claude-sonnet-4.6 "Summarize merchant spending over the last year"
ask *ARGS:
    PENGE_CHAT_RUNTIME_MODE=local pnpm --filter @penge/chat ask {{ARGS}}

# Run the dedicated chat OAuth migration integration test against disposable databases.
chat-migration-integration:
    uv run --group db --group dev --group http pytest tests/chat/test_chat_migration_roundtrip.py -q

# --- Migrations ---------------------------------------------------------------

# Apply all migrations against the local Postgres (compose must be up).
migrate-up:
    uv run --group db alembic upgrade head

# Roll all migrations back. Round-trips the schema; CI runs this on
# every PR (see .github/workflows/ci.yml :: alembic-roundtrip).
migrate-down:
    uv run --group db alembic downgrade base

# upgrade head -> downgrade base -> upgrade head: the gate the
# migrations.instructions.md hard rule #1 demands.
migrate-roundtrip:
    uv run --group db alembic upgrade head
    uv run --group db alembic downgrade base
    uv run --group db alembic upgrade head

# Create a new migration. Usage: just migrate-new "add foo column"
migrate-new MSG:
    uv run --group db alembic revision -m "{{MSG}}" --autogenerate

# --- Docs ---------------------------------------------------------------------

docs:
    @command -v mkdocs >/dev/null || (echo "mkdocs missing; uv tool install mkdocs-material"; exit 1)
    mkdocs serve

docs-build:
    mkdocs build --strict

# --- Manual entry ------------------------------------------------------------

# Record a cash-account balance. All flags forwarded to penge-manual add-balance.
# Example:
#   just manual-add-balance --entity Alex --account "DKB Tagesgeld" \
#       --currency EUR --balance 12345.67
manual-add-balance *FLAGS:
    uv run --group db --group manual penge-manual add-balance {{FLAGS}}

# Record a real-estate valuation. Flags forwarded to penge-manual mark-property.
# Example:
#   just manual-mark-property --entity Alex --account "Eksempelvej 1" \
#       --property "Eksempelvej 1 (DK)" --currency DKK --valuation 4500000
manual-mark-property *FLAGS:
    uv run --group db --group manual penge-manual mark-property {{FLAGS}}

# --- GLS Bank (Enable Banking PSD2) ------------------------------------------

# Forward all flags to the penge-gls CLI. Subcommands: link, authorize, sync.
# Example:
#   just ingest-gls link --redirect-url http://localhost:8765/callback
#   just ingest-gls authorize --code <CODE>
#   just ingest-gls sync --entity-name "Your Name" --days 365
ingest-gls *FLAGS:
    uv run --group db --group http --group enablebanking penge-gls {{FLAGS}}

# --- Evangelische Bank (Enable Banking PSD2) -------------------------------
#
# Forward all flags to the penge-ebank CLI. Subcommands: link, authorize, sync.
# Examples:
#   just ingest-ebank link --redirect-url http://localhost:8765/callback
#   just ingest-ebank authorize --code <CODE>
#   just ingest-ebank sync --entity-name "Your Name" --days 365
ingest-ebank *FLAGS:
    uv run --group db --group http --group enablebanking penge-ebank {{FLAGS}}

# --- Lunar (Enable Banking PSD2) -------------------------------------------
#
# Forward all flags to the penge-lunar CLI. Subcommands: link, authorize, sync.
# Examples:
#   just ingest-lunar link --redirect-url http://localhost:8765/callback
#   just ingest-lunar authorize --code <CODE>
#   just ingest-lunar sync --entity-name "Your Name" --days 365
# Aktiesparekonto subaccounts are auto-tagged with
# account.dk_tax_treatment = 'aktiesparekonto'.
ingest-lunar *FLAGS:
    uv run --group db --group http --group enablebanking penge-lunar {{FLAGS}}

# --- Wise (Enable Banking PSD2) --------------------------------------------
#
# Forward all flags to the penge-wise CLI. Subcommands: link, authorize, sync.
# Examples:
#   just ingest-wise link --redirect-url http://localhost:8765/callback
#   just ingest-wise authorize --code <CODE>
#   just ingest-wise sync --entity-name "Your Name" --days 365
ingest-wise *FLAGS:
    uv run --group db --group http --group enablebanking penge-wise {{FLAGS}}

# Sync every eligible connection and refresh net worth only after data writes.
# The local lock lives under the ignored .cache directory; production uses
# the host-mounted path configured by deploy/host/penge-api.container.
refresh-net-worth *FLAGS:
    uv run --group dbt dbt deps --project-dir dbt --profiles-dir dbt
    uv run --group db --group http --group enablebanking --group dbt \
        penge-refresh-net-worth \
        --lock-file .cache/penge-refresh/refresh.lock \
        --pending-refresh-file .cache/penge-refresh/pending \
        --dbt-project-dir dbt \
        --dbt-profiles-dir dbt \
        {{FLAGS}}

# Refresh the public merchant-reference catalog without sending private data.
# Use --dry-run to inspect the public package version without persisting it.
refresh-merchant-reference *FLAGS:
    uv run --group api --group db --group http penge-refresh-merchant-reference {{FLAGS}}

# Apply or recompute default household categories (ADR-0060); manual and rule decisions stay untouched.
household-defaults *FLAGS:
    uv run --group api --group db --group http --group enablebanking penge-household-defaults {{FLAGS}}

# --- Growney / Sutor Bank Depotauszug --------------------------------------
#
# Forward all flags to the penge-growney CLI. Sutor Bank is the
# regulated custodian behind the Growney robo-advisor and emits
# the data as quarterly Depotauszug PDFs (no CSV export). Examples:
#   just ingest-growney --entity-name "Your Name" path/to/q1.pdf path/to/q2.pdf
ingest-growney *FLAGS:
    uv run --group db --group http --group parsers penge-growney {{FLAGS}}

# --- PFA pension Pensionsoversigt -----------------------------------------
#
# Forward all flags to the penge-pfa CLI. PFA mails an annual
# Pensionsoversigt PDF; the connector parses it via pdfplumber
# and falls back to Tesseract OCR (lang=dan+deu) for scanned
# image-only PDFs. Pass --no-ocr to disable the OCR fallback.
# Examples:
#   just ingest-pfa --entity-name "Your Name" path/to/pensionsoversigt-2025.pdf
ingest-pfa *FLAGS:
    uv run --group db --group http --group parsers --group ocr penge-pfa {{FLAGS}}

# --- Skat ABIS list (Aktiebaserede Investeringsselskaber) -----------------
#
# Forward all flags to the penge-abis CLI. Subcommands:
#   ingest <csv>                            — parse + reconcile a Skat CSV
#   override --isin X --treatment <T>       — sticky manual decision
#   override --isin X --clear               — drop a manual decision
# Examples:
#   just ingest-abis ingest data/abis-listen-2020-2025.csv
#   just ingest-abis override --isin DE0002635281 --treatment lagerbeskatning
ingest-abis *FLAGS:
    uv run --group db penge-abis {{FLAGS}}

# --- Vault inbox watcher --------------------------------------------------
#
# The vault watcher tails an inbox directory and files every PDF dropped
# into it under a year/type tree (see ADR-0024). The OCR pipeline writes
# a `.txt` sidecar next to every filed document.
# Examples:
#   just vault-watch ~/Nextcloud/Finance/inbox ~/Nextcloud/Finance/vault
#   just vault-once  ~/Nextcloud/Finance/inbox ~/Nextcloud/Finance/vault
#   just vault-fixtures   # regenerate synthetic test PDFs
vault-watch *FLAGS:
    uv run --group vault --group parsers --group ocr penge-vault watch {{FLAGS}}

vault-once INBOX VAULT:
    uv run --group vault --group parsers --group ocr penge-vault watch {{INBOX}} {{VAULT}} --once

vault-fixtures:
    uv run --group parsers python tools/generate_vault_fixtures.py

# --- MCP server (TypeScript) -------------------------------------------------
#
# Skeleton MCP server (apps/mcp). See ADR-0023.
# `mcp-dev` runs the server over stdio with hot reload — point your MCP host
# (Claude Desktop, VS Code Copilot Chat) at the command shown in
# apps/mcp/README.md.

# Install TS workspace dependencies (idempotent).
mcp-install:
    pnpm --filter @penge/mcp install

# Run the MCP server locally with hot reload.
mcp-dev:
    pnpm --filter @penge/mcp dev

# Run MCP server unit tests (vitest).
mcp-test:
    pnpm --filter @penge/mcp test

# Build, test, and lint the bounded Copilot Fusion architecture proof.
chat-feasibility:
    pnpm --filter @penge/chat-feasibility build
    pnpm --filter @penge/chat-feasibility test
    pnpm --filter @penge/chat-feasibility lint

# Require your own PENGE_CHAT_DIAGNOSTIC_GITHUB_TOKEN; query only model availability.
# Exit 2 means the exact `hydrafusion` ID is unavailable; no token is printed.
chat-entitlement-check:
    pnpm --filter @penge/chat-feasibility build
    pnpm --filter @penge/chat-feasibility check:entitlement

# Lint + format-check the MCP TS package.
mcp-lint:
    pnpm --filter @penge/mcp lint

# Production build (TypeScript → dist/).
mcp-build:
    pnpm --filter @penge/mcp build

# Run the MCP golden-question eval suite. Thirty deterministic checks
# of the tool layer (tax, sim, cashflow, net worth, vault) backed by
# synthetic fixtures. See docs/mcp/evals.md for how to add a golden.
mcp-evals:
    pnpm --filter @penge/mcp exec vitest run --config vitest.evals.config.ts

# --- Modern WebUI (TypeScript) -----------------------------------------------
#
# React/Vite reporting-first cockpit (apps/web) served by the read API
# (just api-dev); see docs/web/modern-webui.md, ADR-0033, and ADR-0036.

# Install WebUI workspace dependencies (idempotent).
web-ui-install:
    pnpm --filter @penge/web install

# Run the WebUI locally with Vite.
web-ui-dev:
    pnpm --filter @penge/web dev

# Run the WebUI locally with live Ask Penge wired to `just chat-local` via /ask/api/.
web-ui-ask-local:
    VITE_PENGE_CHAT_BASE_URL=/ask/api/ pnpm --filter @penge/web dev

# Run WebUI unit tests (vitest).
web-ui-test:
    pnpm --filter @penge/web test

# Lint + format-check the WebUI TS package.
web-ui-lint:
    pnpm --filter @penge/web lint

# Production WebUI build.
web-ui-build:
    pnpm --filter @penge/web build

# Build the WebUI container image locally.
web-ui-image:
    docker build -f apps/web/Containerfile -t penge/web:dev .

# Regenerate the typed API client from the committed OpenAPI schema.
web-ui-openapi-client:
    pnpm --filter @penge/web generate:api

# Serve the synthetic-only Ask Penge harness for manual screen-reader checks
# (open /ask/e2e?stream=rapid); see docs/web/modern-webui.md.
web-ui-ask-harness port="5175":
    VITE_PENGE_DEMO=true VITE_PENGE_CHAT_BASE_URL= pnpm --filter @penge/web exec vite build --mode e2e
    pnpm --filter @penge/web exec vite preview --host 127.0.0.1 --port {{port}} --strictPort

# --- Read API (FastAPI) -------------------------------------------------------
#
# Typed read-only HTTP API over the analytics marts (src/penge/api).
# The WebUI's data backend; see docs/api/index.md and ADR-0035.

# Run the read API locally with auto-reload.
api-dev:
    uv run --group api --group db --group http --group parsers --group manual --group enablebanking penge-api --reload --verbose

# Run the read-API test suite.
api-test:
    uv run --group dev --group api --group db --group http --group parsers --group manual pytest tests/api

# Run only inspected synthetic in-memory and database-free household tests.
household-in-memory-test:
    env -u DATABASE_URL -u PENGE_TEST_DATABASE_URL -u PENGE_ALLOW_DESTRUCTIVE_TEST_DB uv run --group dev --group api --group db --group http --group enablebanking pytest tests/household/test_api_journey.py tests/household/test_defaults.py tests/household/test_database_setup.py tests/household/test_browser_fixtures.py tests/household/test_write_boundary.py tests/ingest/paypal tests/analytics/test_household.py tests/api/test_household_reporting.py tests/api/test_openapi.py tests/api/test_routes.py tests/api/test_merchant_reference.py tests/api/test_merchant_reference_store.py tests/ingest/merchant_reference -q

# Parse household models without connecting to or materializing a database.
household-dbt-parse:
    uv run --group dbt dbt parse --project-dir dbt --profiles-dir dbt

# CI-only browser seed uses the same guarded disposable database.
household-browser-seed:
    uv run --group db python -m tests.household.browser_seed
    time uv run --group dbt dbt build --project-dir dbt --profiles-dir dbt

household-mcp-postgres-test:
    pnpm --filter @penge/mcp exec vitest run tests/queryHouseholdReport.postgres.test.ts tests/sourceCoverageTools.postgres.test.ts

household-browser-test:
    VITE_PENGE_DEMO=false VITE_PENGE_API_URL="http://127.0.0.1:${PENGE_E2E_API_PORT:-8000}" pnpm --filter @penge/web build
    pnpm --filter @penge/web exec playwright test

household-browser-config-test:
    uv run --group dev pytest tests/deploy/test_browser_ports.py -q
    pnpm --filter @penge/web exec vitest run tests/browser-config.test.ts

# Requires a separately authorized disposable Postgres database.
household-test:
    @test -n "${PENGE_TEST_DATABASE_URL:-}" || (echo "PENGE_TEST_DATABASE_URL must point to an isolated test database" >&2; exit 1)
    @test "${PENGE_ALLOW_DESTRUCTIVE_TEST_DB:-}" = "1" || (echo "PENGE_ALLOW_DESTRUCTIVE_TEST_DB=1 is required for the disposable test database" >&2; exit 1)
    uv run --group db python -c 'import os; from tests.household.db_guard import validate_isolated_test_database_url; validate_isolated_test_database_url(os.environ.get("PENGE_TEST_DATABASE_URL"), allow_destructive_test_db=os.environ.get("PENGE_ALLOW_DESTRUCTIVE_TEST_DB"))'
    DATABASE_URL="${PENGE_TEST_DATABASE_URL}" uv run --group db alembic upgrade head
    DATABASE_URL="${PENGE_TEST_DATABASE_URL}" uv run --group db alembic downgrade base
    DATABASE_URL="${PENGE_TEST_DATABASE_URL}" uv run --group db alembic upgrade head
    time uv run --group dev --group api --group db --group http --group parsers --group manual --group enablebanking --group dbt pytest tests/household -vv --durations=20

# Lint + type-check the read API package.
api-lint:
    uv run --group dev ruff check src/penge/api tests/api
    uv run --group dev --group api --group db --group http --group parsers --group manual mypy src/penge/api tests/api

# Regenerate the committed OpenAPI schema (docs/api/openapi.json).
api-openapi:
    uv run --group api --group db --group http python -m penge.api.openapi

# Household persistence, correction API and bank-sync hook quality gates.
household-lint:
    uv run --group dev ruff check src/penge/household src/penge/api/household.py tests/household
    uv run --group dev --group api --group db --group http --group enablebanking mypy src/penge/household src/penge/api/household.py tests/household

# Build the read-API container image locally.
api-image:
    docker build -f apps/api/Containerfile -t penge/api:dev .

# --- Encrypted backups (see ADR-0025) ----------------------------------------
#
# All four recipes are thin wrappers around the shell scripts under
# scripts/. Configure recipients via PENGE_BACKUP_RECIPIENTS (a
# comma-separated list of `age` public keys) and the identity file via
# PENGE_BACKUP_IDENTITY_FILE. See docs/runbook/backup-restore.md.

# Take an encrypted Postgres logical backup (pg_dump | age).
# Extra flags forward to scripts/backup.sh, e.g.
#   just backup --label pre-upgrade
backup *FLAGS:
    ./scripts/backup.sh {{FLAGS}}

# Snapshot a DuckDB database to encrypted Parquet (per-table COPY | tar | age).
# Usage:
#   just snapshot ./data/penge.duckdb
#   just snapshot ./data/penge.duckdb --label pre-upgrade
snapshot DUCKDB *FLAGS:
    ./scripts/snapshot.sh --duckdb {{DUCKDB}} {{FLAGS}}

# Round-trip restore drill: decrypt the newest pg-*.sql.age and replay it
# into PENGE_TEST_DATABASE_URL (never production).
restore-test:
    @test -n "${PENGE_TEST_DATABASE_URL:-}" || (echo "PENGE_TEST_DATABASE_URL must be set" && exit 1)
    @test -n "${PENGE_BACKUP_IDENTITY_FILE:-}" || (echo "PENGE_BACKUP_IDENTITY_FILE must be set" && exit 1)
    set -euo pipefail; \
        ROOT="${PENGE_BACKUP_ROOT:-./backups}"; \
        if [ ! -d "$ROOT/postgres" ]; then \
            echo "no $ROOT/postgres directory — run 'just backup' first" >&2; \
            exit 1; \
        fi; \
        LATEST="$(find "$ROOT/postgres" -maxdepth 1 -type f -name 'pg-*.sql.age' | sort | tail -n1)"; \
        if [ -z "$LATEST" ]; then \
            echo "no pg-*.sql.age artefacts under $ROOT/postgres — run 'just backup' first" >&2; \
            exit 1; \
        fi; \
        ./scripts/restore.sh --input "$LATEST" --database-url "$PENGE_TEST_DATABASE_URL"

# Apply backup retention (defaults: 14 daily / 8 weekly / 12 monthly).
backup-prune *FLAGS:
    ./scripts/prune.sh {{FLAGS}}

# --- Monthly report (issue #50) ---------------------------------------------
#
# Generate the monthly PDF + Markdown report under reports/{MONTH}/.
# MONTH is an ISO month string, e.g. 2026-04. The DB connection (if
# any) is resolved from DATABASE_URL / POSTGRES_*; missing sources
# fall back to TODO placeholders.
#
# Example:
#   just monthly-report MONTH=2026-04
#   just monthly-report MONTH=2026-04 OUT=./reports
monthly-report MONTH OUT="reports":
    uv run --group db --group report python -m penge.ops.report.generate \
        --month {{MONTH}} --out {{OUT}}
