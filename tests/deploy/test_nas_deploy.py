import os
import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).parents[2]


def test_ci_image_build_uses_isolated_job_container() -> None:
    config = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    job = config["jobs"]["container-images"]
    assert "@sha256:" in job["container"]["image"]
    assert job["strategy"]["matrix"]["app"] == ["web", "api"]
    build = next(step for step in job["steps"] if step.get("name") == "Build application image")
    assert "podman --storage-driver=vfs build" in build["run"]
    assert "--layers=false" in build["run"]
    smoke = next(step for step in job["steps"] if step.get("name") == "Boot smoke-test (api)")
    assert smoke["if"] == "matrix.app == 'api'"


def test_nested_runtime_probe_checks_private_namespaces(tmp_path: Path) -> None:
    config = yaml.safe_load((ROOT / ".github/workflows/runner-maintenance.yml").read_text())
    step = next(
        item
        for item in config["jobs"]["runtime-probe"]["steps"]
        if item.get("name") == "Verify isolated nested runtime"
    )
    binary = tmp_path / "podman"
    binary.write_text(
        "#!/usr/bin/env bash\n"
        "set -eu\n"
        'if [[ " $* " == *" run "* ]]; then\n'
        '  [[ " $* " == *" --runtime=/usr/local/bin/crun "* ]]\n'
        '  [[ " $* " == *" --network none "* ]]\n'
        '  [[ " $* " == *" --cgroups=disabled "* ]]\n'
        '  [[ " $* " == *" --uidmap=0:0:65536 "* && " $* " == *" --gidmap=0:0:65536 "* ]]\n'
        '  [[ " $* " == *" --pid=private "* && " $* " == *" --uts=host "* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-proc,destination=/proc,ro"* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-pts,destination=/dev/pts,ro"* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-cgroup,destination=/sys/fs/cgroup,ro"* ]]\n'
        '  [[ -d "$HOME/empty-proc" && -z "$(ls -A "$HOME/empty-proc")" ]]\n'
        '  [[ -d "$HOME/empty-pts" && -z "$(ls -A "$HOME/empty-pts")" ]]\n'
        '  [[ -d "$HOME/empty-cgroup" && -z "$(ls -A "$HOME/empty-cgroup")" ]]\n'
        '  [[ " $* " == *"os.getpid() == 1"* && " $* " == *"os.listdir(directory)"* ]]\n'
        '  [[ " $* " == *"socket.if_nameindex()"* ]]\n'
        '  grep -qx "default_sysctls = \\[\\]" "$CONTAINERS_CONF_OVERRIDE"\n'
        '  echo checked > "$CHECK_FILE"\n'
        "fi\n"
    )
    binary.chmod(0o755)
    check_file = tmp_path / "checked"
    env = dict(
        os.environ,
        PATH=f"{tmp_path}:{os.environ['PATH']}",
        HOME=str(tmp_path / "home"),
        CHECK_FILE=str(check_file),
    )
    result = subprocess.run(  # noqa: S603 - script is the repository's own workflow action
        ["/bin/bash", "-c", step["run"]], env=env, text=True, capture_output=True, check=False
    )
    assert result.returncode == 0, result.stderr
    assert check_file.read_text().strip() == "checked"


