#!/usr/bin/env bash
set -euo pipefail

image="${1:?Image name is required}"
mkdir -p "$HOME/.config/containers" "$HOME/bin" "$HOME/empty-proc" "$HOME/empty-pts" "$HOME/empty-cgroup"
curl -fsSL -o "$HOME/crun-download" \
  https://github.com/containers/crun/releases/download/1.31/crun-1.31-linux-amd64
echo "8cacae171bb0e5f9e275adac2eeb2c6ec8c69fdedff7b008eadd8cdd25b0d349  $HOME/crun-download" | sha256sum -c -
install -m 0755 "$HOME/crun-download" "$HOME/bin/crun"
printf '[containers]\ndefault_sysctls = []\n' > "$HOME/.config/containers/containers.conf"
export CONTAINERS_CONF_OVERRIDE="$HOME/.config/containers/containers.conf"

podman --storage-driver=vfs --runtime="$HOME/bin/crun" run --rm --cgroups=disabled --network none \
  --uidmap=0:0:65536 --gidmap=0:0:65536 --pid=private --uts=host \
  --mount "type=bind,source=$HOME/empty-proc,destination=/proc,ro" \
  --mount "type=bind,source=$HOME/empty-pts,destination=/dev/pts,ro" \
  --mount "type=bind,source=$HOME/empty-cgroup,destination=/sys/fs/cgroup,ro" "$image" \
  python -c 'import os, socket; assert os.getpid() == 1; assert all(not os.listdir(d) for d in ("/proc", "/dev/pts", "/sys/fs/cgroup")); assert {n for _, n in socket.if_nameindex()} == {"lo"}; import penge.api.app; print("api import OK")'
