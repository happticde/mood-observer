-- Keep signed evidence intact. Field 8 identifies the same recipient in
-- a request and every copy delivered under that grant.
ALTER TABLE mood.pairings ADD COLUMN device_id text;
UPDATE mood.pairings SET device_id = convert_from(request, 'UTF8')::json ->> 8;
ALTER TABLE mood.pairing_copies ADD COLUMN device_id text;
UPDATE mood.pairing_copies SET device_id = convert_from(copy, 'UTF8')::json ->> 8;

ALTER TABLE mood.pairing_copies DROP CONSTRAINT pairing_copies_account_id_fkey;
ALTER TABLE mood.pairings
    DROP CONSTRAINT pairings_pkey,
    ALTER COLUMN device_id SET NOT NULL,
    ADD CHECK (device_id ~ '^[0-9a-f]{32}$' AND
        device_id IS NOT DISTINCT FROM (convert_from(request, 'UTF8')::json ->> 8)),
    ADD PRIMARY KEY (account_id, device_id);
-- Preserve the only pending exchange through configuration delivery.
CREATE UNIQUE INDEX one_pending_pairing ON mood.pairings (account_id) WHERE configuration IS NULL;
GRANT INSERT (device_id), UPDATE (device_id) ON mood.pairings TO mood_runtime;

ALTER TABLE mood.pairing_copies
    DROP CONSTRAINT pairing_copies_pkey,
    ALTER COLUMN device_id SET NOT NULL,
    ADD CHECK (device_id IS NOT DISTINCT FROM (convert_from(copy, 'UTF8')::json ->> 8)),
    ADD PRIMARY KEY (account_id, device_id, grant_digest, receipt),
    ADD FOREIGN KEY (account_id, device_id) REFERENCES mood.pairings ON DELETE CASCADE;
