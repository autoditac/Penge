# Self-hosted deploy and rollback

How the `penge-api`, `penge-web`, and `penge-chat` containers and the scheduled
`penge-net-worth-refresh` worker on a self-hosted Penge server
(`penge.example.test`) stay current with `main`, and how to roll them back.
See [ADR-0044](../decisions/0044-continuous-image-publishing-and-host-auto-deploy.md)
and [ADR-0059](../decisions/0059-self-hosted-copilot-sdk-chat-container.md)
for the design rationale.

## How it works

Every merge to `main` publishes `ghcr.io/autoditac/penge/{api,web,chat}:main` and
`ghcr.io/autoditac/penge/{api,web,chat}:<commit-sha>` (see the
[container images runbook](container-images.md)).

The server quadlets at `/etc/containers/systemd/penge-{api,web,chat}.container`
(tracked in this repo under `deploy/host/`) reference the moving `:main` tags
and carry `AutoUpdate=registry`.
`penge-chat.container` runs `@penge/chat` in single-owner `local` Copilot SDK
mode ([ADR-0058](../decisions/0058-local-copilot-sdk-financial-analysis.md),
[ADR-0059](../decisions/0059-self-hosted-copilot-sdk-chat-container.md)) on
`127.0.0.1:8002` with `ReadOnly=true` and Podman secrets for
`penge-chat-finance-db-url` and `penge-chat-github-token`, plus
`PENGE_CHAT_PUBLIC_APP_ORIGIN` in `/etc/penge/penge-chat.env`.
The multi-user `isolated` Ask Penge chat retains its separate, fail-closed
rootless deployment seam at `deploy/host/penge-chat.container.in`, which is not
deployable until the contracts and acceptance gates in the
[private Ask chat runbook](private-ask-chat.md) are resolved.
The host nginx configuration template, tracked at
`deploy/host/penge.nginx.conf` (substitute `penge.example.test` with your
deployment FQDN in `/etc/nginx/conf.d/` on the host, never in git), keeps TLS
and OAuth on the host, proxies API routes to `127.0.0.1:8001`, proxies the SPA
(including `/ask`) to `127.0.0.1:8082`, proxies `/ask/api/` to `127.0.0.1:8002/`
with SSE buffering and logging disabled, and explicitly denies `/ask/api/oauth/`.
The WebUI image is built with `VITE_PENGE_API_URL=same-origin` and
`VITE_PENGE_CHAT_BASE_URL=/ask/api/`, so browser requests return through the
same host and OAuth gate without baking operator domains into the image.

`podman-auto-update.timer` (enabled on the server, runs daily) resolves
`:main` to its current digest on each poll.
If the digest changed, it pulls the new image, restarts the container, and
watches the `HealthCmd` result.
An unhealthy new container is rolled back automatically to the previous
image; a healthy one stays.
(`Notify=healthy` in the quadlet makes systemd — and therefore
`podman-auto-update`'s success/rollback decision — wait for the first
`HealthCmd` result before treating a restart as started; without it,
Quadlet's default readiness signal fires as soon as the container process
starts, before health is known.)

Every (re)start, including auto-update-triggered ones, appends a
timestamped record of the digest that ended up running to the unit's
journal (`ExecStartPost` in the quadlet) — see "Finding the running
digest" below. This is the deploy log required for reproducibility: which
digest ran, and since when.

The GHCR packages (`penge/api`, `penge/web`, `penge/chat`) inherit public visibility from
the public `autoditac/Penge` repository, so the server pulls anonymously — no
registry credential is stored or rotated on the server for this path.
If the repository or its packages are ever made private, a read-only,
`read:packages`-scoped fine-grained PAT would need to be added to the
system's `containers-auth.json` (`podman login ghcr.io`); this is not
required today.

## Applying a quadlet change

1. Edit the applicable files in `deploy/host/`, open a PR, get it reviewed and
   merged (same DoD as any other change).
2. Copy the merged quadlets to `/etc/containers/systemd/` and merge any route
   changes from `deploy/host/penge.nginx.conf` into your host's `/etc/nginx/conf.d/`
   virtual-host file (root-owned, substituting your real FQDN for `penge.example.test`).
3. `systemctl daemon-reload`
4. Validate nginx with `nginx -t`, then restart the changed
   `penge-{api,web,chat}.service` units and reload nginx.