@pytest.mark.parametrize(
    ("path", "step_name", "job"),
    [
        (".github/actions/podman-publish/action.yml", "Build image", None),
        (".github/workflows/runner-maintenance.yml", "Test API image imports", "image-probe"),
        (".github/workflows/ci.yml", "Boot smoke-test (api)", "container-images"),
    ],
)
@pytest.mark.parametrize("valid_checksum", [True, False])
def test_nested_api_import_runs_without_writable_cgroupfs(
    tmp_path: Path, path: str, step_name: str, job: str | None, valid_checksum: bool
) -> None:
    config = yaml.safe_load((ROOT / path).read_text())
    steps = config["runs"]["steps"] if job is None else config["jobs"][job]["steps"]
    step = next(item for item in steps if item.get("name") == step_name)
    binary = tmp_path / "podman"
    binary.write_text(
        "#!/usr/bin/env bash\n"
        "set -eu\n"
        'if [[ " $* " == *" run "* ]]; then\n'
        '  [[ " $* " == *" --cgroups=disabled "* ]] || exit 126\n'
        '  [[ " $* " == *" --network none "* ]] || exit 1\n'
        '  [[ " $* " == *"import penge.api.app;"* ]] || exit 1\n'
        '  [[ " $* " == *"socket.if_nameindex()"* ]] || exit 1\n'
        '  [[ " $* " == *" --runtime=$HOME/bin/crun "* ]] || exit 1\n'
        '  [[ " $* " == *" --uidmap=0:0:65536 "* && " $* " == *" --pid=private "* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-proc,destination=/proc,ro"* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-pts,destination=/dev/pts,ro"* ]]\n'
        '  [[ " $* " == *"source=$HOME/empty-cgroup,destination=/sys/fs/cgroup,ro"* ]]\n'
        '  [[ -d "$HOME/empty-proc" && -z "$(ls -A "$HOME/empty-proc")" ]]\n'
        '  [[ -d "$HOME/empty-pts" && -z "$(ls -A "$HOME/empty-pts")" ]]\n'
        '  [[ -d "$HOME/empty-cgroup" && -z "$(ls -A "$HOME/empty-cgroup")" ]]\n'
        '  [[ "$CONTAINERS_CONF_OVERRIDE" == "$HOME/.config/containers/containers.conf" ]]\n'
        '  grep -qx "default_sysctls = \\[\\]" "$CONTAINERS_CONF_OVERRIDE"\n'
        '  echo checked > "$CHECK_FILE"\n'
        "fi\n"
    )
    binary.chmod(0o755)
    curl = tmp_path / "curl"
    curl.write_text('#!/usr/bin/env bash\nprintf fake > "$3"\n')
    curl.chmod(0o755)
    sha256sum = tmp_path / "sha256sum"
    sha256sum.write_text(
        '#!/usr/bin/env bash\ngrep -q "^8cacae171bb0e5f9"\n'
        f"exit {0 if valid_checksum else 1}\n"
    )
    sha256sum.chmod(0o755)
    check_file = tmp_path / "checked"
    env = dict(
        os.environ,
        PATH=f"{tmp_path}:{os.environ['PATH']}",
        HOME=str(tmp_path / "home"),
        APP="api",
        CI_IMAGE_TAG="localhost/penge-test:api",
        CHECK_FILE=str(check_file),
    )
    result = subprocess.run(  # noqa: S603 - script is the repository's own workflow action
        ["/bin/bash", "-c", step["run"]],
        cwd=ROOT,
        env=env,
        text=True,
        capture_output=True,
        check=False,
    )
    if valid_checksum:
        assert result.returncode == 0, result.stderr
        assert check_file.read_text().strip() == "checked"
    else:
        assert result.returncode != 0
        assert not check_file.exists()


@pytest.mark.parametrize(
    ("tags", "mismatch", "expected_status", "expected_pushes"),
    [
        ("main\nabc123", False, 0, 2),
        ("main\ninvalid/tag", False, 1, 0),
        ("", False, 1, 0),
        ("main\nabc123", True, 1, 2),
    ],
)
def test_podman_publish_validates_tags_and_pushed_digests(
    tmp_path: Path, tags: str, mismatch: bool, expected_status: int, expected_pushes: int
) -> None:
    action = yaml.safe_load((ROOT / ".github/actions/podman-publish/action.yml").read_text())
    push = next(step for step in action["runs"]["steps"] if step.get("id") == "push")
    binary = tmp_path / "podman"
    binary.write_text(
        "#!/usr/bin/env bash\n"
        "set -eu\n"
        'case " $* " in\n'
        '  *" login "*) cat >/dev/null; echo \'{"auths":{}}\' > "$AUTH_FILE" ;;\n'
        '  *" push "*)\n'
        '    echo push >> "$LOG_FILE"\n'
        '    if [[ "$MISMATCH" == 1 && "$(wc -l < "$LOG_FILE")" == 2 ]]; then\n'
        "      printf 'sha256:%064d\\n' 2 > \"$RUNNER_TEMP/pushed-digest\"\n"
        "    else\n"
        "      printf 'sha256:%064d\\n' 1 > \"$RUNNER_TEMP/pushed-digest\"\n"
        "    fi ;;\n"
        "  *) exit 99 ;;\n"
        "esac\n"
    )
    binary.chmod(0o755)
    log = tmp_path / "pushes"
    output = tmp_path / "output"
    env = dict(
        os.environ,
        PATH=f"{tmp_path}:{os.environ['PATH']}",
        APP="api",
        IMAGE="ghcr.io/example/probe",
        TAGS=tags,
        REGISTRY_USER="example",
        REGISTRY_TOKEN=str(tmp_path),
        AUTH_FILE=str(tmp_path / "auth.json"),
        ATTEST_HOME=str(tmp_path / "attest"),
        RUNNER_TEMP=str(tmp_path),
        GITHUB_OUTPUT=str(output),
        LOG_FILE=str(log),
        MISMATCH="1" if mismatch else "0",
    )
    result = subprocess.run(  # noqa: S603 - script is the repository's own workflow action
        ["/bin/bash", "-c", push["run"]], env=env, text=True, capture_output=True, check=False
    )
    assert result.returncode == expected_status, result.stderr
    assert (len(log.read_text().splitlines()) if log.exists() else 0) == expected_pushes
    if expected_status == 0:
        assert output.read_text() == f"digest=sha256:{1:064d}\n"
    else:
        assert not output.exists()


