-- A transition closes one generation. Keep its signed evidence and the
-- identifiers and keys of every known device, including pending applicants.
CREATE TABLE mood.history_transitions (
    ordinal bigint GENERATED ALWAYS AS IDENTITY,
    account_id uuid NOT NULL REFERENCES mood.first_enrollments ON DELETE CASCADE,
    history_id bytea NOT NULL CHECK (length(history_id) = 16),
    generation bytea NOT NULL CHECK (length(generation) = 16),
    transition_id bytea NOT NULL CHECK (length(transition_id) = 16),
    evidence bytea NOT NULL,
    transition bytea NOT NULL,
    excluded text[] NOT NULL,
    PRIMARY KEY (account_id, generation),
    UNIQUE (account_id, transition_id)
);
ALTER TABLE mood.history_transitions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_transitions ON mood.history_transitions FOR SELECT TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT (account_id, excluded) ON mood.history_transitions TO mood_runtime;

-- Keep package and recovery-copy columns private. Both reads require the
-- session authenticated for this transaction and the current history.
CREATE FUNCTION mood.recovery_material(presented bytea)
RETURNS TABLE (root bytea, signature bytea, package bytea, proof bytea, archives bytea[], latest bytea)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT e.root, e.signature, e.package, e.proof,
        ARRAY(SELECT h.evidence FROM mood.history_transitions h WHERE h.account_id = e.account_id
            AND h.history_id = decode(convert_from(e.root, 'UTF8')::json ->> 5, 'hex') ORDER BY h.ordinal),
        (SELECT h.transition FROM mood.history_transitions h WHERE h.account_id = e.account_id
            ORDER BY h.ordinal DESC LIMIT 1)
    FROM mood.first_enrollments e JOIN mood.device_access a USING (account_id)
    WHERE e.account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
        AND e.account_id = mood.session_account(presented)
        AND mood.reauthenticated(presented, a.enrolled_at)
$$;

CREATE FUNCTION mood.recovery_batch(presented bytea, cursor_id bytea, target text)
RETURNS TABLE (record bytea, device bytea, recovery bytea)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT r.record, r.device, r.recovery
    FROM mood.first_enrollments e JOIN mood.device_access a USING (account_id)
    JOIN mood.revisions r USING (account_id)
    WHERE e.account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
        AND e.account_id = mood.session_account(presented)
        AND mood.reauthenticated(presented, a.enrolled_at)
        AND (target = '' OR (target = convert_from(e.root, 'UTF8')::json ->> 7
            AND NOT target = ANY(a.blocked) AND NOT target = ANY(a.revoked)))
        AND r.history_id = decode(convert_from(e.root, 'UTF8')::json ->> 5, 'hex')
        AND r.operation_id > cursor_id
    ORDER BY r.operation_id LIMIT 3
$$;

-- The service verifies signatures and the complete parent under the account
-- and grant locks. Recheck scope and freshness at the write. A fresh start
-- replaces the account code, recovery of the same history leaves it alone.
CREATE FUNCTION mood.commit_recovery(presented bytea, body bytea, signature bytea, package bytea,
    proof bytea, evidence bytea, transition bytea, replacement bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    owner_id uuid := NULLIF(current_setting('app.account_id', true), '')::uuid;
    old_root json;
    new_root json := convert_from(body, 'UTF8')::json;
    change json := convert_from(transition, 'UTF8')::json;
    previous text[];
    candidate text[];
    fresh boolean := change ->> 2 = 'fresh-start';
BEGIN
    SELECT convert_from(e.root, 'UTF8')::json INTO old_root
    FROM mood.first_enrollments e JOIN mood.device_access a USING (account_id)
    WHERE e.account_id = owner_id AND e.account_id = mood.session_account(presented)
        AND mood.reauthenticated(presented, a.enrolled_at)
        AND change ->> 7 = encode(sha256(e.root), 'hex')
        AND change ->> 11 = encode(sha256(body), 'hex')
        AND new_root ->> 3 = convert_from(e.root, 'UTF8')::json ->> 3
        AND new_root ->> 4 = owner_id::text;
    IF NOT FOUND THEN RETURN false; END IF;
    IF fresh AND EXISTS (SELECT FROM mood.local_accounts WHERE account_id = owner_id
        AND replacement IN (recovery_verifier, replacement_verifier)) THEN RETURN false; END IF;

    previous := ARRAY(SELECT old_root ->> i FROM generate_series(7, 13) i)
        || ARRAY(SELECT convert_from(p.request, 'UTF8')::json ->> i
                 FROM mood.pairings p CROSS JOIN unnest(ARRAY[8,10,11,12,13]) i WHERE p.account_id = owner_id);
    candidate := ARRAY(SELECT new_root ->> i FROM generate_series(7, CASE WHEN fresh THEN 13 ELSE 11 END) i);
    IF candidate && previous OR new_root ->> 6 = old_root ->> 6 OR EXISTS (
        SELECT FROM mood.history_transitions h WHERE h.account_id = owner_id AND
            (h.excluded && candidate OR h.generation = decode(new_root ->> 6, 'hex')
             OR (fresh AND h.history_id = decode(new_root ->> 5, 'hex'))))
        THEN RETURN false;
    END IF;
    INSERT INTO mood.history_transitions (account_id, history_id, generation, transition_id, evidence, transition, excluded)
    VALUES (owner_id, decode(old_root ->> 5, 'hex'), decode(old_root ->> 6, 'hex'),
        decode(change ->> 10, 'hex'), evidence, transition, previous)
    ON CONFLICT DO NOTHING;
    IF NOT FOUND THEN RETURN false; END IF;

    UPDATE mood.local_accounts SET session_generation = session_generation + 1,
        replacement_verifier = CASE WHEN fresh THEN replacement ELSE replacement_verifier END,
        replacement_issued_at = CASE WHEN fresh THEN clock_timestamp() ELSE replacement_issued_at END
    WHERE account_id = owner_id;
    -- Cascades remove outstanding session and device challenges and all
    -- old pairing copies. No operation receipt or encrypted revision changes.
    DELETE FROM mood.sessions WHERE account_id = owner_id;
    DELETE FROM mood.pairings WHERE account_id = owner_id;
    DELETE FROM mood.device_access WHERE account_id = owner_id;
    UPDATE mood.first_enrollments SET root = body, signature = commit_recovery.signature,
        package = commit_recovery.package, proof = commit_recovery.proof WHERE account_id = owner_id;
    INSERT INTO mood.device_access (account_id) VALUES (owner_id);
    RETURN true;
END
$$;

REVOKE EXECUTE ON FUNCTION mood.recovery_material(bytea), mood.recovery_batch(bytea, bytea, text),
    mood.commit_recovery(bytea, bytea, bytea, bytea, bytea, bytea, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.recovery_material(bytea), mood.recovery_batch(bytea, bytea, text),
    mood.commit_recovery(bytea, bytea, bytea, bytea, bytea, bytea, bytea, bytea) TO mood_runtime;
