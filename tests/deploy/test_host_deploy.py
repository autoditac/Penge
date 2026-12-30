import re
from pathlib import Path

import pytest

ROOT = Path(__file__).parents[2]


def test_ci_workflows_use_github_hosted_runners() -> None:
    workflows = ROOT / ".github/workflows"
    host_only = {"ecb-fx.yml", "runner-maintenance.yml"}

    for path in workflows.glob("*.yml"):
        if path.name in host_only:
            continue
        runners = re.findall(r"^    runs-on:\s*(.+)$", path.read_text(), re.MULTILINE)
        assert runners, f"{path}: no job runners found"
        assert all(runner == "ubuntu-24.04" for runner in runners), path


def test_host_maintenance_does_not_run_on_podman_host_or_on_a_schedule() -> None:
    workflow = (ROOT / ".github/workflows/runner-maintenance.yml").read_text()

    assert "runs-on: [self-hosted, linux, x64, penge, ubuntu-vm]" in workflow
    assert "workflow_dispatch:" in workflow
    assert "schedule:" not in workflow


def test_ecb_import_keeps_private_database_access_on_self_hosted_runner() -> None:
    workflow = (ROOT / ".github/workflows/ecb-fx.yml").read_text()

    assert "runs-on: [self-hosted, linux, x64, penge]" in workflow
    assert "DATABASE_URL: ${{ secrets.DATABASE_URL }}" in workflow


def test_every_buildx_setup_has_an_explicit_unique_builder_name() -> None:
    """Teardown must not depend on a generated name or a step output.

    `steps.buildx.outputs.name` is unset if the setup step dies after creating
    the builder, and a generated `builder-<uuid>` is unattributable, so a
    leaked builder cannot be swept safely. Guards #287.
    """
    builder_names = {
        ".github/workflows/ci.yml": [
            "BUILDX_BUILDER_NAME: penge-ci-build-"
            "${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.app }}",
            "BUILDX_BUILDER_NAME: penge-ci-publish-"
            "${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.app }}",
        ],
        ".github/workflows/release.yml": [
            "BUILDX_BUILDER_NAME: penge-release-"
            "${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.app }}",
        ],
    }

    seen: list[str] = []
    for workflow, names in builder_names.items():
        content = (ROOT / workflow).read_text()
        for name in names:
            assert content.count(name) == 1, f"{workflow}: {name}"
            seen.append(name)
        # Every setup step consumes the env var rather than defaulting to a
        # generated name.
        assert content.count("name: ${{ env.BUILDX_BUILDER_NAME }}") == len(names)

    assert len(set(seen)) == len(seen), "builder names must be unique per job"


def test_every_buildx_setup_has_an_explicit_teardown() -> None:
    workflows = (
        ROOT / ".github/workflows/ci.yml",
        ROOT / ".github/workflows/release.yml",
    )

    setup_count = 0
    teardown_count = 0
    volume_teardown_count = 0
    for workflow in workflows:
        content = workflow.read_text()
        setup_count += content.count("docker/setup-buildx-action@")
        teardown_count += content.count('docker buildx rm --force "$BUILDX_BUILDER_NAME" || true')
        # A running BuildKit container pins its *named* state volume, so
        # `docker volume prune` alone never reclaims it.
        volume_teardown_count += content.count(
            'docker volume rm --force "buildx_buildkit_${BUILDX_BUILDER_NAME}0_state"'
        )

    assert setup_count == 3
    assert teardown_count == setup_count
    assert volume_teardown_count == setup_count
    # The stale teardown condition silently skipped cleanup whenever the setup
    # step failed before publishing outputs.
    for workflow in workflows:
        assert "${{ steps.buildx.outputs.name }}" not in workflow.read_text()


def test_teardown_never_prunes_beyond_its_own_job() -> None:
    """A blanket prune would destroy a concurrent matrix job's cache."""
    for workflow in (".github/workflows/ci.yml", ".github/workflows/release.yml"):
        content = (ROOT / workflow).read_text()
        assert "docker system prune" not in content
        assert "buildx prune" not in content
        assert "docker volume prune" not in content


