# 0054 — Fail-closed deployment for private Ask Penge chat

- **Status:** Proposed
- **Date:** 2026-10-04
- **Deciders:** @autoditac
- **Tags:** mcp, web, infra, security

## Context and Problem Statement

The parent feature (#341) adds a private Ask Penge chat across separate architecture, MCP, backend, WebUI, and infrastructure workstreams.
The infrastructure work must define a reproducible self-hosted boundary without guessing contracts that belong to #343–#346 or exposing a partially integrated service.

The foundational security decision is reserved as ADR-0053 by #345.
This ADR covers only the deployment boundary and remains proposed until those contracts and authorized acceptance evidence exist.

## Decision Drivers

- No public MCP, Copilot runtime, database, metrics, or raw-tool listener.
- Immutable image deployment and reviewable rollback by digest.
- Rootless process isolation with secrets outside images and environment files.
- Separate user identities and encrypted OAuth links without transcript persistence.
- Fail-closed startup when source coverage, HydraFusion entitlement, or application contracts are unproven.

## Considered Options

1. **Deploy a moving image tag immediately** — enables automatic updates but is not reproducible.
2. **Guess the dependent application contracts** — appears complete but can weaken or bypass the intended security boundary.
3. **Commit non-loadable templates and readiness gates** — validates the boundary now and blocks deployment until exact contracts are integrated.

## Decision

We chose **non-loadable templates and readiness gates**.

The tracked rootless Quadlet uses an immutable digest placeholder, no published TCP ports, a dedicated socket-directory mount, read-only data mounts, dropped capabilities, secret mounts, and a runtime-owned health-command placeholder.
It has a `.container.in` suffix, and the installer refuses to create a user unit while any contract token remains.
It has no `[Install]` section, so generating the unit does not activate it at boot.
The proposed Unix socket transport avoids exposing a chat TCP listener on the named network.
Readiness remains blocked until container connectivity, peer isolation, UID/GID mapping, SELinux policy, and the proposed amendment to ADR-0055 are reviewed and verified.

The active nginx configuration explicitly returns `404` for only `/ask` and `/ask/…`.
A separate non-loadable nginx template contains the OAuth trust-boundary and identity-header overwrite contract, but it cannot be enabled until the integrated proxy, immutable subject, secret injection, and streaming behavior are demonstrated and reviewed.
The API and its dedicated auth subrequest suppress access and error logs so OAuth callback parameters do not reach nginx logs.

The OAuth database role is likewise represented by a non-executable SQL template.
It targets a dedicated chat OAuth database, refuses execution against any other database, and permits only connect, schema usage, and row operations on migration-owned OAuth-link tables.
Chat deployment never changes `PUBLIC`, database, schema, table, or role privileges in the shared Penge finance database.

Installation requires a reviewed approval manifest owned by the rootless service account with no group or other permissions.
The manifest binds the reviewer decision and reference to the exact image digest plus SHA-256 hashes of the contract environment, every deployment template, and the rendered Quadlet.
The approved environment is copied to a hash-addressed private path used by the rendered unit, so changing any input requires a new review manifest.

ADR-0053 fixes `@github/copilot-sdk` at `1.0.16`, Copilot mode `empty`, the exact model `hydrafusion`, separate per-user identities, process-local stdio MCP, and no default tools or fallback.
Production activation still requires the ADR-0005 owner decision or removal of the transaction tools, human security/privacy and proxy/secret approval, external privacy-safe entitlement evidence, and the source-coverage startup contract.

## Consequences

### Positive

- The repository cannot accidentally install or start an unresolved chat unit.
- Public routes remain closed while deployment contracts are unresolved.
- Image, secret, dedicated-database, identity, and approval boundaries are reviewable before production server changes.
- Later integration failures become explicit CI/readiness failures instead of permissive defaults.

### Negative

- No chat image is built or deployed by this change alone.
- Live HydraFusion, two-user isolation, streaming, cancellation, and reconnect acceptance remain blocked.
- A follow-up is required to integrate and accept the remaining #343–#346 contracts.

### Neutral

- Existing API and WebUI deployment continue using their current system-level Quadlets.
- The chat service intentionally uses a separate rootless user-service ownership model.

## Alternatives in detail

### Deploy a moving image tag immediately

This would align with existing automatic image updates but violate the immutable-image requirement and make rollback evidence ambiguous.

### Guess the dependent application contracts

This would encode unverified routes, environment names, health commands, table names, and package commands.
Such guesses could pass shallow tests while producing an insecure or non-functional deployment.

## Links

- Parent feature: #341
- Infrastructure issue: #342
- Foundational architecture and feasibility: #345 / ADR-0053
- MCP source coverage: #344
- Chat backend: #346
- Ask Penge WebUI: #343
- [Private Ask Penge deployment runbook](../runbook/private-ask-chat.md)
