-- Stop issuing grants and accepting events before rollback. Keep the
-- revocation handler, old verification material and expiry worker available.
BEGIN;
REVOKE INSERT ON p03_private.milestone FROM p03_ingest;
REVOKE INSERT(marker,expires_ms) ON p03_private.counted FROM p03_ingest;
-- Preserve SELECT(marker) and DELETE for confirmed erasure, including after expiry.
COMMIT;
-- After verified erasure and grant expiry, isolate the idle receiver.
-- REVOKE SELECT(marker) ON p03_private.counted FROM p03_ingest;
-- REVOKE ALL ON ALL TABLES IN SCHEMA p03_private FROM p03_ingest;
-- REVOKE USAGE ON SCHEMA p03_private FROM p03_ingest;
-- Retain purge privileges and its schedule until independent empty checks.
