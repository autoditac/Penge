# Enable Banking consent (production)

The PSD2 connectors ([GLS](../connectors/gls.md),
[Evangelische Bank](../connectors/evangelische-bank.md),
[Lunar](../connectors/lunar.md),
[Wise](../connectors/wise.md)) obtain account access through Enable
Banking's PSU-driven consent flow.
Enable Banking's **production** application rejects
`http://localhost:8765/callback` because production redirect URLs must
use HTTPS.

Penge runs behind `https://penge.example.test` (TLS terminated by
nginx on the self-hosted server, all application routes gated by oauth2-proxy with
Google OIDC).
The consent redirect is served from a dedicated **un-gated** path.

## Why the callback is un-gated

After the PSU approves consent at the bank, the ASPSP redirects the
browser to the registered redirect URL with `?code=<CODE>&state=...`.
This is a top-level navigation initiated by the bank, so it can arrive
without a Penge/Google session cookie.
If the callback sat behind the Google auth gate, the redirect would be
bounced to a Google login and the `code` would be lost.

The callback therefore lives at a single un-gated location:

```text
https://penge.example.test/eb/callback
```

It serves a static landing page only.
The page reads the `code` query parameter and displays it for
copy/paste; it never exchanges the code.
Exposing the page without auth is safe: the authorization code is
single-use, short-lived, and useless without the connector's private
RSA key, which lives only on the machine that runs the CLI.

The remaining routes (`/`, `/accounts`, the SPA assets, the API) stay
behind the Google login wall.

## Registering the redirect URL

In the Enable Banking **production** application, add your deployment's exact
value to the allowed redirect URLs:

```text
https://penge.example.test/eb/callback
```

The Enable Banking application is shared across all PSD2 connectors, so
this single redirect URL covers GLS, Evangelische Bank, Lunar, and Wise.

### Restricted-mode applications (`Linked accounts`)

Owner-operated Enable Banking production applications run in
**Restricted** mode (*"Only linked accounts can be accessed"*). Before
authorizing a newly added bank account in Penge, link it once in the
Enable Banking Control Panel under **Linked accounts** using the same
ASPSP country registered in Penge (`Germany` for GLS, Evangelische
Bank, Wise, and PayPal; `Denmark` for Lunar). If an account is not
listed under **Linked accounts**, Enable Banking still returns
`status: "AUTHORIZED"` after bank approval, but strips the account from
the session (`accounts: []`), causing sync to fail with
`no accounts to sync on this session`.

## Running the consent flow

Run the connector CLI from the machine that holds the Enable Banking
private key (the workstation), passing the hosted callback:

```fish
penge-gls link --redirect-url https://penge.example.test/eb/callback --days 180
# → prints { "consent_url": "...", "authorization_id": "..." }
```

1. Open `consent_url` in a browser and approve at the bank.
2. The bank redirects to `https://penge.example.test/eb/callback?code=<CODE>&state=...`.
3. The callback page shows `<CODE>` with a copy button.
4. On the CLI machine, exchange it:

   ```fish
   penge-gls authorize --code <CODE>
   ```

5. Save the printed `session_id` and sync:

   ```fish
   set -gx GLS_SESSION_ID <session_id>
   penge-gls sync --entity-name "Your Name" --days 365
   ```

Substitute `penge-ebank`, `penge-lunar`, or `penge-wise` for the other ASPSPs; the
redirect URL is identical.

## nginx configuration

The un-gated location is defined in `deploy/host/penge.nginx.conf`
(installed to `/etc/nginx/conf.d/` on the self-hosted server):

```nginx
location = /eb/callback {
    root  /var/www/penge-eb;
    try_files /index.html =404;
    add_header X-Robots-Tag "noindex, nofollow" always;
    add_header Cache-Control "no-store" always;
    # The redirect carries a single-use ?code=... in the query string;
    # keep it out of the access log.
    access_log off;
}
```

It is declared **before** the auth-gated `location /` so the exact
match wins and the page is reachable without a Google session.
The landing page lives at `/var/www/penge-eb/index.html`.
Access logging is disabled for this location and a `no-store` cache
header is sent, which reduces how often the `code` in the query string
is persisted on the server side. These are mitigations, not
guarantees: `no-store` is an advisory caching directive and does not
affect logging, and the full callback URL should still be treated as
sensitive — browser history, upstream proxies, and the bank's own logs
may record it. The `code` is single-use and short-lived, so the
practical exposure is small, but do not paste the URL into shared
tools.

## In-app consent flow (Penge UI)

The same dance is available from the **Connections** page in the Penge
UI (ADR-0040). It removes the need to run a CLI on the workstation and,
crucially, **persists the EB session** so re-syncs do not require fresh
SCA until the consent expires (~180 days).

Flow on the page:

1. **Start a consent** — pick the bank and the person the accounts
   belong to. Penge returns the bank's `consent_url`, the `state`, and
   the `valid_until` date.
2. Open the consent URL, approve at the bank, and copy the `code` (and
   `state`) shown on the un-gated `/eb/callback` page.
3. **Authorize** — paste the `code` (and `state`). Penge exchanges it
   for a session and stores it in the `bank_connection` table.
4. **Sync now** — pull transactions and balances into Postgres. Re-syncs
   reuse the stored session; no new consent is needed until it expires.