5. Confirm all containers report `healthy` with
   `podman inspect penge-api penge-web penge-chat --format '{{.Name}} {{.State.Health.Status}}'`.

## Provisioning `penge-chat` secrets and environment

Before starting `penge-chat.service` for the first time on a self-hosted server:

1. Provision a dedicated read-only PostgreSQL role (`penge_chat_ro`) in the
   finance database with explicit `SELECT` grants limited to the approved
   operational tables in `public` (excluding `bank_connection`,
   `alembic_version`, and any future/recreated tables in `public`) plus
   `analytics_staging` and `analytics_marts`. Do **not** set database-wide
   `ALTER DEFAULT PRIVILEGES` for role `penge`; instead, `dbt/dbt_project.yml`'s
   `on-run-end` hook automatically re-grants `USAGE` and `SELECT` on the target
   `*_staging` and `*_marts` schemas during direct and shadow-schema refreshes:

   ```sql
   CREATE ROLE penge_chat_ro LOGIN PASSWORD '<strong-random-password>';
   ALTER ROLE penge_chat_ro SET default_transaction_read_only = on;
   GRANT CONNECT ON DATABASE penge TO penge_chat_ro;
   GRANT USAGE ON SCHEMA public, analytics_staging, analytics_marts TO penge_chat_ro;
   GRANT SELECT ON TABLE
     public.account,
     public.entity,
     public.fx_rate,
     public.holding_snapshot,
     public.household_allocation,
     public.household_audit,
     public.household_category,
     public.household_classification,
     public.household_merchant,
     public.household_merchant_alias,
     public.household_payment_detail,
     public.household_payment_detail_link,
     public.household_rule,
     public.import_row,
     public.import_session,
     public.instrument,
     public.instrument_dk_abis_listing,
     public.merchant_reference,
     public.merchant_reference_alias,
     public.merchant_reference_generation,
     public.merchant_reference_refresh_state,
     public.pfa_payout_projection,
     public.pfa_policy_balance_observation,
     public.pfa_policy_contribution,
     public.pfa_policy_summary,
     public.price_history,
     public.transaction
   TO penge_chat_ro;
   GRANT SELECT ON ALL TABLES IN SCHEMA analytics_staging, analytics_marts TO penge_chat_ro;
   ```

2. Create `/etc/penge/penge-chat.env` (`root:root`, `0600`) with your external
   HTTPS origin (and optional model override):

   ```ini
   PENGE_CHAT_PUBLIC_APP_ORIGIN=https://penge.example.test
   ```

3. Create the read-only finance database URL secret and GitHub Copilot token
   secret (`uid=1000,gid=1000` is mounted by the Quadlet):

   ```bash
   umask 077
   podman secret create penge-chat-finance-db-url /secure/path/finance-readonly-db-url
   podman secret create penge-chat-github-token /secure/path/copilot-github-token
   sudo install -d -o 1000 -g 1000 -m 0755 \
     /var/lib/penge/chat/vault \
     /var/lib/penge/chat/knowledge \
     /var/lib/penge/chat/sim \
     /var/lib/penge/chat/tax
   ```

   Remove the temporary secret files immediately after `podman secret create`.
   Place your household simulation baseline JSON at
   `/var/lib/penge/chat/sim/baseline.json`, per-year tax holding specs at
   `/var/lib/penge/chat/tax/<year>.json`, and your private Open Knowledge Format
   (OKF) Markdown bundle under `/var/lib/penge/chat/knowledge/` (readable by
   UID/GID `1000`); the Quadlet mounts `/var/lib/penge/chat/{vault,knowledge,sim,tax}`
   read-only into `/data/{vault,knowledge,sim,tax}` inside `penge-chat`.
   To persist Ask Penge conversations indefinitely per `oauth2-proxy` user in
   PostgreSQL ([ADR-0076](../decisions/0076-ask-penge-persistent-history-okf-and-skills.md)),
   provision the dedicated chat database (`apps/chat/migrations`) with role
   `penge_chat_oauth` granted `SELECT, INSERT, UPDATE, DELETE` on
   `chat_oauth_link`, `chat_oauth_state`, `chat_conversation`, `chat_message`
   and `INSERT` on `chat_audit_event`, store its URL as a `0400` Podman secret,
   and set `PENGE_CHAT_DATABASE_URL_FILE` in `/etc/penge/penge-chat.env`.

