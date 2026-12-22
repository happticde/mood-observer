#!/bin/sh
# Disposable experiment for ADR-002. Never connects to an existing database.
set -eu
case "${1:-18}" in
    17|18) major=${1:-18} ;;
    *) echo "Usage: sh tests/postgres/check-rls.sh [17|18]" >&2; exit 2 ;;
esac

docker run --rm -i --pull=never --network=none --user postgres \
    --read-only --tmpfs /tmp:rw,nosuid,nodev,size=256m \
    --entrypoint sh "postgres:$major-alpine" -ec '
    export PGHOST=/tmp PGDATA=/tmp/cluster
    initdb -A trust > /dev/null
    pg_ctl -l /tmp/server.log -o "-k /tmp -c listen_addresses=" -w start
    psql -X -Atc "SHOW server_version"
    cat > /tmp/checks.sql
    psql -X -v ON_ERROR_STOP=1 -v setup=1 -q -d postgres -f /tmp/checks.sql
    pg_dump -Fc -f /tmp/sample.dump postgres
    createdb restored
    pg_restore --exit-on-error -d restored /tmp/sample.dump
    psql -X -v ON_ERROR_STOP=1 -v setup=0 -q -d restored -f /tmp/checks.sql
    pg_ctl -m fast -w stop
' <<'SQL'
\if :setup
CREATE ROLE sync_runtime NOLOGIN NOSUPERUSER NOBYPASSRLS;
CREATE TABLE changes (
    account_id text NOT NULL,
    operation_id integer NOT NULL,
    payload text NOT NULL,
    PRIMARY KEY (account_id, operation_id)
);
INSERT INTO changes VALUES ('a', 1, 'first'), ('b', 1, 'second');
ALTER TABLE changes ENABLE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, UPDATE, DELETE ON changes TO sync_runtime;
CREATE POLICY own_changes ON changes TO sync_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), ''))
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), ''));

\endif

-- One physical connection. The runtime role owns neither the table nor its policy.
SET ROLE sync_runtime;
BEGIN;
SET LOCAL app.account_id = 'a';
DO $$
BEGIN
    IF (SELECT array_agg(payload) FROM changes) IS DISTINCT FROM ARRAY['first'] THEN
        RAISE EXCEPTION 'A must see only its own record';
    END IF;
    UPDATE changes SET payload = 'forbidden' WHERE account_id = 'b';
    IF FOUND THEN RAISE EXCEPTION 'Foreign update succeeded'; END IF;
    DELETE FROM changes WHERE account_id = 'b';
    IF FOUND THEN RAISE EXCEPTION 'Foreign delete succeeded'; END IF;
    BEGIN
        INSERT INTO changes VALUES ('b', 2, 'forbidden');
        RAISE EXCEPTION 'Foreign insert succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
    BEGIN
        UPDATE changes SET account_id = 'b', operation_id = 3 WHERE account_id = 'a';
        RAISE EXCEPTION 'Ownership change succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
COMMIT;

BEGIN;
DO $$
BEGIN
    IF EXISTS (SELECT FROM changes) THEN RAISE EXCEPTION 'Scope leaked after commit'; END IF;
END $$;
SET LOCAL app.account_id = 'b';
DO $$
BEGIN
    IF (SELECT array_agg(payload) FROM changes) IS DISTINCT FROM ARRAY['second'] THEN
        RAISE EXCEPTION 'B must see only its own record';
    END IF;
    INSERT INTO changes VALUES ('b', 2, 'retry');
    INSERT INTO changes VALUES ('b', 2, 'retry') ON CONFLICT DO NOTHING;
    IF (SELECT count(*) FROM changes) <> 2 THEN RAISE EXCEPTION 'Retry mismatch'; END IF;
END $$;
ROLLBACK;

DO $$
BEGIN
    IF EXISTS (SELECT FROM changes) THEN RAISE EXCEPTION 'Scope leaked after rollback'; END IF;
    BEGIN
        INSERT INTO changes VALUES ('a', 2, 'forbidden');
        RAISE EXCEPTION 'Insert without an account succeeded';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
END $$;
BEGIN;
SET LOCAL app.account_id = 'a';
DO $$
BEGIN
    UPDATE changes SET payload = 'allowed';
    IF NOT FOUND OR (SELECT count(*) FROM changes) <> 1 THEN
        RAISE EXCEPTION 'Expected exactly one accessible row after returning to A';
    END IF;
END $$;
ROLLBACK;
SELECT current_database() AS database, 'Account isolation passed' AS result;
SQL
