-- A creation has no parent. The signed parent of a later edit must be
-- in the same history. Competing children cannot both commit.
ALTER TABLE mood.revisions
    ADD COLUMN parent_id bytea CHECK (parent_id <> operation_id),
    ADD FOREIGN KEY (account_id, history_id, parent_id)
        REFERENCES mood.revisions (account_id, history_id, operation_id);
CREATE UNIQUE INDEX revision_successor ON mood.revisions (account_id, history_id, parent_id)
    WHERE parent_id IS NOT NULL;
