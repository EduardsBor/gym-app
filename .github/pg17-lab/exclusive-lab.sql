-- Synthetic appliance only. Fail if a connection, privileged background path or DDL is unaccounted for.
-- Trusted controller must also fence the OS, dispatcher and private socket. Snapshots alone are insufficient.
do $$
begin
 if current_user<>'postgres' or session_user<>current_user or current_database()<>'postgres'
   or current_setting('server_version_num')<>'170011' or not (current_setting('track_activities')='on')
   or coalesce(current_setting('shared_preload_libraries'),'')<>''
   or current_setting('max_prepared_transactions')<>'0' or pg_is_in_recovery()
   or exists(select from pg_prepared_xacts)
   or exists(select from pg_subscription) or exists(select from pg_publication)
   or exists(select from pg_replication_slots) or exists(select from pg_stat_replication)
   or exists(select from pg_stat_wal_receiver) or exists(select from pg_stat_subscription)
   or exists(select from pg_event_trigger)
   or exists(select from pg_extension where extname<>'plpgsql')
   or exists(select from pg_roles where rolcanlogin and rolname not in ('postgres','gc_gateway'))
   or (select count(*) from pg_stat_activity where pid=pg_backend_pid() and backend_start is not null)<>1
   or exists(select from pg_stat_activity where pid<>pg_backend_pid()
        and (backend_type is null or backend_type not in ('autovacuum launcher','autovacuum worker',
            'background writer','checkpointer','walwriter','logical replication launcher','archiver'))
        and not coalesce(backend_type='client backend' and usename='gc_gateway'
           and datname=current_database() and state='idle' and xact_start is null and client_addr is null
           and (pid::text||'/'||extract(epoch from backend_start)::text)=any(array[__PINNED_IDLE__]::text[]),false))
   or exists(select from pg_trigger where not tgisinternal and tgrelid in
       ('public.user_state'::regclass,'public.deleted_accounts'::regclass,'public.health_consent_log'::regclass)
       and (tgenabled not in ('O','A') or tgname not in ('user_state_guard','health_consent_log_set_uid','lab_no_write',
          'lab_check_row','user_state_workout_guard_v1','workout_revoke_v1','user_state_v3_catalog_v1',
          'user_state_v3_catalog_insert_v1','user_state_z_catalog_commit_v1')))
 then raise exception 'lab_exclusivity_unproved' using errcode='P7505'; end if;
 if to_regclass('lab_stop.cut') is not null then
  perform lab_stop.intact();
  if (select verified is not null from lab_stop.cut) then perform lab_stop.expect_stage('006'); end if;
 end if;
end $$;