def test_every_buildx_setup_has_an_explicit_unique_builder_name() -> None:
    """Teardown must not depend on a generated name or a step output.

    `steps.buildx.outputs.name` is unset if the setup step dies after creating
    the builder, and a generated `builder-<uuid>` is unattributable, so a
    leaked builder cannot be swept safely. Guards #287.
    """
    builder_names = {
        ".github/workflows/ci.yml": [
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

    assert setup_count == 2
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


def test_ci_images_are_run_scoped_and_inside_the_disposable_job() -> None:
    config = yaml.safe_load((ROOT / ".github/workflows/ci.yml").read_text())
    job = config["jobs"]["container-images"]
    assert job["env"]["CI_IMAGE_TAG"] == (
        "localhost/penge/${{ matrix.app }}:ci-${{ github.run_id }}-${{ github.run_attempt }}"
    )
    assert Path(job["env"]["HOME"]).name == "nested-podman"
    assert "@sha256:" in job["container"]["image"]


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
    content = (ROOT / ".github/workflows/runner-maintenance.yml").read_text()
    workflow = yaml.safe_load(content)
    concurrency = workflow["concurrency"]
    group = concurrency["group"]
    probe_groups = dict(re.findall(r"inputs\.probe\s*==\s*'([^']+)'\s*&&\s*'([^']+)'", group))
    options = workflow[True]["workflow_dispatch"]["inputs"]["probe"]["options"]
    assert set(probe_groups) == set(options)
    assert len(set(probe_groups.values()) | {"runner-maintenance"}) == len(options) + 1
    assert group.strip().endswith("'runner-maintenance' }}")
    assert concurrency["cancel-in-progress"] is False
    assert "docker-gc" not in workflow["jobs"]


def test_runner_gc_units_are_scheduled_within_the_age_threshold() -> None:
    """The host timer must fire far more often than resources can pile up."""
    service = (ROOT / "deploy/runner/penge-docker-gc.service").read_text()
    timer = (ROOT / "deploy/runner/penge-docker-gc.timer").read_text()

    assert "ExecStart=/usr/local/bin/penge-docker-gc --max-age-hours 2" in service
    assert "OnCalendar=hourly" in timer
    # Reboots are one of the ways a builder leaks; catch up after one.
    assert "Persistent=true" in timer


def test_image_matrix_jobs_isolate_docker_configuration() -> None:
    ci = (ROOT / ".github/workflows/ci.yml").read_text()
    release = (ROOT / ".github/workflows/release.yml").read_text()
    docker_config = (
        "DOCKER_CONFIG: /tmp/penge-docker-"
        "${{ github.run_id }}-${{ github.run_attempt }}-${{ matrix.app }}"
    )

    assert ci.count(docker_config) == 1
    assert release.count(docker_config) == 1
    assert ci.count('cp "$DOCKER_CONFIG/config.json" "$ATTEST_HOME/.docker/config.json"') == 1
    assert release.count('cp "$DOCKER_CONFIG/config.json" "$ATTEST_HOME/.docker/config.json"') == 1
    attest_home = "\n          HOME: ${{ runner.temp }}/attest-home-${{ matrix.app }}"
    assert ci.count(attest_home) == 1
    assert release.count(attest_home) == 1


def test_nas_web_container_is_loopback_only_and_auto_updated() -> None:
    quadlet = (ROOT / "deploy/nas/penge-web.container").read_text()

    assert "Image=ghcr.io/autoditac/penge/web:main" in quadlet
    assert "AutoUpdate=registry" in quadlet
    assert "PublishPort=127.0.0.1:8082:8080" in quadlet
    assert "Notify=healthy" in quadlet


def test_nas_nginx_routes_spa_to_web_container_and_api_separately() -> None:
    nginx = (ROOT / "deploy/nas/penge.eigmueller.de.conf").read_text()

    assert "proxy_pass http://127.0.0.1:8082;" in nginx
    assert "proxy_pass http://$penge_api_upstream;" in nginx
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
def test_nas_nginx_routes_household_api_without_shadowing_spa(path: str, is_api: bool) -> None:
    nginx = (ROOT / "deploy/nas/penge.eigmueller.de.conf").read_text()
    location = re.search(r"location ~ (\S+) \{([^}]+)\}", nginx)
    assert location is not None
    assert bool(re.search(location.group(1), path)) is is_api
    api_block = location.group(2)
    assert "auth_request /oauth2/auth;" in api_block
    assert "proxy_pass http://$penge_api_upstream;" in api_block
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
def test_nas_household_shared_urls_distinguish_document_and_api_requests(
    path: str, accept: str
) -> None:
    nginx = (ROOT / "deploy/nas/penge.eigmueller.de.conf").read_text()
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


def test_web_image_targets_the_production_api_origin() -> None:
    containerfile = (ROOT / "apps/web/Containerfile").read_text()

    assert "ARG VITE_PENGE_API_URL=https://penge.eigmueller.de" in containerfile
    assert "ENV VITE_PENGE_API_URL=${VITE_PENGE_API_URL}" in containerfile