## Scheduled Enable Banking and net-worth refresh

[ADR-0046](../decisions/0046-scheduled-enable-banking-net-worth-refresh.md)
adds a one-shot worker and timer:

- `deploy/host/penge-net-worth-refresh.service`
- `deploy/host/penge-net-worth-refresh.timer`

The timer runs at 02:17, 08:17, 14:17, and 20:17 in the host's local time,
plus a randomized delay of up to 15 minutes.
Missed runs fire after the host returns because the timer is persistent.

The worker executes inside the running, health-gated API container and
therefore uses its database environment, `penge-eb-key` secret, network, and
exact deployed image digest. No credentials belong in the tracked units.
`PENGE_REFRESH_STATE_DIR=/var/lib/penge-refresh` aligns API syncs, legacy bank
sync CLIs, and the scheduled worker with the same lock and pending marker.

## Household proxy routing

The tracked `deploy/host/penge.nginx.conf` routes household API
children (for example `/household/transactions`) and `/vendors` endpoints to
the API upstream while keeping bare `/household` and `/household/` on the SPA.
Both upstreams retain the same OAuth authentication gate.
Household tab URLs overlap API endpoints.
Requests accepting `text/html` select the SPA so direct tab navigation and
reload work; JSON fetches select the API.
This content negotiation applies only to household children, not legacy API
or vendor paths.
The API routing block sends `Vary: Accept` on all responses, including 304,
so caches cannot reuse a document response for a JSON fetch at the same URL.
It also sets `proxy_read_timeout 300s` and `proxy_send_timeout 300s` so
long-running synchronous endpoints such as `POST /meta/refresh` (dbt shadow
build + promotion) and multi-account bank syncs do not hit nginx's 60-second
default and return HTTP 504.
An HTTP 200 with `text/html` from a household API request indicates SPA fallback,
not a valid API response.
After installing the tracked configuration, validate with `nginx -t` before
reloading nginx and verify Transactions through the authenticated browser.
Keep a copy of the previous host configuration for rollback.
Direct loopback API checks alone do not verify public proxy routing.

The template also exempts seven exact static brand and PWA metadata files
(`/manifest.webmanifest`, `/favicon.svg`, `/favicon.ico`,
`/apple-touch-icon.png`, `/icon-192.png`, `/icon-512.png`, and
`/icon-maskable-512.png`) from `auth_request` so Android and iOS can fetch
them without session cookies during Home Screen installation
([ADR-0078](../decisions/0078-progressive-web-app-installability.md)).
Inside `penge-web`, those exact paths use `try_files $uri =404` so a missing
asset never falls back to `index.html`, and `/sw.js` remains authenticated.

## Scheduled public merchant-reference refresh

The public-only NSI refresh uses a separate daily systemd timer and runs inside
the same health-gated API container:

- `deploy/host/penge-merchant-reference-refresh.service`
- `deploy/host/penge-merchant-reference-refresh.timer`

It checks the npm registry release metadata each day and downloads the exact
versioned package only when it differs from the active generation.
The worker verifies package integrity, license notice, release/catalog version,
and the complete catalog before promoting it.
The active generation remains available on network, validation, or database
failure; the API reports `stale` when a previous generation exists and
`failed` when no validated generation has ever been installed.

### Enable the public reference timer

After the PR is merged and the API image containing the worker is deployed:

```bash
sudo install -o root -g root -m 0644 \
  deploy/host/penge-merchant-reference-refresh.service \
  deploy/host/penge-merchant-reference-refresh.timer \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now penge-merchant-reference-refresh.timer
sudo systemctl list-timers penge-merchant-reference-refresh.timer --no-pager
```

The timer runs once daily at 03:17 local time with up to 15 minutes of
randomized delay and is persistent across host downtime.
Change `OnCalendar` in the tracked timer unit to configure its schedule.

### Inspect or run

```bash
sudo podman exec penge-api penge-refresh-merchant-reference --dry-run
sudo systemctl start penge-merchant-reference-refresh.service
sudo journalctl -u penge-merchant-reference-refresh.service -n 100 --no-pager
curl --fail --silent http://127.0.0.1:8001/vendors/reference-index/status
```

