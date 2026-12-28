-- Draft only. Run in a separate reviewed connection as the purge role.
-- Requires pg_cron scheduling rights for that role. Never install as postgres.
BEGIN;
DO $$
BEGIN
  IF current_user <> 'p03_purge' OR session_user <> 'p03_purge' THEN
    RAISE EXCEPTION 'A dedicated purge session is required';
  END IF;
  IF EXISTS (SELECT FROM cron.job WHERE jobname='p03-expiry-v1') THEN
    RAISE EXCEPTION 'Review existing schedule before proceeding';
  END IF;
END $$;
SELECT cron.schedule('p03-expiry-v1','*/15 * * * *',$job$
  -- One atomic sweep. Never retire a marker while an admitted writer or
  -- eraser is still committing. A lock timeout fails the job visibly.
  DO $sweep$
  BEGIN
    PERFORM set_config('lock_timeout','20s',true);
    PERFORM pg_advisory_xact_lock(503, 29);
    DELETE FROM p03_private.milestone
      WHERE event_day <= (now() AT TIME ZONE 'UTC')::date-28;
    DELETE FROM p03_private.counted
      WHERE expires_ms <= floor(extract(epoch FROM now())*1000);
    DELETE FROM p03_private.revoked
      WHERE expires_ms <= floor(extract(epoch FROM now())*1000);
  END;
  $sweep$;
$job$);
COMMIT;
