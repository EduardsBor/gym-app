begin;
set local role authenticated;
set local request.jwt.claim.sub='10000000-0000-4000-8000-000000000005';
insert into public.health_consent_log(action,text_version) values ('grant','2026-12-02');
commit;
do $$
begin
 if (select array_agg(id order by id) from public.health_consent_log) is distinct from array[1,2,41]::bigint[]
   or (select last_value=41 and is_called from public.health_consent_log_id_seq) is not true
   or (select user_id= '10000000-0000-4000-8000-000000000005'::uuid and action='grant'
       from public.health_consent_log where id=41) is not true then
  raise exception 'lab_sequence_after_restore';
 end if;
end $$;
