#!/bin/sh
set -eu

if ! /usr/bin/mountpoint -q /sys/fs/bpf; then
    /usr/bin/mount -t bpf -o mode=0700,nosuid,nodev,noexec bpf /sys/fs/bpf
fi

fstype=$(/usr/bin/findmnt -rn -M /sys/fs/bpf -o FSTYPE)
if [ "$fstype" != bpf ]; then
    echo "Expected bpffs at /sys/fs/bpf, found $fstype" >&2
    exit 1
fi
