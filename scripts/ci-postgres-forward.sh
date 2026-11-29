#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 3 ]]; then
    echo "Usage: ci-postgres-forward.sh LOCAL_PORT SERVICE_HOST SERVICE_PORT" >&2
    exit 2
fi

log="${RUNNER_TEMP:?}/postgres-forward.log"
if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then
    echo "PostgreSQL loopback port $1 is already in use" >&2
    exit 1
fi

socat "TCP-LISTEN:$1,bind=127.0.0.1,reuseaddr,fork" "TCP:$2:$3" >"$log" 2>&1 &
forwarder=$!

for attempt in {1..10}; do
    if ! kill -0 "$forwarder" 2>/dev/null; then
        wait "$forwarder" || true
        cat "$log" >&2
        echo "PostgreSQL loopback forwarder exited" >&2
        exit 1
    fi
    if (echo > "/dev/tcp/127.0.0.1/$1") 2>/dev/null; then
        echo "$forwarder"
        exit 0
    fi
    sleep 1
done

kill "$forwarder"
wait "$forwarder" || true
cat "$log" >&2
echo "PostgreSQL loopback forwarder did not start" >&2
exit 1
