-- Apply as mood_migration in one transaction. Only the console uses mood_admin.
CREATE TABLE mood.registration_policy (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    is_open boolean NOT NULL
);
INSERT INTO mood.registration_policy (is_open) VALUES (true);

CREATE TABLE mood.invitations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    digest bytea UNIQUE NOT NULL CHECK (length(digest) = 32),
    issued_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE mood.local_accounts (
    account_id uuid PRIMARY KEY,
    username text NOT NULL,
    normalized_name text UNIQUE NOT NULL,
    password_hash text NOT NULL
);

-- Serialize all changes on one persistent row, including when there are no accounts.
CREATE FUNCTION mood.set_registration(accepting boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    UPDATE mood.registration_policy SET is_open = accepting;
    IF NOT accepting THEN
        DELETE FROM mood.invitations;
    END IF;
END
$$;

CREATE FUNCTION mood.issue_invitation() RETURNS TABLE (invitation_id uuid, code text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    -- Create a new row version. A REPEATABLE READ closer with an older snapshot
    -- must retry instead of missing this issuance when it clears invitations.
    UPDATE mood.registration_policy SET is_open = true WHERE is_open;
    IF NOT FOUND THEN RETURN; END IF;

    -- Two independent random UUIDs. Return the bearer code only to this console.
    code := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    INSERT INTO mood.invitations (digest) VALUES (sha256(convert_to(code, 'UTF8')))
        RETURNING id INTO invitation_id;
    RETURN NEXT;
END
$$;

CREATE FUNCTION mood.revoke_invitation(invitation_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.registration_policy FOR UPDATE;
    DELETE FROM mood.invitations WHERE id = invitation_id;
    RETURN FOUND;
END
$$;

CREATE FUNCTION mood.invitation_current(issued timestamptz, checked timestamptz) RETURNS boolean
LANGUAGE sql STABLE RETURN checked < issued + interval '48 hours';

-- Avoid password hashing on arbitrary input. This check grants no write authority.
CREATE FUNCTION mood.invitation_pending(code_hash bytea) RETURNS boolean
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
RETURN EXISTS (
    SELECT FROM mood.invitations
    WHERE digest = code_hash AND mood.invitation_current(issued_at, clock_timestamp())
);

CREATE FUNCTION mood.local_account_id(name_key text) RETURNS uuid
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
RETURN (SELECT account_id FROM mood.local_accounts WHERE normalized_name = name_key);

CREATE FUNCTION mood.register_local(code_hash bytea, new_id uuid, login text, name_key text, credential text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    PERFORM FROM mood.registration_policy WHERE is_open FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    -- Recheck wall time after the lock wait. A transaction timestamp could be stale.
    DELETE FROM mood.invitations
        WHERE digest = code_hash AND mood.invitation_current(issued_at, clock_timestamp());
    IF NOT FOUND THEN RETURN false; END IF;

    INSERT INTO mood.local_accounts (account_id, username, normalized_name, password_hash)
        VALUES (new_id, login, name_key, credential);
    RETURN true;
EXCEPTION WHEN unique_violation THEN
    -- The exception rolls back the deletion too, so another name can be tried.
    RETURN false;
END
$$;

REVOKE EXECUTE ON FUNCTION mood.issue_invitation(), mood.revoke_invitation(uuid),
    mood.set_registration(boolean), mood.local_account_id(text), mood.invitation_pending(bytea),
    mood.register_local(bytea, uuid, text, text, text) FROM PUBLIC;
GRANT USAGE ON SCHEMA mood TO mood_admin;
GRANT SELECT (is_open) ON mood.registration_policy TO mood_admin;
GRANT SELECT (id, issued_at) ON mood.invitations TO mood_admin;
GRANT EXECUTE ON FUNCTION mood.issue_invitation(), mood.revoke_invitation(uuid),
    mood.set_registration(boolean) TO mood_admin;
GRANT EXECUTE ON FUNCTION mood.local_account_id(text), mood.invitation_pending(bytea),
    mood.register_local(bytea, uuid, text, text, text) TO mood_runtime;
