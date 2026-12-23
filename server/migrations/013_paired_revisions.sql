-- Peer writes commit an additional encrypted key for the first enrollment.
-- Its own writes already have that key in device. Keep the existing unique
-- operation constraint and row policies for both directions.
ALTER TABLE mood.revisions
    ADD COLUMN recipient bytea CHECK (length(recipient) BETWEEN 1 AND 2048);
GRANT SELECT (recipient) ON mood.revisions TO mood_runtime;
