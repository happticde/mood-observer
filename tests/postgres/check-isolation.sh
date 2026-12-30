#!/bin/sh
# Only HTTP test hosts get random host loopback ports. PostgreSQL stays inside Docker.
set -eu
case "${1:-18}" in
    17|18) major=${1:-18} ;;
    *) echo "Usage: sh tests/postgres/check-isolation.sh [17|18] [--home [--manual|--android|--emulator [capture|check-ins]|--rehearsal]|--registration|--sessions|--enrollment DIR|--enrollment-group DIR GROUP]" >&2; exit 2 ;;
esac

sdk=mcr.microsoft.com/dotnet/sdk:10.0-noble
bundle=
group=all
transport=
suite=all
probes=
case "${2:-}" in
    --enrollment|--enrollment-group) bundle=${3:?Expected the unpacked hash-wasm directory} ;;
esac
if [ "${2:-}" = --enrollment-group ]; then
    case "${4:-}" in
        core|sync|peers|history|supplemental|android-limited|android-full) group=$4 ;;
        *) echo "Expected core, sync, peers, history, supplemental, android-limited or android-full" >&2; exit 2 ;;
    esac
    echo "Partial enrollment check: $group only"
fi
case "${2:-}" in
    "") host=tests/postgres/isolation; set -- --network=none ;;
    --home)
        case "${3:-}" in
            "") group=desktop ;;
            --manual) group=manual ;;
            --rehearsal)
                group=rehearsal
                probes="--volume=$PWD/tests/postgres/sessions:/repo/tests/postgres/sessions:ro" ;;
            --android|--emulator)
                group=${3#--}
                case "$group:$#:${4-}" in
                    android:3:|emulator:3:) ;;
                    emulator:4:capture|emulator:4:check-ins) suite=$4 ;;
                    *) echo "Only --emulator accepts a suite (capture or check-ins)" >&2; exit 2 ;;
                esac
                transport=$(python3 -B tests/home/phone.py "$group") ;;
            *) echo "Expected --home [--manual|--android|--emulator|--rehearsal]" >&2; exit 2 ;;
        esac
        host=tests/home/service
        # The paired driver proxies the service inside the disposable network.
        if [ "$group" = rehearsal ]; then set -- -p 127.0.0.1::8080 -p 127.0.0.1::8083
        elif [ -n "$transport" ]; then set -- -p 127.0.0.1::8081
        else set -- -p 127.0.0.1::8080; fi ;;
    --registration) host=tests/postgres/registration; set -- -p 127.0.0.1::8080 ;;
    --sessions|--enrollment|--enrollment-group) host=tests/postgres/sessions; set -- -p 127.0.0.1::8080 -p 127.0.0.1::8081 ;;
    *) echo "Unknown check" >&2; exit 2 ;;
esac
if [ -n "$bundle" ]; then set -- "$@" -p 127.0.0.1::8082 -p 127.0.0.1::8083; fi
database=
service=
builder=
runner=
cleanup() {
    status=$?
    trap '' HUP INT TERM
    if [ -n "$runner" ]; then
        kill -TERM "$runner" 2>/dev/null || true
        wait "$runner" || status=1
    fi
    if [ -n "$service" ]; then docker stop -t 2 "$service" >/dev/null || status=1; fi
    if [ -n "$database" ]; then docker stop -t 1 "$database" >/dev/null || status=1; fi
    if [ -n "$builder" ]; then docker stop -t 1 "$builder" >/dev/null || status=1; fi
    exit "$status"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM

builder=$(docker run --rm -d --pull=never -v /out \
    ${probes:+"$probes"} \
    -v "$PWD/$host:/repo/$host:ro" \
    -v "$PWD/tests/postgres/SessionService.props:/repo/tests/postgres/SessionService.props:ro" \
    -v "$PWD/tests/postgres/isolation/Runtime.cs:/repo/tests/postgres/isolation/Runtime.cs:ro" \
    -v "$PWD/server/AccountTransaction.cs:/repo/server/AccountTransaction.cs:ro" \
    -v "$PWD/server/registration:/repo/server/registration:ro" \
    -v "$PWD/server/sessions:/repo/server/sessions:ro" \
    -w "/repo/$host" -e DOTNET_CLI_TELEMETRY_OPTOUT=1 "$sdk" sleep infinity)

# Only the build needs NuGet.
docker exec "$builder" dotnet publish -c Release --artifacts-path /tmp/build -o /out
if [ "$group" = rehearsal ]; then
    docker exec "$builder" dotnet publish -c Release --artifacts-path /tmp/update -o /out/updated \
        -p:DefineConstants=REHEARSAL_UPDATE
    docker exec -w /repo/tests/postgres/sessions "$builder" dotnet publish -c Release \
        --artifacts-path /tmp/probes -o /out/probes
fi
database=$(docker run --rm -d --pull=never "$@" --user postgres \
    --read-only --tmpfs /tmp:rw,nosuid,nodev,size=256m \
    --entrypoint sleep "postgres:$major-alpine" infinity)
docker exec "$database" sh -ec '
    export PGHOST=/tmp PGDATA=/tmp/cluster
    initdb -A trust --locale=C --encoding=UTF8 >/dev/null
    pg_ctl -l /tmp/server.log -o "-k /tmp -h 127.0.0.1" -w start
    psql -X -Atc "SHOW server_version"
    createuser mood_migration
    createuser mood_runtime
    createuser mood_admin
'
create_instance() {
    docker exec "$database" createdb -h /tmp --owner=mood_migration "$1"
    for migration in server/migrations/*.sql; do
        docker exec -i "$database" psql -X -h /tmp -U mood_migration -d "$1" \
            -q -1 -v ON_ERROR_STOP=1 -f - < "$migration"
    done
}

if [ "$host" = tests/postgres/isolation ]; then
    create_instance mood_isolation_test
    docker run --rm --init --ulimit core=0 --pull=never --network="container:$database" \
        --volumes-from "$builder:ro" -w /out "$sdk" timeout 60 dotnet Isolation.dll
else
    create_instance first
    create_instance second
    if [ "$host" = tests/home/service ]; then
        if [ -n "$transport" ]; then
            python3 -B tests/home/host.py "$database" "$builder" "$sdk" "$group" "$transport" "$suite" &
            runner=$!
            result=0
            wait "$runner" || result=$?
            runner=
            exit "$result"
        else
            node tests/home/run.mjs "$database" "$builder" "$sdk" "$group"
        fi
        exit
    fi
    if [ "$host" = tests/postgres/sessions ]; then
        node tests/postgres/sessions/check.mjs "$database" "$builder" "$sdk" "$bundle" "$group"
        exit
    fi
    service=$(docker run --rm -d --init --ulimit core=0 --pull=never --network="container:$database" \
        --volumes-from "$builder:ro" -w /out "$sdk" dotnet Registration.dll)
    address=$(docker port "$database" 8080/tcp)
    node tests/postgres/registration/check.mjs "$database" "$service" "http://$address"
fi
