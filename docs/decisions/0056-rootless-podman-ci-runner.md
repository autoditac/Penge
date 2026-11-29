# 0056 — Rootless Podman CI runner on the NAS

- **Status:** Proposed
- **Date:** 2026-11-29
- **Deciders:** @autoditac
- **Tags:** infra, security

## Context and Problem Statement

The previous VM-based runners exhausted their disk during image builds.
The NAS cannot accommodate an additional runner VM, but has capacity for a
separate, resource-limited runner account.
CI still needs isolated job environments, bounded storage and working image
publishing, SBOMs and provenance.

## Decision Drivers

- Keep CI usable without exhausting the NAS or exposing its application data.
- Preserve existing test and supply-chain gates.
- Make the reduced isolation and operational costs explicit.

## Considered Options

1. **Rootless Podman on the NAS** — isolated account and job containers.
2. **Dedicated virtual machine** — stronger kernel and host isolation.
3. **Run jobs directly on the NAS** — no container isolation.

## Decision

Use a repository-scoped GitHub Actions runner under a separate unprivileged
account, requiring job containers and using rootless Podman without a host
container-engine socket.
Limit its CPU, memory, process count and storage, and restrict host paths and
network access.
The operator accepts the residual risk for this repository's current
single-contributor setup.
Production labels are assigned only after the actual workflows and publishing
gates have been migrated and verified.

## Consequences

### Positive

- Job dependencies are disposable and runner storage has a separate bound.
- Service containers need no host port or persistent database volume.

### Negative

- Rootless containers share the NAS kernel and do not provide VM isolation.
- Writable job paths can contain symlinks followed by the host-side runner;
  isolation from malicious job code and its effects on the runner account is
  not guaranteed.
- Changes to repository access or contributor trust require reassessing this
  risk; external or untrusted code must not be assumed safe on this runner.
- The custom container hook and network filters require maintenance and
  verification after runner, kernel or Podman updates.
- Jobs must be compatible with the supported container and service options.

### Neutral

- Existing image-publishing and attestation requirements remain in force.
- Resource limits trade throughput for predictable impact on NAS services.

## Alternatives in detail

### Dedicated virtual machine

A VM would provide a stronger isolation boundary, but the NAS lacks the
resources for one.
An independent host or hosted runner remains preferable if untrusted
contributors or stronger isolation become requirements.

### Jobs directly on the NAS

Running job steps in the runner account would expose a persistent host
environment to every job and is not chosen.

## Links

- [Runner maintenance](../runbook/runner-maintenance.md)
- [Continuous image publishing](0044-continuous-image-publishing-and-nas-auto-deploy.md)