def test_ci_images_are_run_scoped_and_removed() -> None:
    """A shared `:ci` tag leaks the superseded image on every run."""
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    tag = "CI_IMAGE_TAG: penge/${{ matrix.app }}:ci-${{ github.run_id }}-${{ github.run_attempt }}"

    assert ci.count(tag) == 1
    assert "tags: penge/${{ matrix.app }}:ci\n" not in ci
    assert ci.count("tags: ${{ env.CI_IMAGE_TAG }}") == 1
    assert ci.count('docker run --rm "$CI_IMAGE_TAG"') == 1
    assert ci.count('docker image rm --force "$CI_IMAGE_TAG"') == 1


def test_buildkit_cache_cap_uses_a_real_ceiling() -> None:
    """`keepBytes`/`reservedSpace` is a floor, not a cap: it bounds nothing."""
    for workflow in (".github/workflows/ci.yml", ".github/workflows/release.yml"):
        content = (ROOT / workflow).read_text()
        assert content.count('                maxUsedSpace = "2GB"') == content.count(
            "docker/setup-buildx-action@"
        )
        assert "keepBytes =" not in content
        assert "reservedSpace =" not in content


def test_runner_maintenance_is_concurrency_safe() -> None:
    workflow = (ROOT / ".github/workflows/runner-maintenance.yml").read_text()

    assert "group: runner-maintenance" in workflow
    # Cancelling a sweep mid-prune is how half-removed state accumulates.
    assert "cancel-in-progress: false" in workflow
    assert "./deploy/runner/docker-gc.sh --max-age-hours" in workflow


def test_runner_gc_units_are_scheduled_within_the_age_threshold() -> None:
    """The host timer must fire far more often than resources can pile up."""
    service = (ROOT / "deploy/runner/penge-docker-gc.service").read_text()
    timer = (ROOT / "deploy/runner/penge-docker-gc.timer").read_text()

    assert "ExecStart=/usr/local/bin/penge-docker-gc --max-age-hours 2" in service
    assert "OnCalendar=hourly" in timer
    # Reboots are one of the ways a builder leaks; catch up after one.
    assert "Persistent=true" in timer


def test_web_ui_job_has_budget_for_build_test_and_lint() -> None:
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    job = ci.split("\n  web-ui:\n", 1)[1].split("\n  mcp:\n", 1)[0]

    assert re.search(r"^    timeout-minutes: 20$", job, re.MULTILINE)
    assert "pnpm install --frozen-lockfile" in job
    steps = [
        "pnpm --filter @penge/web build",
        "pnpm --filter @penge/web test --maxWorkers=2 --testTimeout=60000",
        "pnpm --filter @penge/web lint",
    ]
    positions = [job.index(step) for step in steps]
    assert positions == sorted(positions)


def test_image_matrix_jobs_isolate_docker_configuration() -> None:
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    release = (ROOT / ".github/workflows/release.yml").read_text()
    docker_config = (
        "DOCKER_CONFIG: /tmp/penge-docker-"
        "${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.app }}"
    )

    assert ci.count(docker_config) == 2
    assert release.count(docker_config) == 1
    assert ci.count('cp "$DOCKER_CONFIG/config.json" "$ATTEST_HOME/.docker/config.json"') == 1
    assert release.count('cp "$DOCKER_CONFIG/config.json" "$ATTEST_HOME/.docker/config.json"') == 1
    attest_home = "\n          HOME: ${{ runner.temp }}/attest-home-${{ matrix.app }}"
    assert ci.count(attest_home) == 1
    assert release.count(attest_home) == 1


def test_host_web_container_is_loopback_only_and_auto_updated() -> None:
    quadlet = (ROOT / "deploy/host/penge-web.container").read_text()

    assert "Image=ghcr.io/autoditac/penge/web:main" in quadlet
    assert "AutoUpdate=registry" in quadlet
    assert "PublishPort=127.0.0.1:8082:8080" in quadlet
    assert "Notify=healthy" in quadlet


