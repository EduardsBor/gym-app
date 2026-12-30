-- Empty synthetic sandbox only, after explicit successful comparison. No automatic release on failure.
begin;
set local lock_timeout='3s';
lock table public.user_state,public.health_consent_log,public.deleted_accounts in access exclusive mode;
do $$
begin
 if current_database() not in ('postgres','template1') or to_regclass('lab_fixture.only_synthetic') is null
    or (select count(*) from pg_trigger where tgfoid='lab_stop.reject_writes()'::regprocedure
        and tgname='lab_no_write' and tgenabled='A' and tgtype=62
        and tgrelid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass))<>3
 then raise exception 'lab_incomplete_barrier'; end if;
 perform lab_stop.intact();
 if (select verified from lab_stop.cut) is null then
   raise exception 'lab_unconfirmed' using errcode='P7504';
 end if;
 perform lab_stop.expect_stage('006');
 perform lab_stop.validate_cut();
 if (select verified from lab_stop.cut) is distinct from lab_stop.rows_now()::text
    or not exists(select from pg_trigger where tgrelid='public.user_state'::regclass and tgname='lab_check_row'
      and tgfoid='lab_stop.check_row()'::regprocedure and tgenabled='A' and tgtype=17) then
  raise exception 'lab_unverified_state' using errcode='P7503';
 end if;
end $$;
drop trigger lab_check_row on public.user_state;
drop trigger lab_no_write on public.user_state;
drop trigger lab_no_write on public.health_consent_log;
drop trigger lab_no_write on public.deleted_accounts;
do $$ begin perform lab_stop.expect_stage('006'); end $$;
drop function lab_stop.reject_writes();
drop function lab_stop.check_row(),lab_stop.validate_cut(),lab_stop.projection(jsonb,jsonb),lab_stop.intact(),lab_stop.rows_now(),lab_stop.side();
drop function lab_stop.identities(),lab_stop.expect_stage(text),lab_stop.definition();
drop table lab_stop.cut;
drop schema lab_stop;
commit;