Every failed link/authorize/sync records a sanitised `last_error`
(step, status code, EB error code, message, timestamp) that is shown
inline on the connection card — so a `422 ALREADY_AUTHORIZED` is never
silent.

### Renewing an expired consent

Consents expire after about 180 days.
The connection list shows such a connection as `expired`, even before the
next sync attempt, because the scheduled refresh skips it without calling
the bank.
Cards whose consent is unusable or expires within 30 days highlight
**Renew consent**.

1. Click **Renew consent** on the connection card.
2. **Start consent** opens a new consent for the same connection.
3. Open the consent page, approve at the bank, and paste the `code`.
   The `state` is filled in.
4. **Authorize**, then **Sync now**.

Renewal keeps the connection, its accounts, owner overrides and history
([ADR-0064](../decisions/0064-enable-banking-account-identity.md)).
Do not start a new link for a bank that is already connected; it creates
a second connection.

While a renewal is pending, the card shows `linking`.
**Sync now** still uses the previous session if it is valid, but the
scheduled refresh skips the connection until the renewal is authorized.
An abandoned renewal stays `linking`; finish it later with
**Restart consent**.

If a sync fails with *cannot attach the new consent to one account
unambiguously*, two existing
accounts share too many transactions to tell which one the bank account is.
No account was created.
Merge or remove the duplicate account before syncing again.

### PayPal Germany

The Connections page also lists **PayPal (DE)** for a personal PSU.
Its role is **detail-only**: syncing must not create a PayPal cash account,
wallet balance, or independent household transaction.
PayPal details enrich checking transactions only after an explicit approved
link; unmatched details remain review-only.
The signed bank movement stays authoritative for amount, currency, and date.
See the [PayPal connector notes](../connectors/paypal.md) for the source
fields and unverified capabilities.

### Will every import require consent?

No. Consent (SCA) is required only the first time and again when the
stored session expires or is revoked. Normal re-syncs reuse the
persisted session id. Renew an expired consent from its card as described
above.

## Enabling the feature on a self-hosted server

The connections surface is **feature-gated**. The Enable Banking RSA
private key signs every request, so it must live where the API runs.
The read-only server API ships **without** the key, so the endpoints return
`503` and the UI shows a "disabled in this deployment" note until the
key is mounted.

To enable on the server:

1. Mount the EB private key into the `penge-api` container as a podman
   secret (do **not** bake it into the image):

   ```bash
   podman secret create penge-eb-key /secure/path/enablebanking-app-key.pem
   ```

   and reference it from the `penge-api.container` quadlet:

   ```ini
   Secret=penge-eb-key,type=mount,target=/run/secrets/penge-eb-key,mode=0400,uid=1000,gid=1000
   ```

   The `uid=1000,gid=1000` is **required**: the API process runs as the
   non-root `penge` user (uid 1000) inside the container, but a podman
   secret mount defaults to `root:root 0400`. Without the explicit
   `uid`/`gid`, the app cannot read the key and every EB call (e.g.
   `POST /connections/link`) fails with HTTP 500 and
   `PermissionError: [Errno 13] Permission denied: '/run/secrets/penge-eb-key'`
   in the container log.

2. Set the connection environment in `/etc/penge/penge-api.env` on the host
   (referenced via `EnvironmentFile=/etc/penge/penge-api.env`):

   ```ini
   ENABLEBANKING_APPLICATION_ID=00000000-0000-0000-0000-000000000000
   PENGE_EB_REDIRECT_URL=https://penge.example.test/eb/callback
   ```

   (`ENABLEBANKING_KEY_PATH=/run/secrets/penge-eb-key` is already set in
   `deploy/host/penge-api.container`.)

3. The API also needs a **write** database URL (the connections surface
   writes accounts, transactions, and snapshots), not the read-only
   role used for the analytics marts.

4. Apply the database migration that backs the connections store
   (`0006_add_bank_connection`). The server has no Python/repo checkout, so run
   Alembic from a workstation over the SSH tunnel:

   ```bash
   DATABASE_URL=postgresql+psycopg://penge:<pw>@127.0.0.1:15433/penge \
     uv run --group db alembic upgrade head
   ```

   Without the `bank_connection` table, `GET /connections` returns `500`
   (`UndefinedTable`, the `sqlalche.me/e/20/f405` error) even though
   `GET /connections/aspsps` already works.

5. Restart the container (`systemctl restart penge-api` for the system
   quadlet; `--user` for a rootless unit). The Connections page should
   now list the available banks instead of the disabled note.

To keep the public instance off regardless of key presence, set
`PENGE_CONNECTIONS_ENABLED=false`.

### Deploy gotcha: stale CNI port-forward rules

The API image installs the `enablebanking` dependency group (pyjwt) — the
connections router imports the Enable Banking client at module load, so an
image missing that group crash-loops at startup (`ModuleNotFoundError: No
module named 'jwt'`). CI boots the built image to guard against this
(issue #232). If the container *did* crash-loop on the server, podman's CNI
backend can leave orphaned `iptables` DNAT rules pointing at dead
container IPs, so `127.0.0.1:8001` keeps refusing connections even after a
healthy container is up. Stop the service, delete the stale
`CNI-DN-*`/`CNI-HOSTPORT-DNAT` rules for the published port, then start
fresh so exactly one DNAT rule is recreated.
