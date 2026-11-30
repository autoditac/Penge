# Runner maintenance (`gh-runner-ubuntu`)

Operational procedures for the self-hosted GitHub Actions runner that builds
Penge's container images. Its root filesystem is ~29 GB, which is enough for CI only
if Docker's growth is actively bounded.

## Podman runner smoke test

The `smoke` choice for the `probe` input on the manual runner-maintenance workflow
runs a disposable Ubuntu job and PostgreSQL service on the
`penge-nas-podman-test` runner instead of running maintenance.
It checks checkout, service networking, step environment propagation, the
absence of a Docker socket, the CI bootstrap, secret scan, Markdown and YAML checks, and the
Node/Corepack/pnpm toolchain, WebUI, MCP and chat build, tests and lint,
MCP golden-question evals, the chat database migration, and the strict
documentation build.
It installs Git before checkout because the minimal Ubuntu image does not
include it.
The `smoke-runner2` choice runs the same checks on the second NAS runner
using its `penge-nas-podman-2-staging` label.
The `migration` choice runs the Alembic upgrade/downgrade
round-trip against a disposable PostgreSQL service on the same test runner.
The experimental `runtime` choice tests a nested container with pinned `crun`, networking
disabled, private user and PID namespaces, and empty read-only mounts for
`/proc`, `/dev/pts` and `/sys/fs/cgroup`, without building images.
Its `--uts=host` shares the enclosing disposable job container's UTS namespace,
not the NAS host's namespace.
It checks network interfaces through the kernel rather than `/sys/class/net`,
which can expose the enclosing job's interfaces through a sysfs fallback.
The `image` choice builds the WebUI and API Containerfiles with nested
Podman without publishing them, and checks that the API image imports.
It disables intermediate layer caching to limit VFS disk usage.
The nested API smoke container uses `--network none` and disables default
sysctls in its disposable Podman configuration because the parent container's
kernel sysctl mounts are read-only.
The `pytest` choice runs the full Python CI suite against a disposable
PostgreSQL service with the OCR system dependencies installed.
It forwards a loopback port to the service so the destructive test database
guard remains enforced.
The `dbt` choice invokes the adapted dbt and household CI workflow on the
test runner, including browser acceptance tests.
The `backup` choice runs the encrypted backup round-trip and shellcheck
jobs on the test runner.
The `sbom` choice generates and uploads a source SBOM and its provenance
attestation without publishing a release.
The `publish` choice builds and pushes uniquely tagged images to the separate
`penge-probe` packages, then uploads and attests image SBOMs and provenance.
It does not update production image tags.
The CI and release publishing jobs use the same action: image SBOMs are
SPDX artifacts and separately signed OCI attestations rather than BuildKit
image-index attestations.
Probe success alone does not establish readiness for every production workflow;
verify runner isolation, workflow compatibility and rollout gates separately.
Its currently installed hook is versioned in `deploy/runner/penge-podman-hook.js`.
It is tied to the test host's runner path and supports only the pinned job image
and one PostgreSQL service; it is not a general-purpose container hook.
It resolves those allowlisted digest references to `docker.io/library/` explicitly,
so cold caches do not depend on interactive short-name resolution.
Run `just ci-podman-hook-test` for its focused tests.
The host runs the existing unprivileged workspace cleanup through
`penge-podman-workspace-gc.timer`, using the Podman runner's own root.
The hook removes its labelled stale job containers and networks when a job
starts; nested builds and their credentials live inside the disposable job
container.
The 48-GiB runner filesystem bounds the impact of its storage use, but is not
a substitute for monitoring free space.
The former Actions-triggered Docker sweep is retired for this runner: it has
no Docker daemon or host engine socket.
The workflow now runs probes only; manual workspace cleanup requires host
access and runs as the runner user:

```bash
sudo -u ghrunner /usr/local/bin/penge-workspace-gc --root /srv/penge-runner/home --dry-run
sudo systemctl start penge-podman-workspace-gc.service
journalctl -u penge-podman-workspace-gc.service -n 50
```

Install or update the Podman workspace timer from a reviewed checkout:

```bash
sudo install -m 0755 deploy/runner/workspace-gc.sh /usr/local/bin/penge-workspace-gc
sudo install -m 0644 deploy/runner/penge-podman-workspace-gc.service /etc/systemd/system/
sudo install -m 0644 deploy/runner/penge-podman-workspace-gc.timer /etc/systemd/system/
sudo restorecon /usr/local/bin/penge-workspace-gc /etc/systemd/system/penge-podman-workspace-gc.{service,timer}
sudo systemd-analyze verify /etc/systemd/system/penge-podman-workspace-gc.{service,timer}
sudo systemctl daemon-reload
sudo systemctl enable --now penge-podman-workspace-gc.timer
```

