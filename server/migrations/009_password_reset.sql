-- The original verifier is part of the immutable registration commitment.
-- Once a code is spent, only the replacement can authorize another reset.
ALTER TABLE mood.local_accounts
    ADD COLUMN replacement_verifier bytea CHECK (length(replacement_verifier) = 32),
    ADD COLUMN replacement_issued_at timestamptz,
    ADD CHECK (replacement_verifier IS NULL OR recovery_verifier IS NOT NULL),
    ADD CHECK ((replacement_verifier IS NULL) = (replacement_issued_at IS NULL));

-- Like sessions, these are transient. Neither runtime nor console can read them.
CREATE TABLE mood.reset_challenges (
    account_id uuid NOT NULL REFERENCES mood.device_access ON DELETE CASCADE,
    device_id text NOT NULL CHECK (device_id ~ '^[0-9a-f]{32}$'),
    digest bytea NOT NULL CHECK (length(digest) = 32),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (account_id, device_id)
);

-- Always lock the account before a session. A reset takes an exclusive account
-- lock before deleting all its sessions, including their outstanding challenges.
CREATE OR REPLACE FUNCTION mood.session_account(presented bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    owner_id uuid;
    current_generation bigint;
    expiry timestamptz;
BEGIN
    SELECT a.account_id, a.session_generation INTO owner_id, current_generation
    FROM mood.local_accounts a JOIN mood.sessions s USING (account_id)
    WHERE s.verifier = presented FOR SHARE OF a;
    IF NOT FOUND THEN RETURN NULL; END IF;
    SELECT expires_at INTO expiry FROM mood.sessions
    WHERE verifier = presented AND account_id = owner_id AND generation = current_generation FOR SHARE;
    IF expiry > clock_timestamp() THEN RETURN owner_id; END IF;
    RETURN NULL;
END
$$;

-- Limit storage to one nonce per configured device. Replacing a challenge
-- invalidates the previous attempt. Issue no usable proof during a block.
CREATE FUNCTION mood.issue_reset(owner_id uuid, target text, nonce_hash bytea) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.local_accounts WHERE account_id = owner_id FOR SHARE;
    IF NOT FOUND THEN RETURN; END IF;
    PERFORM FROM mood.device_access WHERE account_id = owner_id AND NOT target = ANY(blocked) FOR SHARE;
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

CREATE FUNCTION mood.discard_blocked_resets() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    DELETE FROM mood.reset_challenges WHERE account_id = NEW.account_id AND device_id = ANY(NEW.blocked);
    RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION mood.discard_blocked_resets() FROM PUBLIC;
CREATE TRIGGER discard_blocked_resets AFTER UPDATE OF blocked ON mood.device_access
    FOR EACH ROW EXECUTE FUNCTION mood.discard_blocked_resets();

-- Only a matching nonce opens the transaction for the service to check
-- the current grant and signature. It never authenticates a session.
CREATE FUNCTION mood.lock_device_reset(owner_id uuid, target text, nonce_hash bytea) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT a.account_id FROM mood.local_accounts a JOIN mood.reset_challenges c USING (account_id)
    WHERE a.account_id = owner_id AND c.device_id = target AND c.digest = nonce_hash
    FOR UPDATE OF a
$$;

CREATE FUNCTION mood.reset_password(owner_id uuid, target text, presented bytea,
    credential text, replacement bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    expiry timestamptz;
BEGIN
    PERFORM FROM mood.local_accounts WHERE account_id = owner_id FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF target = '' THEN
        UPDATE mood.local_accounts SET replacement_verifier = replacement, replacement_issued_at = clock_timestamp()
        WHERE account_id = owner_id AND coalesce(replacement_verifier, recovery_verifier) = presented
            AND length(replacement) = 32 AND replacement <> presented;
        IF NOT FOUND THEN RETURN false; END IF;
    ELSE
        -- Consume even a failed signature. Check expiry after any lock wait.
        DELETE FROM mood.reset_challenges
        WHERE account_id = owner_id AND device_id = target AND digest = presented
            AND account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
        RETURNING expires_at INTO expiry;
        IF NOT FOUND OR expiry <= clock_timestamp() OR credential = '' THEN RETURN false; END IF;
    END IF;
    UPDATE mood.local_accounts SET password_hash = credential, session_generation = session_generation + 1
    WHERE account_id = owner_id;
    DELETE FROM mood.sessions WHERE account_id = owner_id;
    DELETE FROM mood.reset_challenges WHERE account_id = owner_id;
    RETURN true;
END
$$;

-- Lock before password confirmation so two concurrent reissues never
-- upgrade shared account locks. Recheck session freshness at the write.
CREATE FUNCTION mood.replacement_credential(presented bytea)
RETURNS TABLE (account_id uuid, password_hash text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.local_accounts a JOIN mood.sessions s USING (account_id)
    WHERE s.verifier = presented FOR UPDATE OF a;
    RETURN QUERY SELECT a.account_id, a.password_hash FROM mood.local_accounts a
        WHERE a.account_id = (SELECT mood.session_account(presented));
END
$$;

CREATE FUNCTION mood.replace_code(owner_id uuid, presented bytea, replacement bytea) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE mood.local_accounts a SET replacement_verifier = replacement, replacement_issued_at = clock_timestamp()
    FROM mood.sessions s WHERE a.account_id = owner_id AND a.replacement_verifier IS NOT NULL
        AND s.account_id = owner_id AND s.verifier = presented AND s.generation = a.session_generation
        AND s.authenticated_at > a.replacement_issued_at AND s.expires_at > clock_timestamp()
        AND s.authenticated_at > clock_timestamp() - interval '5 minutes'
        AND length(replacement) = 32;
    RETURN FOUND;
END
$$;

REVOKE EXECUTE ON FUNCTION mood.issue_reset(uuid, text, bytea), mood.lock_device_reset(uuid, text, bytea),
    mood.reset_password(uuid, text, bytea, text, bytea), mood.replacement_credential(bytea),
    mood.replace_code(uuid, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.issue_reset(uuid, text, bytea), mood.lock_device_reset(uuid, text, bytea),
    mood.reset_password(uuid, text, bytea, text, bytea), mood.replacement_credential(bytea),
    mood.replace_code(uuid, bytea, bytea) TO mood_runtime;
