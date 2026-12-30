begin;
select nextval('public.health_consent_log_id_seq');
select setval('public.health_consent_log_id_seq',40,true);
rollback;
do $$
begin
 if (select max(id) from public.health_consent_log) is distinct from 2::bigint
    or (select last_value=40 and is_called from public.health_consent_log_id_seq) is not true then
  raise exception 'lab_expected_gap';
 end if;
end $$;
