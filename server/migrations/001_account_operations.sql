CREATE SCHEMA mood;
CREATE TABLE mood.account_operations (
    account_id uuid NOT NULL,
    operation_id uuid NOT NULL,
    PRIMARY KEY (account_id, operation_id)
);

GRANT USAGE ON SCHEMA mood TO mood_runtime;
GRANT SELECT, INSERT, UPDATE, DELETE ON mood.account_operations TO mood_runtime;
ALTER TABLE mood.account_operations ENABLE ROW LEVEL SECURITY;
CREATE POLICY own_operations ON mood.account_operations TO mood_runtime
    USING (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid)
    WITH CHECK (account_id = NULLIF(current_setting('app.account_id', true), '')::uuid);
