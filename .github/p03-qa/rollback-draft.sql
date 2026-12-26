-- Stop issuing grants and accepting events before rollback. Keep the
-- revocation handler, old verification material and expiry worker available.
BEGIN;
REVOKE INSERT ON p03_private.milestone FROM p03_ingest;
COMMIT;
-- After verified erasure and grant expiry, isolate the idle receiver.
-- REVOKE ALL ON ALL TABLES IN SCHEMA p03_private FROM p03_ingest;
-- REVOKE USAGE ON SCHEMA p03_private FROM p03_ingest;
-- Retain purge privileges and its schedule until independent empty checks.
