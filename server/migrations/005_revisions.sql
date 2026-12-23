-- One outstanding challenge per session. Logout or rotation discards it.
-- Do not expose a verifier accepted by the session functions to the runtime.
ALTER TABLE mood.sessions
    ADD COLUMN revision_scope bytea GENERATED ALWAYS AS (sha256(verifier)) STORED,
    ADD UNIQUE (account_id, revision_scope);
CREATE TABLE mood.revision_challenges (
    account_id uuid NOT NULL REFERENCES mood.first_enrollments ON DELETE CASCADE,
    session_scope bytea NOT NULL,
    digest bytea NOT NULL CHECK (length(digest) = 32),
    expires_at timestamptz NOT NULL,
    PRIMARY KEY (account_id, session_scope),
    FOREIGN KEY (account_id, session_scope) REFERENCES mood.sessions (account_id, revision_scope)
        ON DELETE CASCADE
);
ALTER TABLE mood.revision_challenges ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_challenges ON mood.revision_challenges TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT SELECT, INSERT, DELETE, UPDATE (digest, expires_at) ON mood.revision_challenges TO mood_runtime;

-- The first writer, grant and recipients are pinned by the activated public root.
GRANT SELECT (root) ON mood.first_enrollments TO mood_runtime;

-- Commit both signed key copies with the record and its receipt. A new
-- encryption attempt or generation cannot create another operation.
CREATE TABLE mood.revisions (
    account_id uuid NOT NULL REFERENCES mood.first_enrollments ON DELETE CASCADE,
    history_id bytea NOT NULL CHECK (length(history_id) = 16),
    operation_id bytea NOT NULL CHECK (length(operation_id) = 16),
    record bytea NOT NULL CHECK (length(record) BETWEEN 1 AND 132096),
    device bytea NOT NULL CHECK (length(device) BETWEEN 1 AND 2048),
    recovery bytea NOT NULL CHECK (length(recovery) BETWEEN 1 AND 2048),
    receipt bytea NOT NULL CHECK (length(receipt) = 32),
    PRIMARY KEY (account_id, history_id, operation_id)
);
ALTER TABLE mood.revisions ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_revisions ON mood.revisions TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
GRANT INSERT, SELECT (account_id, history_id, operation_id, record, device, receipt)
    ON mood.revisions TO mood_runtime;