The runner's BPF loader, startup guard and filter sources are tracked under
`deploy/runner/`.
The runner unit is a site-specific `.service.in` template: its DNS router
placeholder and the router address compiled into the egress filter must match.
The pinned runner installation path is also specific to the current host.
The egress filter must be compiled with `PENGE_DNS_ROUTER_IPV4` set to the
site's DNS router address as a hexadecimal integer in host byte order.
The address is deliberately not stored in the repository.
For example, `203.0.113.53` corresponds to `0xcb007135`:

```bash
clang -target bpf -O2 -DPENGE_DNS_ROUTER_IPV4=0xcb007135 \
  -c deploy/runner/penge-runner-dns-filter.c -o dns-filter.o
clang -target bpf -O2 -c deploy/runner/penge-runner-loopback-ingress.c \
  -o loopback-ingress.o
```

Use the real site address, not the documentation example.
The running service checks both pinned program IDs and systemd's ingress and
egress filters before starting.
Changes to the filters or units require an idle runner, SELinux relabelling,
and network isolation and startup-guard tests before resuming jobs.
Nested image import tests use `--cgroups=disabled` because cgroupfs is
read-only inside the job container; the enclosing runner's resource limits
still apply.
The CI image build and experimental publishing probe use the pinned runtime
and isolation checks from `scripts/ci-nested-api-import.sh`; they do not
expose the job's `/proc`.
The pytest job runs workspace-cleanup tests separately as `nobody`, with a
root-only check of the cleanup script's refusal to run as root.

The PR title, dependency review, release-please, YAML and Markdown lint,
secret scan, bootstrap, WebUI, MCP, MCP evals, chat, chat migrations, pytest,
Alembic round-trip, documentation and source SBOM jobs are adapted to the
pinned Podman job image; the remaining workflows still need migration.
The disabled ECB ingestion job also uses this image, but an operational
database is not configured and the runner's LAN restrictions remain in force.

## Previous Docker VM: the failure mode

CI builds images with `docker/setup-buildx-action`. The action starts a
BuildKit container named `buildx_buildkit_<builder>0`, backed by a **named**
volume `buildx_buildkit_<builder>0_state` holding the build cache.

On a normal job — including a failing one — the builder is removed twice over:
once by the action's own post-step (`cleanup` defaults to `true` at the pinned
SHA) and once by the workflow's `if: always()` teardown step.

Neither runs when a job dies abnormally:

- the runner service restarts or the host reboots,
- the job is OOM-killed,
- a cancellation outlives the runner's cancel timeout (`ci.yml` uses
  `cancel-in-progress: true`, so cancellations are routine),
- the disk is *already* full, so teardown itself fails.

The leaked BuildKit container then keeps **running**. A running container pins
its named volume, so `docker system prune -af --volumes` reports success while
reclaiming none of it. That is how the runner hit 100% disk twice: five stale
builders held 3.18 GB that ordinary pruning could not touch, and a full prune
recovered only 1.58 GB until the containers themselves were removed.

## What bounds it now

| Layer | Where | What it does |
| --- | --- | --- |
| Unique builder names | `ci.yml`, `release.yml` | `penge-<job>-<run_id>-<attempt>-<app>`, so a leak is attributable to a job and teardown never needs a step output. |
| Per-job teardown | `ci.yml`, `release.yml` | `if: always()` removal of that one builder, its container, its state volume, and the run-scoped `penge/<app>:ci-<run>` image. Scoped by name — never a blanket prune, which would destroy a concurrent matrix job's cache. |
| BuildKit GC | `buildkitd-config-inline` | Caps a single builder's cache at 2 GB via `maxUsedSpace` (the `keepBytes`/`reservedSpace` field is a *floor*, not a ceiling, and bounds nothing). |
| Runner workspace sweep | `penge-workspace-gc.timer` | Daily, **unprivileged** (`User=ghrunner`). Reclaims the runner's *own* leftovers: the `_work/_update` self-upgrade payload and `_diag` logs past retention. Docker was only half the problem. |
| Host sweep | `penge-docker-gc.timer` | Hourly, **independent of GitHub Actions**, reclaims anything older than 2 h. This is the layer that still works when the runner is wedged. |
| Manual sweep | Host shell | Run the old Docker cleanup script directly when maintaining the VM. |

### Docker is only half of it

A survey taken while CI was failing at **92 % full** found the split below. It
is worth re-reading before assuming a disk alert is a Docker problem: the root
filesystem was **19 GB, shared by three runner instances**, and Docker was the
smaller half.

