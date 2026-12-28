-- Review only. Outside supabase/migrations. Requires pre-provisioned roles
-- p03_ingest and p03_purge, neither a schema owner nor an elevated member.
BEGIN;
DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('p03_ingest','p03_purge')
      AND NOT (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) <> 2
     OR EXISTS (SELECT FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.member
                WHERE r.rolname IN ('p03_ingest','p03_purge')) THEN
    RAISE EXCEPTION 'Check isolated roles before deployment';
  END IF;
END $$;
CREATE SCHEMA p03_private;
REVOKE ALL ON SCHEMA p03_private FROM PUBLIC, anon, authenticated, service_role, p03_ingest, p03_purge;
GRANT USAGE ON SCHEMA p03_private TO p03_ingest, p03_purge;
CREATE TABLE p03_private.milestone (
  participant_id uuid NOT NULL CHECK (participant_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
  event text NOT NULL CHECK (event IN ('plan_selected','first_workout_saved','return_d1_d7')),
  event_day date NOT NULL CHECK (isfinite(event_day)),
  PRIMARY KEY (participant_id,event)
);
CREATE TABLE p03_private.revoked (
  marker text PRIMARY KEY CHECK (marker ~ '^[0-9a-f]{64}$'),
  expires_ms bigint NOT NULL CHECK (expires_ms > 0)
);
-- Opaque per-grant/per-milestone tag only. No date, name or participant column.
CREATE TABLE p03_private.counted (
  marker text PRIMARY KEY CHECK (marker ~ '^[0-9a-f]{64}$'),
  expires_ms bigint NOT NULL CHECK (expires_ms > 0)
);
-- One counted row per accepted event. Recheck its immutable deadline inside
-- COMMIT, after a client-side pause and before the database makes it visible.
CREATE FUNCTION p03_private.check_write_deadline() RETURNS trigger
 LANGUAGE plpgsql SET search_path = pg_catalog AS $deadline$
BEGIN
  IF floor(extract(epoch FROM clock_timestamp())*1000) >= NEW.expires_ms THEN
    RAISE EXCEPTION 'P03 write expired' USING ERRCODE='P0329';
  END IF;
  IF clock_timestamp() - transaction_timestamp() >= interval '15 seconds' THEN
    RAISE EXCEPTION 'P03 transaction too long' USING ERRCODE='P0315';
  END IF;
  RETURN NULL;
END;
$deadline$;
REVOKE ALL ON FUNCTION p03_private.check_write_deadline() FROM PUBLIC, anon, authenticated,
 service_role, p03_ingest, p03_purge;
CREATE CONSTRAINT TRIGGER p03_write_deadline AFTER INSERT ON p03_private.counted
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION p03_private.check_write_deadline();

REVOKE ALL ON ALL TABLES IN SCHEMA p03_private FROM PUBLIC, anon, authenticated, service_role, p03_ingest, p03_purge;
ALTER TABLE p03_private.milestone ENABLE ROW LEVEL SECURITY;
ALTER TABLE p03_private.milestone FORCE ROW LEVEL SECURITY;
ALTER TABLE p03_private.revoked ENABLE ROW LEVEL SECURITY;
ALTER TABLE p03_private.revoked FORCE ROW LEVEL SECURITY;
ALTER TABLE p03_private.counted ENABLE ROW LEVEL SECURITY;
ALTER TABLE p03_private.counted FORCE ROW LEVEL SECURITY;
GRANT SELECT(marker), INSERT(marker,expires_ms), DELETE ON p03_private.counted TO p03_ingest;
GRANT SELECT, INSERT, DELETE ON p03_private.milestone TO p03_ingest;
GRANT SELECT, INSERT ON p03_private.revoked TO p03_ingest;
CREATE POLICY own_events ON p03_private.milestone FOR ALL TO p03_ingest
 USING (participant_id::text=current_setting('p03.participant',true))
 WITH CHECK (participant_id::text=current_setting('p03.participant',true)
  AND floor(extract(epoch FROM clock_timestamp())*1000) < nullif(current_setting('p03.deadline',true),'')::bigint
  AND event_day BETWEEN (clock_timestamp() AT TIME ZONE 'UTC')::date-3
                    AND (clock_timestamp() AT TIME ZONE 'UTC')::date+1);
CREATE POLICY own_marker ON p03_private.revoked FOR ALL TO p03_ingest
 USING (marker=current_setting('p03.marker',true))
 WITH CHECK (marker=current_setting('p03.marker',true)
  AND expires_ms::text=current_setting('p03.deadline',true)
  AND expires_ms <= floor(extract(epoch FROM clock_timestamp())*1000)+2505600000);
-- A write is scoped to one tag. Only erasure is scoped to all three tags.
CREATE POLICY read_counted ON p03_private.counted FOR SELECT TO p03_ingest
 USING (marker=ANY(string_to_array(current_setting('p03.counted',true),','))
  AND (expires_ms > floor(extract(epoch FROM clock_timestamp())*1000)
       OR cardinality(string_to_array(current_setting('p03.counted',true),','))=3));
CREATE POLICY add_counted ON p03_private.counted FOR INSERT TO p03_ingest
 WITH CHECK (marker=current_setting('p03.counted',true)
  AND expires_ms::text=current_setting('p03.deadline',true)
  AND expires_ms > floor(extract(epoch FROM clock_timestamp())*1000)
  AND expires_ms <= floor(extract(epoch FROM clock_timestamp())*1000)+2505600000);
CREATE POLICY erase_counted ON p03_private.counted FOR DELETE TO p03_ingest
 USING (cardinality(string_to_array(current_setting('p03.counted',true),','))=3
  AND marker=ANY(string_to_array(current_setting('p03.counted',true),',')));
GRANT DELETE ON p03_private.milestone, p03_private.revoked, p03_private.counted TO p03_purge;
GRANT SELECT(event_day) ON p03_private.milestone TO p03_purge;
GRANT SELECT(expires_ms) ON p03_private.revoked, p03_private.counted TO p03_purge;
-- event_day can be one UTC day ahead. Purge on day +28 for at least
-- a day of scheduling margin before the 30-day ceiling.
CREATE POLICY expired_events ON p03_private.milestone FOR ALL TO p03_purge
 USING (event_day <= (now() AT TIME ZONE 'UTC')::date-28) WITH CHECK (false);
CREATE POLICY expired_counted ON p03_private.counted FOR ALL TO p03_purge
 USING (expires_ms <= floor(extract(epoch FROM now())*1000)) WITH CHECK (false);
CREATE POLICY expired_markers ON p03_private.revoked FOR ALL TO p03_purge
 USING (expires_ms <= floor(extract(epoch FROM now())*1000)) WITH CHECK (false);
COMMIT;

-- Before admission, the purge role must also install and verify expiry-draft.sql.
