-- Only the isolated runner enters here. No capability survives a disconnected backend.
begin;
set local search_path=pg_catalog;
select lab_stop.intact();
create temp table lab_once(db name not null,pid int not null,born timestamptz not null,tx xid8) on commit preserve rows;
do $$
declare t timestamptz;
begin
 select backend_start into t from pg_stat_activity where pid=pg_backend_pid();
 if session_user<>'postgres' or current_user<>session_user or t is null
    or exists(select from pg_attribute where attrelid='public.user_state'::regclass and attname='catalog_commit_v1' and not attisdropped)
    or not exists(select from pg_attribute where attrelid='public.user_state'::regclass and attname='workout_commit_v1' and not attisdropped)
    or (select verified from lab_stop.cut) is not null then
   raise exception 'lab_unverified_operator' using errcode='P7504';
 end if;
 perform lab_stop.expect_stage('005');
 insert into pg_temp.lab_once values(current_database(),pg_backend_pid(),t,null);
end $$;
commit;