| Path | Size | Reclaimed by |
| --- | --- | --- |
| `/var/lib/ghrunner` | 7.4 GB | `workspace-gc.sh` (partly — see below) |
| ├ `_work/_update` ×3 | ~2.0 GB | ✅ stale self-upgrade payload, never read again |
| ├ `_diag` ×3 | ~394 MB | ✅ past the retention window |
| ├ `_work/_tool` ×3 | ~2.2 GB | ❌ hosted tool cache; deleting it only forces re-downloads |
| ├ `_work/_temp` ×3 | ~40 KB | ❌ see below |
| └ `externals.<version>` ×3 | ~1.8 GB | ❌ the live runner runtime |
| `/var/lib/docker` | 3.7 GB | `docker-gc.sh` |
| `/var/lib/containerd` | 1.6 GB | ❌ not touched |
| `/usr` | 2.5 GB | ❌ the OS |

The structural problem is three runners sharing one disk: ~4 GB of the tool
cache and runner runtime is triplicated by design and cannot be swept. The
sweeps buy headroom; they do not change that arithmetic. If the host starts
alerting again with both timers healthy, the answer is a bigger disk, not a
more aggressive sweep.

The WebUI CI test step limits Vitest to two workers to match the VM's two
CPUs and allows 60 seconds per test to accommodate concurrent runner jobs.
Both limits prevent load-related test timeouts from blocking image publishing;
local test defaults are unchanged.

#### Why the workspace sweep is narrower than it could be

- **`_update` is gated on the newest mtime anywhere in its tree**, not the
  directory's own. The runner creates `_update` once and then writes beneath
  it, so the parent mtime would go stale while an upgrade was still
  extracting. The threshold is **24 h**, not the job-scale 2 h: an upgrade
  takes seconds, so nothing is gained by acting sooner.
- **It runs as `ghrunner`, never root**, and refuses to start as root. It only
  removes files the runner owns, and as root a symlink planted in the runner
  tree could redirect a removal outside `--root`. Symlinked runner directories
  are skipped outright.
- **`_work/_temp` is not swept.** Not every job on this runner sets
  `timeout-minutes`, so no age threshold can prove a temp file is orphaned
  rather than in use by a long job. It holds tens of kilobytes — not worth it.
- **Retention is converted to minutes.** GNU `find -mtime +7` only matches
  after *eight* full days, because it rounds age down to whole days; the sweep
  uses `-mmin` so `--diag-retention-days 7` means seven days.

### Why age-bounding makes it concurrency-safe

Every removal in `deploy/runner/docker-gc.sh` is gated on a 2 h age
threshold, and the prunes that support it use Docker's `until=` filter. The
longest job timeout in the repository is 30 minutes (`release.yml`), so a
resource older than the threshold provably cannot belong to a running job.

Three cases need explicit enumeration rather than a prune:

- **CI images are tagged** (`penge/<app>:ci-<run>-<attempt>`), so
  `docker image prune` — which only removes *dangling* images — would never
  reclaim the image of a job killed before its teardown ran. The sweep matches
  the `penge/*:ci-*` reference and filters by age.
- **`docker volume prune` accepts no `until` filter.** A blanket volume prune
  would be unbounded in age and could take an anonymous volume that a
  concurrent job has created but not yet attached, so the sweep enumerates
  dangling `buildx_buildkit_*` volumes and age-checks each one.
- **Service containers used to leak one anonymous volume per job.** Every job
  with a `services:` block starts a fresh `postgres`, which declares
  `VOLUME /var/lib/postgresql/data`; the volume outlived the container the
  runner removed and never expired on its own — 80 of them held ~5 GB on
  `gh-runner-ubuntu`.

  This is fixed **at the source**: every `postgres` service now runs with
  `--tmpfs /var/lib/postgresql/data`, so no volume is created at all (and the
  test database stays in RAM). Nothing new accumulates.

  For what leaked before that landed, `docker-gc.sh` has an **opt-in**
  `--include-anonymous-volumes` sweep. It is off by default and the systemd
  timer never passes it, because unlike every other step it identifies targets
  by a **heuristic, not by ownership**: a 64-hex name is Docker's *default* for
  an anonymous volume, not proof that Docker generated it, and any dangling
  anonymous volume on the host matches — not only a CI one. On a dedicated
  runner that is a reasonable trade for an operator to make deliberately, after
  checking `docker volume ls --filter dangling=true`; it is not one to make
  hourly and unattended. Rehearse with `--dry-run` first.

There is no unconditional `docker system prune` anywhere, and non-BuildKit
containers are never matched.

## Browser CI setup on shared runners

The dbt smoke workflow sets `UV_CACHE_DIR` before setup-uv restores its cache,
and passes the same directory as `cache-local-path`.
Both uv's mutable cache and `PLAYWRIGHT_BROWSERS_PATH` live under the runner's
temporary directory, isolated across the three runner instances.
The uv path is job-scoped and stable across runs so setup-uv can reuse archives;
the browser path additionally includes run ID and attempt.
Cache archives can still be reused across runs, but extraction, pruning and
browser downloads never write into another active job's directory.
Frozen uv/pnpm installs and the workspace's prohibited koffi build remain unchanged.