def test_host_chat_container_is_loopback_only_read_only_and_local_mode() -> None:
    quadlet = (ROOT / "deploy/host/penge-chat.container").read_text()

    assert "Image=ghcr.io/autoditac/penge/chat:main" in quadlet
    assert "AutoUpdate=registry" in quadlet
    assert "PublishPort=127.0.0.1:8002:3000" in quadlet
    assert "Environment=PENGE_CHAT_RUNTIME_MODE=local" in quadlet
    assert "Environment=PENGE_CHAT_ALLOW_CONTAINER_BIND=1" in quadlet
    assert "Environment=PENGE_CHAT_MCP_VAULT_ROOT=/data/vault" in quadlet
    assert "Environment=PENGE_CHAT_MCP_SIM_INPUTS_DIR=/data/sim" in quadlet
    assert "Environment=PENGE_CHAT_MCP_TAX_INPUTS_DIR=/data/tax" in quadlet
    assert "EnvironmentFile=/etc/penge/penge-chat.env" in quadlet
    assert "Volume=/var/lib/penge/chat/vault:/data/vault:ro" in quadlet
    assert "Volume=/var/lib/penge/chat/sim:/data/sim:ro" in quadlet
    assert "Volume=/var/lib/penge/chat/tax:/data/tax:ro" in quadlet
    assert "ReadOnly=true" in quadlet
    assert "NoNewPrivileges=true" in quadlet
    assert "DropCapability=all" in quadlet
    assert "Tmpfs=/run/secrets:rw,nosuid,nodev,noexec,mode=0755,size=1m" in quadlet
    assert "Notify=healthy" in quadlet


def test_image_matrices_build_and_publish_web_api_and_chat() -> None:
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    release = (ROOT / ".github/workflows/release.yml").read_text()

    assert ci.count("app: [web, api, chat]") == 2
    assert release.count("app: [web, api, chat]") == 1
    assert "./apps/chat/dist/src/server.js" in ci
    assert "./apps/mcp/dist/server.js" in ci
    assert "./apps/mcp/dist/tools/index.js" in ci
    assert "computeTaxYearTool().handler" in ci
    assert "runScenarioTool().handler" in ci
    assert "answerPlanningQuestionTool().handler" in ci


def test_host_nginx_routes_spa_to_web_container_and_api_separately() -> None:
    nginx = (ROOT / "deploy/host/penge.nginx.conf").read_text()

    assert "server_name penge.example.test;" in nginx
    assert "proxy_pass http://127.0.0.1:8082;" in nginx
    assert "proxy_pass http://$penge_api_upstream;" in nginx
    assert "proxy_pass http://127.0.0.1:8002/;" in nginx
    assert "root  /var/www/penge;" not in nginx


@pytest.mark.parametrize(
    ("path", "is_api"),
    [
        ("/household", False),
        ("/household/", False),
        ("/household/transactions", True),
        ("/household/transactions/synthetic-id/classification", True),
        ("/household/categories", True),
        ("/household/merchants", True),
        ("/household/rules", True),
        ("/household/reports/summary", True),
        ("/household/payment-details", True),
        ("/vendors/reference-index/status", True),
        ("/vendors/reference-index/records", True),
        ("/meta/freshness", True),
        ("/connections", True),
        ("/household-other", False),
        ("/vendors-other", False),
        ("/", False),
    ],
)
def test_host_nginx_routes_household_api_without_shadowing_spa(path: str, is_api: bool) -> None:
    nginx = (ROOT / "deploy/host/penge.nginx.conf").read_text()
    location = re.search(r"location ~ (\S+) \{([^}]+)\}", nginx)
    assert location is not None
    assert bool(re.search(location.group(1), path)) is is_api
    api_block = location.group(2)
    assert "auth_request /oauth2/auth;" in api_block
    assert "proxy_pass http://$penge_api_upstream;" in api_block
    assert "proxy_read_timeout 300s;" in api_block
    assert "proxy_send_timeout 300s;" in api_block
    assert "add_header Vary Accept always;" in api_block


