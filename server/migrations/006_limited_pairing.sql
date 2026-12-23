-- Earlier sessions do not count as a fresh password check for recovery.
ALTER TABLE mood.sessions ADD COLUMN authenticated_at timestamptz;
ALTER TABLE mood.sessions ALTER COLUMN authenticated_at SET DEFAULT clock_timestamp();
CREATE FUNCTION mood.reauthenticated(presented bytea, after_grant timestamptz) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT EXISTS (
        SELECT FROM mood.sessions
        WHERE verifier = presented
          AND account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
          AND authenticated_at > after_grant
          AND authenticated_at > clock_timestamp() - interval '5 minutes'
    )
$$;
REVOKE EXECUTE ON FUNCTION mood.reauthenticated(bytea, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.reauthenticated(bytea, timestamptz) TO mood_runtime;

-- One additional enrollment for the immutable first history. Only an expired,
-- unapproved request can be replaced. The first day stays inside the ciphertext.
CREATE TABLE mood.pairings (
    account_id uuid PRIMARY KEY REFERENCES mood.first_enrollments ON DELETE CASCADE,
    request bytea NOT NULL CHECK (length(request) BETWEEN 1 AND 2048),
    expires_at timestamptz NOT NULL,
    approval bytea CHECK (length(approval) BETWEEN 1 AND 2048),
    approved_at timestamptz,
    configuration bytea CHECK (length(configuration) BETWEEN 1 AND 34816),
    full_request bytea CHECK (length(full_request) BETWEEN 1 AND 2048),
    full_grant bytea CHECK (length(full_grant) BETWEEN 1 AND 2048),
    CHECK ((approval IS NULL) = (approved_at IS NULL)),
    CHECK (configuration IS NULL OR approval IS NOT NULL),
    CHECK (full_request IS NULL OR configuration IS NOT NULL),
    CHECK (full_grant IS NULL OR full_request IS NOT NULL)
);
ALTER TABLE mood.pairings ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_pairing ON mood.pairings TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT, INSERT (account_id, request, expires_at),
    UPDATE (request, expires_at, approval, approved_at, configuration, full_request, full_grant)
    ON mood.pairings TO mood_runtime;

CREATE TABLE mood.pairing_copies (
    account_id uuid NOT NULL REFERENCES mood.pairings ON DELETE CASCADE,
    grant_digest bytea NOT NULL CHECK (length(grant_digest) = 32),
    receipt bytea NOT NULL CHECK (length(receipt) = 32),
    copy bytea NOT NULL CHECK (length(copy) BETWEEN 1 AND 2048),
    PRIMARY KEY (account_id, grant_digest, receipt)
);
ALTER TABLE mood.pairing_copies ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_pairing_copy ON mood.pairing_copies TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT, INSERT ON mood.pairing_copies TO mood_runtime;
