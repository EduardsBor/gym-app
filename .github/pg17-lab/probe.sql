-- Exact negative calls on the same connection. No grant, privileged test function is private and transient.
begin;
create function pg_temp.lab_definer() returns void language plpgsql security definer set search_path=pg_catalog as $$
begin update public.user_state set payload=payload where false; end $$;
revoke all on function pg_temp.lab_definer() from public;
do $$
begin
 begin update public.user_state set payload=payload||'{"wrong":1}'::jsonb;
  raise exception 'lab_unexpected_write';
 exception when sqlstate 'P7501' then null;
 end;
 begin perform pg_temp.lab_definer(); raise exception 'lab_unexpected_definer';
 exception when sqlstate 'P7501' then null;
 end;
end $$;
drop function pg_temp.lab_definer();
commit;