The worker shares `/var/lib/penge-refresh/refresh.lock` with other guarded
writers, does not call a per-merchant remote lookup, and does not transmit
transaction or household data.
The response status endpoint reports the active release/checksum, last attempt
and success times, source attribution, record count, and sanitized error code.
See the [connector page](../connectors/merchant-reference.md) for scope and
source limitations.

### Install and enable

After the PR is merged and the health-gated API update has deployed the worker:

```bash
sudo install -d -o 1000 -g 1000 -m 0700 /var/lib/penge/refresh
sudo rm -f /etc/containers/systemd/penge-net-worth-refresh.container
sudo install -o root -g root -m 0644 deploy/host/penge-api.container \
  /etc/containers/systemd/
sudo install -o root -g root -m 0644 \
  deploy/host/penge-net-worth-refresh.service \
  deploy/host/penge-net-worth-refresh.timer \
  /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart penge-api.service
sudo systemctl enable --now penge-net-worth-refresh.timer
sudo systemctl list-timers penge-net-worth-refresh.timer --no-pager
```

Reinstalling `deploy/host/penge-api.container` mounts the state volume, and the
API restart applies it before the timer is enabled. The host directory owns
the cross-process advisory lock and must be writable by the image's UID/GID
1000 runtime user.

### Controlled manual execution

First verify eligibility without calling Enable Banking or dbt:

```bash
sudo podman exec penge-api penge-refresh-net-worth --dry-run \
  --lock-file /var/lib/penge-refresh/refresh.lock \
  --pending-refresh-file /var/lib/penge-refresh/pending \
  --dbt-project-dir /app/dbt --dbt-profiles-dir /app/dbt
```

Then perform one controlled sync and dbt refresh and inspect its summary:

```bash
sudo systemctl start penge-net-worth-refresh.service
sudo journalctl -u penge-net-worth-refresh.service -n 100 --no-pager
```

Do not start it while another run is active:

```bash
sudo systemctl is-active penge-net-worth-refresh.service
```

### Logs and diagnosis

```bash
sudo journalctl -u penge-net-worth-refresh.service --since today --no-pager
sudo systemctl status penge-net-worth-refresh.service --no-pager
sudo systemctl list-timers penge-net-worth-refresh.timer --no-pager
```

Every run writes structured JSON log lines to stderr and one concise JSON
summary to stdout.
The summary reports eligible/successful/failed connection counts,
`data_changed`, `dbt_status`, and sanitized per-connection outcomes.
Manual **Sync now** requests use the same lock and pending marker, so their
writes are included by the next scheduled dbt refresh.
Staged import commits also use this guard, preventing a dbt build from reading
a partially committed multi-row import.
The WebUI's **Refresh analytics** button (`POST /meta/refresh`) takes the same
lock and marker but skips Enable Banking entirely — it only rebuilds and
promotes dbt, so use it to pull a scheduled refresh forward after a manual
import or connection sync without waiting up to six hours for the timer.

- `skipped_no_changes` is healthy: the upstream rows matched Postgres.
- `failed_connections > 0` means inspect the connection's `last_error` in the
  UI; other eligible connections still ran, and transient failures remain
  eligible for the next timer run.
- `dbt_status=failed` means raw writes committed, but the prior
  `analytics_marts.mart_net_worth_daily` remains available.
  The `/var/lib/penge/refresh/pending` marker makes every later run retry dbt
  until it succeeds; do not remove it manually.
- `could not persist pending refresh marker` means the affected connection was
  not synced, preventing untracked raw writes. Repair ownership or free space
  under `/var/lib/penge/refresh` before retrying.
- `refresh lock is already held` means another manual or timed invocation is
  running; do not delete the lock file, wait for that process.
- `POST /meta/refresh` returning `503` means the same lock is already held by
  the scheduled worker, a connection sync, an import commit, or another
  manual trigger, or that the durable pending marker could not be persisted.
  The WebUI surfaces this as a notification; retry lock contention shortly,
  but repair ownership or free space for a marker-persistence failure.
  A `502` means the shadow dbt build or promotion failed; the live marts are
  unchanged and the pending marker is preserved — or created moments before
  the failure, if none existed yet — so the state directory is not expected
  to stay empty after a `502`, and the next scheduled run retries normally.
- A startup error about the key or database means the worker did not receive
  the API environment/secret; compare the installed worker and API units.

