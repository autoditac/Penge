# Private Ask Penge chat deployment

This runbook owns only packaging, deployment, and acceptance for the private Ask Penge chat in #342.
Application, WebUI, MCP source-coverage, and foundational security contracts belong to #343–#346.
See [ADR-0054](../decisions/0054-private-ask-chat-deployment.md).

## Current status: multi-user OAuth seam blocked and fail closed

Do not deploy the multi-user `isolated` chat mode from this seam (`ADR-0059` ships single-owner `local` mode separately via `deploy/host/penge-chat.container`).

- `apps/chat/Containerfile` builds `ghcr.io/autoditac/penge/chat`, while the multi-user `.in` templates below remain intentionally unresolved.
- `deploy/host/penge-chat.container.in` is intentionally non-loadable.
- `deploy/host/penge-chat.nginx.conf.in` is intentionally non-loadable.
- `deploy/host/penge-chat-db-role.sql.in` is intentionally non-executable.
- The active nginx configuration returns `404` for `/ask/api/oauth/` and disables access and error logging on `/_penge_chat_auth`, `/ask`, `/ask/api/`, and `/ask/api/oauth/`, so a late or replayed OAuth callback cannot write its `code` or `state` to nginx logs.
- `deploy/host/validate-private-ask-chat.sh --ready` must fail while any `@@...@@` token remains.
- Even with all tokens resolved, `--ready` fails until container connectivity and isolation evidence are reviewed.
- #346 has fixed the backend environment and credential-file names recorded below; immutable oauth2-proxy subject extraction and the nginx mounted-secret include mechanism remain unproven, so their activation tokens stay unresolved.
- The agreed external API base is `/ask/api/`, with `VITE_PENGE_CHAT_BASE_URL=/ask/api/`; `PENGE_CHAT_PUBLIC_API_BASE` is the external HTTPS URL ending in `/ask/api/`, while `PENGE_CHAT_PUBLIC_APP_ORIGIN` is the HTTPS origin only.
- Internal routes are `GET /v1/auth/status`, `GET /oauth/github/start`, `GET /oauth/github/callback`, `DELETE /v1/auth/github`, `POST /v1/chat` (SSE, body `{"question", "language"?: "en" | "de"}`), `POST /v1/chat/stop`, and quota-free `/health`.
- The external OAuth callback must remain `/ask/api/oauth/github/callback`; the web SPA retains `/ask`, only `/ask/api/` proxies to chat with the prefix stripped, and no root-level OAuth route may be exposed.
- Nginx must overwrite lowercase-equivalent `x-penge-auth-issuer`, `x-penge-auth-subject`, and `x-penge-proxy-secret`; mutable user, email, login, and client-ID forwarding is not an identity contract. Keep immutable-subject extraction and proxy-secret include tokens unresolved until the integrated proxy, backend, and WebUI behavior is demonstrated and reviewed.
- No multi-user host deployment or authorized two-account live acceptance has been performed for this deployment seam.

The secure seam check is available through the repository task runner:

```bash
just private-ask-chat-deploy-check
```

It proves only that the unresolved deployment remains closed.
It is not deployment or acceptance evidence.

## Fixed security contract

The #345 architecture contract fixes these requirements:

- `@github/copilot-sdk` is exactly version `1.0.16`.
- The SDK runs in `mode: "empty"`.
- `PENGE_CHAT_MODEL=hydrafusion` is exact and has no fallback.
- Each Penge identity links a separate GitHub account and Copilot entitlement.
- Penge MCP runs only as a process-local stdio child.
- Default, shell, filesystem, arbitrary SQL, web-fetch, mutation, and public MCP tools are absent.
- Answers are explanation-first and grounded in typed, bounded, read-only evidence.
- Production remains disabled until HydraFusion entitlement is verified externally for each authorized identity without recording private prompt or response content.

