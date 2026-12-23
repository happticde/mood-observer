-- Reserve the scope before the client creates its recovery document.
ALTER TABLE mood.registration_policy ADD COLUMN instance_id uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE mood.invitations ADD COLUMN account_id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid();
-- Earlier accounts have no registration proof. An empty device list cannot supply one.
ALTER TABLE mood.local_accounts
    ADD COLUMN commitment bytea CHECK (length(commitment) = 32),
    ADD COLUMN recovery_verifier bytea CHECK (length(recovery_verifier) = 32),
    ADD CHECK ((commitment IS NULL) = (recovery_verifier IS NULL));

DROP FUNCTION mood.invitation_pending(bytea);
CREATE FUNCTION mood.invitation_scope(code_hash bytea)
RETURNS TABLE (instance_id uuid, account_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT p.instance_id, i.account_id
    FROM mood.registration_policy p CROSS JOIN mood.invitations i
    WHERE p.is_open AND i.digest = code_hash AND mood.invitation_current(i.issued_at, clock_timestamp())
$$;

DROP FUNCTION mood.register_local(bytea, uuid, text, text, text);
CREATE FUNCTION mood.register_local(code_hash bytea, new_id uuid, login text, name_key text,
    credential text, setup bytea, verifier bytea)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    IF setup IS NULL OR verifier IS NULL THEN RETURN false; END IF;
    PERFORM FROM mood.registration_policy WHERE is_open FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    -- Repeat the invitation checks after waiting on the same lock as closure.
    DELETE FROM mood.invitations WHERE digest = code_hash AND account_id = new_id
        AND mood.invitation_current(issued_at, clock_timestamp());
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO mood.local_accounts
        (account_id, username, normalized_name, password_hash, commitment, recovery_verifier)
        VALUES (new_id, login, name_key, credential, setup, verifier);
    RETURN true;
EXCEPTION WHEN unique_violation THEN
    RETURN false;
END
$$;

-- Only the account service can compare the commitment with its private verifier.
-- The signed root binds the instance, account and encrypted package digest.
CREATE FUNCTION mood.match_registration(body bytea, root_signature bytea, encrypted_package bytea)
RETURNS bytea LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
    SELECT a.commitment
    FROM mood.local_accounts a CROSS JOIN mood.registration_policy p,
        (SELECT convert_from(body, 'UTF8')::json AS root) r
    WHERE a.account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
        AND p.instance_id::text = r.root->>3 AND a.account_id::text = r.root->>4
        AND encode(sha256(encrypted_package), 'hex') = r.root->>14
        AND a.commitment = sha256(body || root_signature || a.recovery_verifier)
$$;

-- A permanent first grant, independent of later membership. The runtime can
-- compare an exact retry without reading the recovery package.
CREATE TABLE mood.first_enrollments (
    account_id uuid PRIMARY KEY REFERENCES mood.local_accounts ON DELETE CASCADE,
    root bytea NOT NULL CHECK (length(root) BETWEEN 1 AND 2048),
    signature bytea NOT NULL CHECK (length(signature) = 64),
    package bytea NOT NULL CHECK (length(package) = 92),
    proof bytea NOT NULL CHECK (length(proof) = 64),
    receipt bytea GENERATED ALWAYS AS (sha256(root || signature || package || proof)) STORED
);
ALTER TABLE mood.first_enrollments ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_enrollment ON mood.first_enrollments TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid
        AND mood.match_registration(root, signature, package) IS NOT NULL);
GRANT INSERT (account_id, root, signature, package, proof), SELECT (account_id, receipt)
    ON mood.first_enrollments TO mood_runtime;

REVOKE EXECUTE ON FUNCTION mood.invitation_scope(bytea),
    mood.register_local(bytea, uuid, text, text, text, bytea, bytea),
    mood.match_registration(bytea, bytea, bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION mood.invitation_scope(bytea),
    mood.register_local(bytea, uuid, text, text, text, bytea, bytea),
    mood.match_registration(bytea, bytea, bytea) TO mood_runtime;
