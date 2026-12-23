-- Authentication state has no direct runtime or console grants.
ALTER TABLE mood.local_accounts ADD COLUMN session_generation bigint NOT NULL DEFAULT 0;
CREATE TABLE mood.sessions (
    verifier bytea PRIMARY KEY CHECK (length(verifier) = 32),
    account_id uuid NOT NULL REFERENCES mood.local_accounts ON DELETE CASCADE,
    generation bigint NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_by_account ON mood.sessions (account_id, expires_at);

CREATE FUNCTION mood.local_credential(name_key text)
RETURNS TABLE (account_id uuid, password_hash text, session_generation bigint)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT a.account_id, a.password_hash, a.session_generation
    FROM mood.local_accounts a WHERE a.normalized_name = name_key
$$;

CREATE FUNCTION mood.start_session(owner_id uuid, checked_generation bigint, issued bytea, previous bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    -- A reset during password verification must not turn old credentials into a new session.
    PERFORM FROM mood.local_accounts
        WHERE account_id = owner_id AND session_generation = checked_generation FOR SHARE;
    IF NOT FOUND THEN RETURN false; END IF;

    DELETE FROM mood.sessions WHERE verifier = previous
        OR (account_id = owner_id AND (expires_at <= clock_timestamp() OR generation <> checked_generation));
    INSERT INTO mood.sessions VALUES (issued, owner_id, checked_generation, clock_timestamp() + interval '15 minutes');
    RETURN true;
END
$$;

CREATE FUNCTION mood.session_account(presented bytea) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    owner_id uuid;
    expiry timestamptz;
BEGIN
    -- Hold both rows through the protected operation. Check time after any lock wait.
    SELECT s.account_id, s.expires_at INTO owner_id, expiry
    FROM mood.sessions s JOIN mood.local_accounts a USING (account_id)
    WHERE s.verifier = presented AND s.generation = a.session_generation
    FOR SHARE OF a, s;
    IF expiry > clock_timestamp() THEN RETURN owner_id; END IF;
    RETURN NULL;
END
$$;

CREATE FUNCTION mood.end_session(presented bytea) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    DELETE FROM mood.sessions s USING mood.local_accounts a
    WHERE s.verifier = presented AND s.account_id = a.account_id
    RETURNING s.generation = a.session_generation AND s.expires_at > clock_timestamp()
$$;

REVOKE EXECUTE ON FUNCTION mood.local_credential(text), mood.start_session(uuid, bigint, bytea, bytea),
    mood.session_account(bytea), mood.end_session(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.local_credential(text), mood.start_session(uuid, bigint, bytea, bytea),
    mood.session_account(bytea), mood.end_session(bytea) TO mood_runtime;
