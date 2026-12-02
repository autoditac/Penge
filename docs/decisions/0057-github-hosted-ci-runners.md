# 0057 — GitHub-hosted CI runners

- **Status:** Proposed
- **Date:** 2026-11-30
- **Deciders:** @autoditac
- **Tags:** infra, ci, security

## Context and Problem Statement

ADR-0027 selected self-hosted CI when the repository was private and GitHub
Actions billing prevented jobs from starting.
Penge is now public, so standard GitHub-hosted runners are free.
Self-hosted runners on the application server share storage with production
services and their I/O load has delayed CI.

## Decision Drivers

- Avoid running public pull-request code on persistent household infrastructure.
- Preserve existing CI checks, pinned actions and images, and release gates.
- Keep operational database access within the existing private network.

## Considered Options

1. **GitHub-hosted runners** for CI and release jobs.
2. **Self-hosted runners** for all jobs.

## Decision

Use the standard GitHub-hosted `ubuntu-24.04` runner for CI, documentation,
image builds, and release jobs.
The ECB database import remains self-hosted until its private connectivity
has a separately reviewed replacement.
Legacy Docker runner maintenance remains a manual-only operation scoped to
the old VM label; it must not target production Podman hosts.

This decision supersedes the general CI runner selection in
[ADR-0027](0027-self-hosted-actions-runner.md) when accepted.

## Consequences

### Positive

- Standard hosted runners are free for public repositories and provide a fresh
  VM for each job.
- CI no longer competes with self-hosted production services for CPU or disk I/O.

### Negative

- GitHub-hosted jobs do not have direct access to private home-network services.
- Private repositories and larger runners can incur charges.
- The legacy maintenance and database-import workflows still need a compatible
  self-hosted runner when explicitly used.

## Alternatives in detail

### Self-hosted runners

Retaining them would keep CI dependent on home-lab availability and require
continued isolation and capacity management.

## Links

- [GitHub Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions)
- [Runner maintenance](../runbook/runner-maintenance.md)
- [Continuous image publishing](0044-continuous-image-publishing-and-host-auto-deploy.md)