@pytest.mark.parametrize("path", ["report", "categories", "merchants", "rules", "transactions"])
@pytest.mark.parametrize(
    "accept",
    [
        "text/html",
        "text/html,application/xhtml+xml",
        "application/json",
        "",
        "*/*",
        "application/json,text/html",
    ],
)
def test_host_household_shared_urls_distinguish_document_and_api_requests(
    path: str, accept: str
) -> None:
    nginx = (ROOT / "deploy/host/penge.nginx.conf").read_text()
    accept_map = re.search(r"map \$http_accept \$penge_household_upstream \{([^}]+)\}", nginx)
    uri_map = re.search(r"map \$uri \$penge_api_upstream \{([^}]+)\}", nginx)
    assert accept_map is not None
    assert uri_map is not None
    assert "default 127.0.0.1:8001;" in accept_map.group(1)
    html_route = re.search(r"~\*(\S+) (127\.0\.0\.1:\d+);", accept_map.group(1))
    household_route = re.search(r"~(\S+) \$penge_household_upstream;", uri_map.group(1))
    assert html_route is not None
    assert household_route is not None
    assert re.search(household_route.group(1), f"/household/{path}")
    upstream = (
        html_route.group(2)
        if re.search(html_route.group(1), accept, re.IGNORECASE)
        else "127.0.0.1:8001"
    )
    assert upstream == ("127.0.0.1:8082" if "text/html" in accept else "127.0.0.1:8001")
    assert "default 127.0.0.1:8001;" in uri_map.group(1)


def test_web_image_uses_same_origin_and_ask_api_defaults() -> None:
    containerfile = (ROOT / "apps/web/Containerfile").read_text()

    assert "ARG VITE_PENGE_API_URL=same-origin" in containerfile
    assert "ENV VITE_PENGE_API_URL=${VITE_PENGE_API_URL}" in containerfile
    assert "ARG VITE_PENGE_CHAT_BASE_URL=/ask/api/" in containerfile
    assert "ENV VITE_PENGE_CHAT_BASE_URL=${VITE_PENGE_CHAT_BASE_URL}" in containerfile


def test_ask_routes_proxy_authenticated_api_and_block_multiuser_oauth() -> None:
    nginx = (ROOT / "deploy/host/penge.nginx.conf").read_text()

    assert "location = /ask {" in nginx
    assert "location @penge_ask_sign_in {" in nginx
    assert "location ^~ /ask/ {" in nginx
    assert "location ^~ /ask/api/oauth/ {" in nginx
    assert "location ^~ /ask/api/ {" in nginx
    assert "proxy_pass http://127.0.0.1:8082$penge_ask_spa_uri;" in nginx
    assert "proxy_pass http://127.0.0.1:8002/;" in nginx
    assert "proxy_buffering off;" in nginx
    assert "proxy_request_buffering off;" in nginx
    assert "proxy_pass http://127.0.0.1:8123;" not in nginx


@pytest.mark.parametrize(
    ("path", "is_public_pwa_asset"),
    [
        ("/manifest.webmanifest", True),
        ("/favicon.svg", True),
        ("/favicon.ico", True),
        ("/apple-touch-icon.png", True),
        ("/icon-192.png", True),
        ("/icon-512.png", True),
        ("/icon-maskable-512.png", True),
        ("/sw.js", False),
        ("/", False),
        ("/index.html", False),
        ("/ask", False),
        ("/accounts", False),
        ("/household/transactions", False),
        ("/manifest.webmanifest.bak", False),
        ("/icon-192.png/extra", False),
    ],
)
def test_host_nginx_allows_only_static_pwa_manifest_and_icons_without_auth(
    path: str, is_public_pwa_asset: bool
) -> None:
    nginx = (ROOT / "deploy/host/penge.nginx.conf").read_text()
    matches = list(re.finditer(r"location ~ (\S+) \{([^}]+)\}", nginx))
    assert len(matches) == 2
    pwa_pattern, pwa_block = matches[1].group(1), matches[1].group(2)

    assert bool(re.search(pwa_pattern, path)) is is_public_pwa_asset
    assert "auth_request" not in pwa_block
    assert "proxy_pass http://127.0.0.1:8082;" in pwa_block
    assert 'add_header X-Robots-Tag "noindex, nofollow" always;' in pwa_block
    assert 'add_header X-Content-Type-Options "nosniff" always;' in pwa_block
