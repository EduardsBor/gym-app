-- Separate command only after a known 006 COMMIT. Same session required.
begin;
set local search_path=pg_catalog;
do $$
begin
 if session_user<>'postgres' or current_user<>session_user or to_regclass('pg_temp.lab_once') is null then
  raise exception 'lab_no_ticket' using errcode='P7504';
 end if;
 if not exists(select from pg_temp.lab_once t join pg_trigger g on g.xmin=t.tx::xid
     where g.tgrelid='public.user_state'::regclass and g.tgname='user_state_z_catalog_commit_v1'
       and t.db=current_database() and t.pid=pg_backend_pid() and t.born=(select backend_start from pg_stat_activity where pid=pg_backend_pid()))
 then raise exception 'lab_no_commit' using errcode='P7504'; end if;
 perform lab_stop.validate_cut();
 update lab_stop.cut set verified=lab_stop.rows_now()::text,sealed=lab_stop.identities() where verified is null;
 if not found then raise exception 'lab_reused' using errcode='P7504'; end if;
end $$;
drop table pg_temp.lab_once;
commit;