After a successful changed run, verify the API and current mart date:

```bash
curl --fail --silent http://127.0.0.1:8001/meta/freshness
sudo podman exec penge-db \
  psql -U penge -d penge -Atc \
  'select max(as_of) from analytics_marts.mart_net_worth_daily'
```

The loopback endpoint bypasses the public OAuth proxy but remains reachable
only from the trusted server host.

### Disable and rollback

Disable future runs without changing the API:

```bash
sudo systemctl disable --now penge-net-worth-refresh.timer
```

If a worker image is faulty, keep the timer disabled and roll the API image
back by digest using the existing procedure below. Because the worker executes
inside `penge-api`, it automatically uses the same health-gated or rolled-back
digest; it never pulls a mutable tag independently.
Reinstall the previous tracked unit if its command or mounts changed, run
`systemctl daemon-reload`, execute one manual run, and only then re-enable the
timer.

Disabling or rolling back the worker does not revert raw ingestion writes.
A failed dbt validation/build leaves the previous net-worth mart in service;
the next successful run incorporates the already committed raw rows.

## Manual / immediate update

To pull the current `:main` image right away instead of waiting for the
daily timer:

```bash
sudo podman auto-update
```

Use `sudo podman auto-update --dry-run` first to see what *would* update
without making changes.

## Finding the running digest

```bash
journalctl -u penge-api.service -u penge-web.service -u penge-chat.service -g 'digest=' --no-pager | tail -20
```

Each line looks like:

```text
penge-web deploy: 2026-09-20T19:30:00+02:00 digest=sha256:28beeef4...
```

The digest is the exact, immutable manifest digest GHCR resolved `:main` to
at that moment — it identifies the build precisely, independent of any tag
ever being reused or repointed.

## Migration coordination

Auto-deploy only replaces container images; it never runs Alembic.
A merge that changes both the schema and the API in the same PR
can therefore roll out to the server **before** its migration has been
applied, because the image update and the DB migration are not gated on
each other.

**Contract:** any PR that requires a new migration to be applied before its
API changes can run correctly must not rely on auto-deploy ordering.
Instead:

- Prefer the expand/contract pattern: land the migration (additive,
  backward-compatible with the *currently deployed* API) in its own PR
  first, apply it to the server (see below), confirm the running `:main`
  image still works against the new schema, and only then merge the PR
  that starts relying on it. Drop/narrow migrations (the "contract" step)
  follow once no deployed image reads the old shape anymore.
- If a single PR cannot reasonably be split that way, apply the migration
  to the server **manually, before merging**, using the workstation-over-SSH-tunnel
  method already documented in the
  [Enable Banking consent runbook](enable-banking-consent.md) (`DATABASE_URL=... uv run --group db alembic upgrade head`
  against the tunnelled host Postgres) -- the server has no repo checkout to
  run Alembic locally.

This is a manual, reviewed step by design: schema changes already require
a working `downgrade()` and (for destructive changes) an ADR per
`.github/instructions/migrations.instructions.md`; adding unattended
migration execution to the auto-update path would let an unreviewed
schema change run against production with no human in the loop, which is
a larger change warranting its own ADR if ever pursued.

## Rollback

Auto-update already rolls back automatically on a failed health check (see
above).
For a manual rollback — e.g. `:main` is healthy but produces wrong
application behaviour — pin the quadlet directly to the last known-good
**digest** from the journal (not a tag, so no lookup or guesswork is
needed):

1. Find the last known-good digest with the `journalctl` command above
   (the entry from before the bad deploy).
2. On the server, edit the affected `penge-{api,web,chat}.container` file and change
   its `Image=...:main` reference to `Image=...@<digest>` (for example,
   `ghcr.io/autoditac/penge/web@sha256:28beeef4...`).
3. Run `systemctl daemon-reload` and restart the affected service.

Pinning to a digest also **stops** `AutoUpdate=registry` from doing
anything further (a fixed digest never changes), which is exactly what you
want while investigating a bad release.
Revert `Image=` back to `:main` (and reload/restart) once the fix has
merged and republished, to resume automatic updates.

## Scope

This covers the `penge-api`, `penge-web`, and `penge-chat` containers.
PostgreSQL remains a host-managed quadlet pinned to a versioned image digest;
database upgrades follow the migration procedure above and are never automatic.