The stable model assignment is tracked in `deploy/host/private-ask-chat.contract.env.in`.
Unknown environment names remain tokens instead of guessed defaults.
The backend's required runtime paths (`PENGE_CHAT_MCP_WORKING_DIRECTORY`, `PENGE_CHAT_MCP_DUCKDB_PATH`, `PENGE_CHAT_MCP_VAULT_ROOT`, `PENGE_CHAT_MCP_LOG_DIR`, `PENGE_CHAT_COPILOT_BASE_DIRECTORY`) are assigned with unresolved container-path tokens.
`--ready` requires each to be a normalized absolute container path; the reviewer must confirm the read-only image layout and that any writable log or Copilot directory is ephemeral, mounted by the approved Quadlet, and holds no transcripts.
The rootless service also requires `%h/.config/penge/private-ask-chat.approval.manifest`.
Do not create that manifest until the [pre-deployment artifact approval](#pre-deployment-artifact-approval) evidence is complete and an identified reviewer records an approving GitHub review.
The reviewer must sign the complete manifest; record [post-deployment live acceptance](#post-deployment-live-acceptance) separately after installation.

## Packaging and CI gate

`.github/workflows/private-ask-chat-deployment.yml` runs deployment tests and the seam validator.
CI requires the unresolved seam to remain non-deployable until the release workflow publishes an attested image digest.
It must not infer readiness merely from the presence of `apps/chat/package.json`.
When the image integration lands, replace the seam step with an explicit dependency on the image build/attestation job and pass that job's exact digest as `PENGE_CHAT_IMAGE_DIGEST` to `--ready`.
The ready gate then requires all of the following:

1. All Quadlet, nginx, database, and environment contract tokens except the deployment-time image digest are resolved.
2. `apps/chat/Containerfile` exists.
3. Every base image is pinned by digest.
4. The committed `pnpm-lock.yaml` is used with `--frozen-lockfile`.
5. `apps/chat/package.json` pins `@github/copilot-sdk` exactly to `1.0.16`.
6. The repository image workflow builds, scans, publishes, and attests the chat image, then supplies its exact digest as `PENGE_CHAT_IMAGE_DIGEST` to `--ready`.

Do not weaken the gate to make an integration branch green.
Integrate the exact dependent contracts instead.

## Rootless ownership model

The chat is deliberately different from the existing root-managed API and WebUI Quadlets.
It runs as a dedicated unprivileged host account and is managed with `systemctl --user` and rootless `podman`.
The installer deliberately uses `$HOME/.config` for both rendered files and Quadlet `%h/.config` references; it does not honor `XDG_CONFIG_HOME`.

A root administrator must enable and verify lingering once for the dedicated account so its user manager starts at boot and survives logout:

```bash
sudo loginctl enable-linger penge-chat
loginctl show-user penge-chat --property=Linger --value
```

The verification output must be exactly `yes`.
This is host provisioning, not an action performed by this PR.

The final rendered unit belongs at:

```text
~/.config/containers/systemd/penge-chat.container
```

The template publishes no TCP port and mounts a dedicated host directory for the chat Unix socket.
It requires exactly one reviewed, dedicated rootless Podman network; host, none, default, bridge, and the shared Podman network names are rejected.
Create and verify that network as the rootless service account before installation.
The socket directory must be service-owned, mode `2750`, with a group shared only with the intended nginx identity; the socket is mode `0660`.
Only the trusted service identity may modify the socket directory; nginx has traversal and connect permission, never directory write permission.
The host bind-mount source and all ancestors must prevent untrusted replacement of the directory, and no untrusted process may share the service UID.
Node removes its bound pathname during normal shutdown, so this exclusive-writer invariant must hold for the entire service lifetime, not just at startup.
Verify actual rootless UID/GID mapping and nginx group access; `keep-id` alone does not establish either.
Use SELinux `:z` only if required and approved by the host policy; verify effective access and isolation without disabling confinement.
Do not install or activate until nginx-to-socket connectivity, same-network peer TCP denial, and absence of published ports are demonstrated.
Startup and installation reject any existing socket path, including a live listener; do not infer staleness from its owner or file type.
For recovery, first verify all service processes and listeners are stopped, then have an authorized operator remove the identified stale socket before retrying.
It has no public MCP, Copilot runtime, database, raw-tool, health, or metrics port.
It uses a read-only root filesystem, a bounded temporary filesystem, default SELinux confinement, no new privileges, and no Linux capabilities.
There is no persistent transcript volume; OAuth data belongs in the separate chat database.

The installer refuses root execution, mutable tags, wildcard binds, missing secrets, missing or stale approval, unsafe ownership or permissions, and unresolved contract tokens.
Once the contracts are resolved and reviewed, render an exact image digest without the `sha256:` prefix:

```bash
deploy/host/install-private-ask-chat-quadlet.sh \
  0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
```

This example digest is synthetic and must never be deployed.
The installer only renders the unit and reloads the user manager; the template has no `[Install]` section and does not enable or start the service.
Any future boot wiring requires a separately reviewed template and a newly signed approval manifest.

### Reviewed approval manifest

The contract environment, approval manifest, and detached `private-ask-chat.approval.manifest.sig` must:

- be regular files, not symlinks;
- be owned by the dedicated rootless service UID; and
- use exactly mode `0400` or `0600`.

`/etc/penge/private-ask-chat-reviewers.allowed_signers` is a separate root-owned trust root with mode `0444` or `0644`.
It maps approved reviewer identities to their SSH signing keys and is never writable by the service account.

The version-1 manifest contains exactly one value for each field:

```text
version=1
decision=approved
reviewed_by=<GitHub reviewer login>
review_reference=https://github.com/autoditac/Penge/pull/<number>#pullrequestreview-<id>
image_digest=<64 lowercase hexadecimal characters>
contract_env_sha256=<sha256>
quadlet_template_sha256=<sha256>
rendered_quadlet_sha256=<sha256>
nginx_template_sha256=<sha256>
database_template_sha256=<sha256>
contract_env_template_sha256=<sha256>
```

The reviewer calculates the hashes from the exact files and rendered Quadlet they reviewed.
The identified reviewer signs the complete manifest with the `penge-private-ask-chat-approval` SSH signature namespace.
The installer verifies that detached signature against the root-owned allowed-signers file and the manifest's `reviewed_by` principal.

```bash
ssh-keygen -Y sign \
  -f /secure/reviewer-key \
  -n penge-private-ask-chat-approval \
  ~/.config/penge/private-ask-chat.approval.manifest
```

The installer rejects missing, duplicate, unknown, empty, malformed, or mismatched fields.
The private environment file must match the fully resolved, reviewed environment template byte for byte; missing, duplicate, reordered, or additional assignments are rejected even when their file hash appears in the manifest.
The installer snapshots the source before validating it, verifies the copied bytes against the signed hash, and atomically places that copy at a private hash-addressed path.
The rendered Quadlet references only that snapshot; the service account and its private directories must remain trusted against concurrent modification.
The approval manifest and its detached signature are likewise copied once into private snapshots, and both signature verification and every approval check read those same bytes.

Any image digest, environment, Quadlet, nginx, database, or environment-template change invalidates the manifest.
Create a new manifest and obtain a new review; never update hashes under an old review reference.

## Versioned Podman secrets

Do not update a Podman secret in place.
Create a new versioned secret, switch the reviewed Quadlet contract, restart, verify, and only then retire the old version.

The final unit requires six distinct rootless secrets:

- GitHub client secret; `PENGE_CHAT_GITHUB_CLIENT_ID` is non-secret configuration.
- A versioned AES-GCM token-encryption keyring.
- The identity pepper.
- The nginx-to-chat proxy secret.
- The least-privilege chat database URL.
- The read-only finance MCP database URL.

The backend's secret payload formats are documented in `apps/chat/README.md`; deployment-specific mount targets remain unresolved tokens.
The image-owned container UID/GID and rootless network topology also remain unresolved rather than assuming UID `1000` or host-loopback database access.
Create secrets only as the dedicated chat account and only after those contracts are reviewed:

```bash
umask 077
podman secret create penge-chat-github-client-secret-v2 /secure/path/github-client-secret-v2
podman secret create penge-chat-token-keyring-v2 /secure/path/token-keyring-v2
podman secret create penge-chat-identity-pepper-v2 /secure/path/identity-pepper-v2
podman secret create penge-chat-proxy-secret-v2 /secure/path/proxy-secret-v2
podman secret create penge-chat-database-url-v2 /secure/path/database-url-v2
podman secret create penge-chat-finance-mcp-database-url-v2 /secure/path/finance-mcp-url-v2
```

Never pass a secret value on the command line, in an environment variable, or through shell history.
Delete the source file from the host staging location after confirming the rootless secret exists.

### AES-GCM key rotation

1. Back up the active keyring through the approved encrypted secret-backup channel.
2. Create a new keyring version containing the old decrypt-only key and the new active encrypt key.
3. Change the reviewed Quadlet secret reference without deleting the old Podman secret.
4. Restart the user service and verify old tokens decrypt while all newly written tokens carry the new key version.
5. Run the #346 migration or re-encryption procedure and verify no rows retain the old key version.
6. Exercise rollback with the prior image and compatible dual-key keyring.
7. Retire the old key from the keyring and remove the old Podman secret only after the rollback window closes.

The infrastructure change does not define keyring JSON, ciphertext, nonce, or migration formats.
Those are backend contracts and must not be inferred here.

### OAuth client rotation and unlinking

Create a new versioned OAuth secret and update the GitHub callback configuration before switching the Quadlet reference.
Keep the previous secret until callback, state, PKCE, refresh, and separate-user tests pass.

Account unlinking must revoke the GitHub grant where supported and delete only that identity's OAuth-link rows.
It must not remove another user's link, finance data, audits, or shared source data.
Use the backend-owned unlink operation; do not manipulate ciphertext manually.

## Dedicated OAuth database and least-privilege role

`deploy/host/penge-chat-db-role.sql.in` remains non-executable while deployment-specific identifiers are unresolved.
The resolved template must target a dedicated chat OAuth database and abort when connected to any other database.
The resolved SQL may grant only:

- `CONNECT` on the dedicated chat OAuth database.
- `USAGE` on the `public` OAuth-link schema.
- `SELECT`, `INSERT`, `UPDATE`, and `DELETE` on `chat_oauth_link` and `chat_oauth_state`.
- `INSERT` only on `chat_audit_event`.
- `USAGE` and `SELECT` only on `chat_audit_event_id_seq`.

It must not grant schema creation, default privileges, sequence-wide access, finance or analytics reads, transcript storage, MCP access, ownership, role inheritance, or superuser capabilities.
The resolved role creation must target the same role that receives `CONNECT`, which must be the backend's fixed runtime role `penge_chat_oauth`, and explicitly specify `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`.
An optional `PASSWORD` must be a single-quoted `SCRAM-SHA-256` verifier that ends the statement; plaintext passwords, comments, and any further role options such as `REPLICATION`, `IN ROLE`, or `CONNECTION LIMIT` are rejected.
Its `PUBLIC` revocations apply only inside that dedicated database.
Chat deployment must not change the shared Penge finance database or any API, dbt, ingestion, migration, backup, or maintenance role privileges.
Provision, migrate, back up, restore, and roll back this dedicated OAuth database outside the finance Alembic chain.
The dedicated migration entry point is `apps/chat/alembic.ini`.
The long-lived container reads `PENGE_CHAT_DATABASE_URL_FILE` as `penge_chat_oauth`; a one-shot migration runner reads the distinct `PENGE_CHAT_MIGRATION_DATABASE_URL_FILE`, and the finance MCP reads the separate `PENGE_DB_URL_FILE`.
Never mount or inherit the migration-owner credential in the long-lived chat container.
The validator reads the role statement from the protected SQL file; never pass password verifiers in process arguments or record them in evidence.

The deployment order is:

1. Create the dedicated database and its one-shot migration owner.
2. Run the dedicated Alembic upgrade with the one-shot migration-owner credential.
3. Apply the reviewed role SQL, which creates the `penge_chat_oauth` runtime role and grants only the approved DML on the three backend-owned application tables in one transaction.
   Applying it before the migration fails on the missing tables and rolls back without creating the role.
4. Destroy the one-shot migration environment, verify its credential is absent from the Quadlet, and only then launch the service.

Test upgrade and downgrade through `apps/chat/alembic.ini`; downgrade must not delete the database or either role.
Readiness must verify that `current_user` is `penge_chat_oauth` and that it has no privilege on any other table in the dedicated database's `public` schema.

Do not fold this lifecycle into the finance migration chain or adapt this deployment seam to revoke shared-database privileges.
Apply it through the reviewed database administration path only after `--ready` passes, then query PostgreSQL privileges and attach the redacted result to the acceptance record.

## Nginx trust boundary

The active host config currently denies `/ask` and `/ask/…`.
It does not prefix-match `/askevil`.

The candidate route template:

- uses the existing Google oauth2-proxy `auth_request` boundary;
- uses a dedicated internal auth subrequest with access and error logging disabled;
- leaves `/ask` and all frontend routing with the web SPA;
- proxies only bounded `/ask/api/` to the permissioned chat socket and strips that prefix;
- overwrites only the trusted issuer, immutable subject, and mounted proxy-secret headers;
- does not forward mutable user, email, login, or client-ID identity;
- disables access and error logging for the entire API route, including the OAuth callback query string;
- returns an unauthenticated API request directly rather than redirecting it to a logged sign-in location;
- contains no `script-src 'unsafe-inline'`;
- disables caching of private responses; and
- leaves immutable-subject extraction, proxy-secret loading, and streaming values unresolved until the integrated behavior is demonstrated and reviewed.

Do not copy the candidate into the live nginx config while any token remains.
Verify that the enclosing nginx configuration does not inherit error-page redirects into either location.
API and auth-subrequest nginx errors are discarded to prevent credential leakage; use the separately reviewed privacy-safe readiness and metrics signals for diagnostics.
Validate with `nginx -t` before every reload.

## Health, readiness, metrics, and logs

The backend defines quota-free `/health`, but the container health command remains unresolved until the image and its execution mechanism are reviewed.
The `/health` endpoint alone is not proof of production readiness.
The final contract must distinguish:

- liveness that consumes no model quota;
- readiness that verifies the SDK runtime, exact HydraFusion availability and entitlement, local MCP metadata, complete source coverage, database role, and bounded process cleanup; and
- public request handling, which remains behind oauth2-proxy.

An unavailable or unauthorized HydraFusion model makes readiness fail.
There is no fallback model and no degraded success response.
Incomplete required source coverage also makes readiness fail.

Metrics must remain loopback or process-local and must contain only bounded counts, durations, statuses, and redacted error codes.
Logs must be structured and must exclude prompts, answers, transcript content, OAuth tokens, cookies, authorization headers, raw tool arguments, account identifiers, and financial values.
Use pseudonymous actor and session identifiers only.

## Backup and restore

The dedicated chat OAuth database requires its own encrypted logical backup.
The existing finance-database backup does not include it.
Store its URL in the host secret manager or an encrypted systemd credential readable only by the backup service account.
Use that mechanism to launch a restricted backup shell with `DATABASE_URL` already loaded for the child process; never type, paste, or interpolate the URL at the prompt.
After #346 adds a collision-safe chat backup label/path, the visible command is only:

```bash
just backup --label chat-oauth-pre-change
```

The AES-GCM keyring is not useful inside the database backup and must be backed up separately through the approved encrypted secret channel.
A database restore without the matching historical decrypt keys is incomplete.
A key backup without the encrypted database is also incomplete.

For a restore drill:

1. Restore the dedicated OAuth backup into an isolated chat OAuth test database.
2. Provision a disposable copy of the matching versioned keyring.
3. Start only the synthetic backend against the restored database.
4. Verify synthetic OAuth links decrypt and remain identity-isolated.
5. Verify no transcript content is present.
6. Destroy the disposable database and secrets.

Never test restore against production and never use real financial or OAuth data in CI.

## Digest rollback

Record the running digest from the rootless service journal:

```bash
journalctl --user -u penge-chat.service -g 'digest=' --no-pager
```

Rollback is an explicit re-render of the last known-good digest.
There is no tag-based auto-update.
Before restart, verify that the old image is compatible with the current database schema, environment contract, and keyring versions.
Keep the previous image digest, compatible secret versions, complete signed approval manifest, detached signature, approved environment, and exact bound deployment-template checkout through the rollback window.
Restore that complete reviewed artifact set before invoking the installer; a digest alone cannot satisfy approval.
If current compatible artifacts differ, obtain a new detached reviewer signature approving the old digest and every current artifact hash instead of reusing the old manifest.

Before invoking the installer, stop `penge-chat.service` as the dedicated rootless chat service account, not another user's manager or a system-level unit:

```bash
systemctl --user stop penge-chat.service
```

Verify that the unit is inactive, its container and any separately started chat processes have exited, and no listener remains on the configured chat socket.
The installer deliberately rejects every existing socket path, including one left by a running service.
If a path remains after verified shutdown, follow the operator-recovery procedure in [Rootless ownership model](#rootless-ownership-model); never remove it automatically or infer staleness from ownership or file type.
If listener shutdown cannot be verified, stop the rollback rather than invoking the installer or removing the path.
Only after these checks may the approved rollback artifacts be installed and the service started:

```bash
deploy/host/install-private-ask-chat-quadlet.sh \
  aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
systemctl --user start penge-chat.service
```

The example is synthetic.
Use only a recorded GHCR manifest digest with verified provenance.

## Acceptance evidence

CI may use synthetic identities and streams.
Real acceptance requires explicit authorization from both account holders and must use two separately entitled GitHub/Copilot identities.
Do not record prompt text, answer text, tokens, cookies, account identifiers, or financial values in the evidence.

The signed acceptance record must include pass/fail, timestamp, image digest, test version, and redacted correlation IDs for:

1. Separate allowlisted Penge identities and separate GitHub OAuth grants.
2. Cross-user token, session, reconnect, and evidence isolation.
3. Exact HydraFusion entitlement and explicit unavailable/unauthorized failure with no fallback.
4. Complete required source coverage before startup.
5. Streaming order, cancellation propagation, disconnect cleanup, and reconnect semantics.
6. OAuth state, PKCE, callback mismatch, expiry, refresh failure, unlink, and revoked-grant failures.
7. Local stdio MCP only, absent default tools, and rejected mutation, shell, filesystem, web-fetch, arbitrary SQL, and raw-statement access.
8. External-port scan showing only the intended HTTPS edge and no chat TCP port.
9. Restart showing no transcript persistence and no orphan SDK or MCP process.
10. Quota-free liveness, fail-closed readiness, privacy-safe metrics, and redacted logs.
11. Backup/restore, key rotation, unlink, digest rollback, and rollback-compatible keyring.

Synthetic tests are not evidence of real HydraFusion entitlement.
Real account acceptance is not complete until both authorized users participate.

## Pre-deployment artifact approval

Create the approval manifest only after the packaging and contract evidence below
is complete.
This is a pre-deployment gate for the exact artifact to be installed; it does not
contain live-service acceptance evidence.

- [ ] #343–#346 exact contracts are merged into this branch.
- [ ] The household owner accepts the proposed ADR-0005 transaction-tool amendment through repository review, or the transaction-level tools are removed from the chat allowlist.
- [ ] Human security/privacy review approves the integrated deployment and evidence boundary.
- [ ] `validate-private-ask-chat.sh --ready` passes.
- [ ] Chat package and lockfile pin `@github/copilot-sdk` `1.0.16`, including the `importers:` dependency and `packages:` resolution entry (lookalikes in `snapshots:` are insufficient).
- [ ] Chat image CI, SBOM, provenance, vulnerability checks, and exact GHCR digest pass.
- [ ] Inspection of the approved image digest shows `@github/copilot-sdk` `1.0.16` and its matching Linux native package installed as runtime dependencies.
- [ ] Source-coverage startup gate includes every source required by #344.
- [ ] An approved nginx-to-socket transport works, with no published chat port or host networking and no TCP access from a peer container on the named network.
- [ ] Socket UID/GID mapping, nginx group access, and any host-specific SELinux labeling are verified.
- [ ] Dedicated OAuth database migration round-trip and explicit OAuth-table grants pass
      without changing finance-database or global-role privileges.
- [ ] Versioned rootless secrets exist and encrypted backups are verified.
- [ ] Immutable Google subject extraction and mounted proxy-secret injection are demonstrated and approved; client-provided identity headers are cleared or overwritten.
- [ ] Nginx exact/bounded routes pass `nginx -t` behind oauth2-proxy.
- [ ] Callback authorization failures, unavailable upstreams, and requests to the closed `/ask` routes retain no OAuth code or state in access or error logs.
- [ ] The exact rendered Quadlet, environment, nginx, and database templates are reviewed.
- [ ] The detached reviewer signature covers the complete manifest and all template hashes.

The manifest must bind the exact image digest, approved environment, rendered unit,
all template hashes, and the bound checkout.
The installer must reject any change to those artifacts.

## Post-deployment live acceptance

Perform the following only after the pre-deployment manifest has been approved and
the rootless service has been installed.
Record the resulting redacted evidence separately from the approval manifest.

Run these only on the deployment host after the gate is resolved:

```bash
systemctl --user status penge-chat.service --no-pager
podman port penge-chat
ss -ltnp
podman inspect penge-chat \
  --format '{{json .HostConfig.PortBindings}} {{json .Mounts}}'
podman diff penge-chat
```

The evidence must show:

- no published chat TCP port or host networking;
- no host TCP listener for MCP, Copilot runtime, database, health, or metrics;
- no writable persistent mount for transcripts;
- only the declared read-only MCP mount, secret mounts, dedicated writable socket-directory bind at `/run/penge-chat/transport`, and approved ephemeral filesystems;
- socket-directory write access restricted to the trusted service identity, with nginx limited to traversal/connect access, and no transcript storage in that directory; and
- no transcript file created before or after a service restart.

From a separate machine, scan the deployment host and prove that chat and all MCP/runtime candidate ports are closed.
Record only port numbers and open/closed state.

## Host deployment checklist

Complete the pre-deployment artifact approval section before installation, then
complete this live checklist after the service is running:

- [ ] HydraFusion entitlement is externally verified for both authorized identities with no fallback.
- [ ] Container runs rootless with no published chat port and default SELinux confinement.
- [ ] `loginctl show-user penge-chat --property=Linger --value` returns `yes`.
- [ ] Liveness/readiness, logs, and metrics meet the privacy contract.
- [ ] Synthetic two-user, OAuth failure, streaming, cancel, reconnect, and cleanup tests pass.
- [ ] Authorized two-user acceptance is recorded without private content.
- [ ] External scan and restart/no-transcript evidence pass.
- [ ] Backup/restore, key rotation, unlink, and digest rollback drills pass.
- [ ] Previous digest and compatible secret versions remain available for rollback.
- [ ] The separate live acceptance record is reviewed without private content.

## Incident response

Keep the route closed or restore the nginx `404` blocks, including their disabled access and error logging, first.
Then stop the rootless user service:

```bash
systemctl --user stop penge-chat.service
journalctl --user -u penge-chat.service --since '30 minutes ago' --no-pager
```

Quadlet generates this unit, so `systemctl disable` is not a valid stop mechanism.
Verify the service and its child listeners have exited; do not remove a pre-existing socket path automatically.
Any future boot wiring changes belong in the separately reviewed Quadlet template.

Do not paste logs into an issue until they have been checked for private content.
Preserve only redacted status and correlation metadata needed for diagnosis.
