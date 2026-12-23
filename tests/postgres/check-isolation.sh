#!/bin/sh
# A1 uses only disposable containers. The database never publishes a port.
set -eu
case "${1:-18}" in
    17|18) major=${1:-18} ;;
    *) echo "Usage: sh tests/postgres/check-isolation.sh [17|18]" >&2; exit 2 ;;
esac

sdk=mcr.microsoft.com/dotnet/sdk:10.0-noble
host=tests/postgres/isolation
database=
builder=$(docker run --rm -d --pull=never -v /out \
    -v "$PWD/$host:/repo/$host:ro" \
    -v "$PWD/server/AccountTransaction.cs:/repo/server/AccountTransaction.cs:ro" \
    -w "/repo/$host" -e DOTNET_CLI_TELEMETRY_OPTOUT=1 "$sdk" sleep infinity)
cleanup() {
    status=$?
    if [ -n "$database" ]; then docker stop -t 1 "$database" >/dev/null || status=1; fi
    docker stop -t 1 "$builder" >/dev/null || status=1
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Only the build needs NuGet. Run the published host on isolated loopback.
docker exec "$builder" dotnet publish -c Release --artifacts-path /tmp/build -o /out
database=$(docker run --rm -d --pull=never --network=none --user postgres \
    --read-only --tmpfs /tmp:rw,nosuid,nodev,size=256m \
    --entrypoint sleep "postgres:$major-alpine" infinity)
docker exec "$database" sh -ec '
    export PGHOST=/tmp PGDATA=/tmp/cluster
    initdb -A trust --locale=C --encoding=UTF8 >/dev/null
    pg_ctl -l /tmp/server.log -o "-k /tmp -h 127.0.0.1" -w start
    psql -X -Atc "SHOW server_version"
    createuser mood_migration
    createuser mood_runtime
    createdb --owner=mood_migration mood_isolation_test
'
docker exec -i "$database" psql -X -h /tmp -U mood_migration -d mood_isolation_test \
    -q -1 -v ON_ERROR_STOP=1 -f - < server/migrations/001_account_operations.sql

docker run --rm --init --ulimit core=0 --pull=never --network="container:$database" \
    --volumes-from "$builder:ro" -w /out "$sdk" timeout 60 dotnet Isolation.dll
