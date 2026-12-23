-- One lock per account, including accounts which have never paired. Keep
-- temporary service blocks separate from the signed grants and key material.
CREATE TABLE mood.device_access (
    account_id uuid PRIMARY KEY REFERENCES mood.first_enrollments ON DELETE CASCADE,
    enrolled_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    blocked text[] NOT NULL DEFAULT '{}'
);
INSERT INTO mood.device_access (account_id) SELECT account_id FROM mood.first_enrollments;
ALTER TABLE mood.device_access ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_device_access ON mood.device_access TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT, UPDATE (blocked) ON mood.device_access TO mood_runtime;

CREATE FUNCTION mood.initialize_device_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
    INSERT INTO mood.device_access (account_id) VALUES (NEW.account_id);
    RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION mood.initialize_device_access() FROM PUBLIC;
CREATE TRIGGER initialize_device_access AFTER INSERT ON mood.first_enrollments
    FOR EACH ROW EXECUTE FUNCTION mood.initialize_device_access();

-- A peer cannot prepare approval for a return before the block exists.
ALTER TABLE mood.revision_challenges ADD COLUMN unblock_target text NOT NULL DEFAULT '';
GRANT UPDATE (unblock_target) ON mood.revision_challenges TO mood_runtime;
