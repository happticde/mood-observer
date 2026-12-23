-- Positions belong to a single enrollment and grant. A cursor must not
-- reveal unrelated activity or skip a still-uncommitted message.
CREATE TABLE mood.delivery_messages (
    account_id uuid NOT NULL,
    device_id text NOT NULL,
    grant_digest bytea NOT NULL CHECK (length(grant_digest) = 32),
    position bigint NOT NULL CHECK (position > 0),
    envelope bytea NOT NULL CHECK (length(envelope) BETWEEN 1 AND 264192),
    PRIMARY KEY (account_id, device_id, grant_digest, position),
    FOREIGN KEY (account_id, device_id) REFERENCES mood.pairings ON DELETE CASCADE
);
CREATE UNIQUE INDEX one_delivery_message ON mood.delivery_messages
    (account_id, device_id, grant_digest, sha256(envelope));
ALTER TABLE mood.delivery_messages ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_delivery ON mood.delivery_messages TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT, INSERT ON mood.delivery_messages TO mood_runtime;
