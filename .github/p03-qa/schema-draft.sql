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
REVOKE ALL ON ALL TABLES IN SCHEMA p03_private FROM PUBLIC, anon, authenticated, service_role, p03_ingest, p03_purge;
ALTER TABLE p03_private.milestone ENABLE ROW LEVEL SECURITY;
ALTER TABLE p03_private.milestone FORCE ROW LEVEL SECURITY;
ALTER TABLE p03_private.revoked ENABLE ROW LEVEL SECURITY;
ALTER TABLE p03_private.revoked FORCE ROW LEVEL SECURITY;
GRANT SELECT, INSERT, DELETE ON p03_private.milestone TO p03_ingest;
GRANT SELECT, INSERT ON p03_private.revoked TO p03_ingest;
CREATE POLICY own_events ON p03_private.milestone FOR ALL TO p03_ingest
 USING (participant_id::text=current_setting('p03.participant',true))
 WITH CHECK (participant_id::text=current_setting('p03.participant',true)
  AND event_day BETWEEN (now() AT TIME ZONE 'UTC')::date-3 AND (now() AT TIME ZONE 'UTC')::date+1);
CREATE POLICY own_marker ON p03_private.revoked FOR ALL TO p03_ingest
 USING (marker=current_setting('p03.marker',true))
 WITH CHECK (marker=current_setting('p03.marker',true));
GRANT DELETE ON p03_private.milestone, p03_private.revoked TO p03_purge;
GRANT SELECT(event_day) ON p03_private.milestone TO p03_purge;
GRANT SELECT(expires_ms) ON p03_private.revoked TO p03_purge;
-- event_day can be one UTC day ahead. Purge on day +28 for at least
-- a day of scheduling margin before the 30-day ceiling.
CREATE POLICY expired_events ON p03_private.milestone FOR ALL TO p03_purge
 USING (event_day <= (now() AT TIME ZONE 'UTC')::date-28) WITH CHECK (false);
CREATE POLICY expired_markers ON p03_private.revoked FOR ALL TO p03_purge
 USING (expires_ms <= floor(extract(epoch FROM now())*1000)) WITH CHECK (false);
COMMIT;

-- Before admission, the purge role must also install and verify expiry-draft.sql.
