-- Keep the signed chain and the latest confirmations under the existing
-- per-account lock. A new tip invalidates every earlier confirmation.
ALTER TABLE mood.device_access
    ADD COLUMN revocations bytea[] NOT NULL DEFAULT '{}',
    ADD COLUMN confirmations bytea[] NOT NULL DEFAULT '{}',
    ADD COLUMN revoked text[] NOT NULL DEFAULT '{}';
GRANT UPDATE (revocations, confirmations) ON mood.device_access TO mood_runtime;

-- Only append one signed removal. The runtime cannot directly rewrite
-- the derived set of removed enrollments or read reset challenges.
CREATE FUNCTION mood.record_revocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    n integer := cardinality(NEW.revocations);
    target text;
BEGIN
    IF n <> cardinality(OLD.revocations) + 1
        OR NEW.revocations[1:n-1] IS DISTINCT FROM OLD.revocations THEN
        RAISE EXCEPTION 'Invalid revocation history';
    END IF;
    target := convert_from(NEW.revocations[n], 'UTF8')::json ->> 8;
    IF target IS NULL OR target !~ '^[0-9a-f]{32}$' OR target = ANY(OLD.revoked) THEN
        RAISE EXCEPTION 'Invalid revocation target';
    END IF;
    NEW.revoked := array_append(OLD.revoked, target);
    NEW.confirmations := '{}';
    DELETE FROM mood.reset_challenges WHERE account_id = NEW.account_id AND device_id = target;
    RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION mood.record_revocation() FROM PUBLIC;
CREATE TRIGGER record_revocation BEFORE UPDATE OF revocations ON mood.device_access
    FOR EACH ROW EXECUTE FUNCTION mood.record_revocation();

CREATE OR REPLACE FUNCTION mood.issue_reset(owner_id uuid, target text, nonce_hash bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.local_accounts WHERE account_id = owner_id FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM FROM mood.device_access WHERE account_id = owner_id
        AND NOT target = ANY(blocked) AND NOT target = ANY(revoked) FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    INSERT INTO mood.reset_challenges (account_id, device_id, digest, expires_at)
    SELECT owner_id, target, nonce_hash, clock_timestamp() + interval '1 minute'
    FROM mood.first_enrollments WHERE account_id = owner_id AND
        (convert_from(root, 'UTF8')::json ->> 7 = target OR EXISTS (
            SELECT FROM mood.pairings WHERE account_id = owner_id AND device_id = target
                AND configuration IS NOT NULL))
    ON CONFLICT (account_id, device_id) DO UPDATE
        SET digest = excluded.digest, expires_at = excluded.expires_at;
END
$$;

-- A retirement deletes its session. Take the exclusive account lock
-- before any shared session lock, in the same order as password reset.
CREATE FUNCTION mood.retirement_account(presented bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.local_accounts a JOIN mood.sessions s USING (account_id)
        WHERE s.verifier = presented FOR UPDATE OF a;
    RETURN mood.session_account(presented);
END
$$;
REVOKE EXECUTE ON FUNCTION mood.retirement_account(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.retirement_account(bytea) TO mood_runtime;