`just ci-browser-deps` serializes Playwright's system-package installation using
`scripts/ci-package-setup.sh` and `flock` on `$HOME/.cache/penge-ci/package-setup.lock`.
On the previous VM, jobs that installed system packages on the shared host
used the same helper and lock.
The Podman pytest and backup jobs instead install packages in their own
disposable job containers.
On the shared VM, the lock is deliberately outside the three instances'
distinct temporary/workspace directories.
Lock acquisition fails explicitly after 300 seconds.
Uncoordinated host apt activity can still contend: only explicit apt lock errors
are retried, at most three attempts with ten seconds between attempts.
Other install failures fail immediately, with the original output and exit status.
No apt locks are deleted and no package-manager processes are killed.
Chromium archive installation runs separately, in the job-local browser directory.
The existing 30-minute job timeout remains the overall execution bound.

Run `just ci-setup-test` for synthetic cache-wiring, concurrency, timeout and
error-propagation regressions; these tests never invoke apt or change the host.
This setup is independent of browser port allocation and does not permit server reuse.

## Installing the previous VM's host units

Requires root on the runner VM. Run from a checkout of `main`:

```bash
sudo install -m 0755 deploy/runner/docker-gc.sh /usr/local/bin/penge-docker-gc
sudo install -m 0644 deploy/runner/penge-docker-gc.service /etc/systemd/system/
sudo install -m 0644 deploy/runner/penge-docker-gc.timer /etc/systemd/system/

sudo install -m 0755 deploy/runner/workspace-gc.sh /usr/local/bin/penge-workspace-gc
sudo install -m 0644 deploy/runner/penge-workspace-gc.service /etc/systemd/system/
sudo install -m 0644 deploy/runner/penge-workspace-gc.timer /etc/systemd/system/

sudo systemctl daemon-reload
sudo systemctl enable --now penge-docker-gc.timer penge-workspace-gc.timer
```

Verify:

```bash
systemctl list-timers 'penge-*-gc.timer'
sudo /usr/local/bin/penge-docker-gc --dry-run      # report only, removes nothing
sudo -u ghrunner /usr/local/bin/penge-workspace-gc --dry-run
sudo systemctl start penge-docker-gc.service       # one sweep now
sudo systemctl start penge-workspace-gc.service
journalctl -u penge-docker-gc.service -u penge-workspace-gc.service -n 50
```

Re-run the `install` commands after changing the script or units in the repo;
they are tracked here, not edited in place on the host.

## Previous Docker VM: manual recovery (disk already full)

1. Confirm the diagnosis — look for `buildx_buildkit_*` containers that no
   running job explains:

   ```bash
   df -h /
   sudo du -xh --max-depth=2 /var/lib | sort -rh | head -10   # Docker is often not the culprit
   docker ps -a --filter name=buildx_buildkit_ --format '{{.Names}}\t{{.Status}}\t{{.CreatedAt}}'
   docker system df -v | head -40
   ```

2. Check the runner is actually idle before removing anything younger than a
   couple of hours:

   ```bash
   gh run list --repo autoditac/Penge --status in_progress
   ```

3. Sweep:

   ```bash
   sudo /usr/local/bin/penge-docker-gc --dry-run
   sudo /usr/local/bin/penge-docker-gc
   sudo -u ghrunner /usr/local/bin/penge-workspace-gc --dry-run
   sudo -u ghrunner /usr/local/bin/penge-workspace-gc
   ```

   If the disk is so full that Docker itself misbehaves, lower the threshold
   only after confirming step 2 shows no in-progress runs:

   ```bash
   sudo /usr/local/bin/penge-docker-gc --max-age-hours 1
   ```

4. If the runner service died during the incident, restart it and re-run the
   affected workflow:

   ```bash
   sudo systemctl restart actions.runner.*.service
   gh run rerun <run-id> --repo autoditac/Penge
   ```

## What never to do here

- Never `docker system prune` unconditionally on this host: it takes running
  jobs' build caches with it and, as the incident showed, does not even
  reclaim the pinned volumes that caused the outage.
- Never delete a `buildx_buildkit_*` container younger than the threshold
  without checking `gh run list --status in_progress` first.
- Never edit the script or units directly on the host — change them in
  `deploy/runner/` and reinstall, so the next rebuild keeps the fix.

## Related

- [Container images](container-images.md) — what CI builds and publishes.
- [NAS deploy and rollback](nas-deploy.md) — the *deployment* host, a
  different machine with its own podman auto-update lifecycle.
