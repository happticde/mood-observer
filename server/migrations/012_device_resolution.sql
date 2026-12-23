-- Keep obsolete applicant keys for the reuse check without occupying the
-- single slot for a new comparison. Only the trigger can abandon a request.
ALTER TABLE mood.pairings ADD COLUMN abandoned boolean NOT NULL DEFAULT false;
DROP INDEX mood.one_pending_pairing;
CREATE UNIQUE INDEX one_pending_pairing ON mood.pairings (account_id)
    WHERE configuration IS NULL AND NOT abandoned;

-- A common successor advances the same serialized tip as a removal. The
-- signed row distinguishes suspended grants from permanent revocations.
-- Both exclude the old identity from every service operation.
CREATE OR REPLACE FUNCTION mood.record_revocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    n integer := cardinality(NEW.revocations);
    change json;
    target text;
BEGIN
    IF n <> cardinality(OLD.revocations) + 1
        OR NEW.revocations[1:n-1] IS DISTINCT FROM OLD.revocations THEN
        RAISE EXCEPTION 'Invalid revocation history';
    END IF;
    change := convert_from(NEW.revocations[n], 'UTF8')::json;
    IF change ->> 2 = 'resolve' THEN
        NEW.revoked := string_to_array(change ->> 12, ',') || string_to_array(change ->> 13, ',');
        IF NOT OLD.revoked <@ NEW.revoked OR
            EXISTS (SELECT FROM unnest(NEW.revoked) id WHERE id !~ '^[0-9a-f]{32}$') THEN
            RAISE EXCEPTION 'Invalid resolution exclusions';
        END IF;
        UPDATE mood.pairings SET abandoned = true
            WHERE account_id = NEW.account_id AND configuration IS NULL AND NOT abandoned;
        DELETE FROM mood.revision_challenges WHERE account_id = NEW.account_id;
    ELSE
        target := change ->> 8;
        IF target IS NULL OR target !~ '^[0-9a-f]{32}$' OR target = ANY(OLD.revoked) THEN
            RAISE EXCEPTION 'Invalid revocation target';
        END IF;
        NEW.revoked := array_append(OLD.revoked, target);
    END IF;
    NEW.confirmations := '{}';
    DELETE FROM mood.reset_challenges WHERE account_id = NEW.account_id AND device_id = ANY(NEW.revoked);
    RETURN NEW;
END
$$;

-- Recovery already archives all registered ids and keys. Include identities
-- known only from a competing branch in the same reuse check.
CREATE FUNCTION mood.archive_exclusions() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
    change json := convert_from(NEW.transition, 'UTF8')::json;
BEGIN
    NEW.excluded := NEW.excluded || (SELECT revoked FROM mood.device_access WHERE account_id = NEW.account_id);
    IF json_array_length(change) = 17 THEN
        NEW.excluded := NEW.excluded || string_to_array(change ->> 14, ',') || string_to_array(change ->> 15, ',');
    END IF;
    RETURN NEW;
END
$$;
REVOKE EXECUTE ON FUNCTION mood.archive_exclusions() FROM PUBLIC;
CREATE TRIGGER archive_exclusions BEFORE INSERT ON mood.history_transitions
    FOR EACH ROW EXECUTE FUNCTION mood.archive_exclusions();
