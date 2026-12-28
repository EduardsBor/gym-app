-- DRAFT ONLY. Apply as table owner, before the client. Requires 001 and 004.
-- Legacy INSERT ... ON CONFLICT DO UPDATE and direct UPDATE share the row lock.
-- This is an additive merge of workout identities, NOT CAS of unrelated fields.
begin;
set local lock_timeout = '5s';
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid='public.user_state'::regclass
                 and tgname='user_state_guard' and tgenabled in ('O','A'))
     or not exists (select 1 from pg_class where oid='public.user_state'::regclass and relrowsecurity)
  then raise exception 'expected consent, account and RLS guards'; end if;
end $$;

-- Existing rows have no receipt. Every subsequent write gets a server-only value.
alter table public.user_state add column workout_commit_v1 uuid;
alter table public.user_state add constraint workout_receipt_required_v1
  check (workout_commit_v1 is not null) not valid;

create function public.guard_workout_history_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  prior jsonb := '{}'::jsonb;
  candidate jsonb;
  incoming jsonb;
  removed jsonb;
  carried jsonb;
  edit jsonb := new.payload->'_historyEdit';
  scrub_only boolean := pg_trigger_depth()>1 and new.payload ? '_historyRevoke';
  rev timestamptz;
  grant_at timestamptz;
  latest_grant timestamptz;
  permit boolean := false;
  versions jsonb[] := '{}';
  clean jsonb;
  pair record;
  changed boolean := false;
  path text[];
  t text;
begin
  if tg_op='UPDATE' then
    if old.user_id is distinct from new.user_id then raise exception 'history_owner_changed'; end if;
    prior := old.payload;
  end if;
  -- The revoke log trigger takes the same user_state row lock (including
  -- the no-row case). Never merge a revoke as a replacement snapshot.
  if scrub_only then
    new.payload := prior;
    edit := null;
  elsif new.payload ? '_historyRevoke' then
    raise exception 'history_invalid';
  end if;
  -- VOLATILE trigger, own log under RLS. Re-read after the row lock.
  -- 004 reserves health_consent_is_active for its definer. An invoker
  -- can read only its own log. Use the same ordering, without new grants.
  select max(created_at) into rev from public.health_consent_log
    where user_id=new.user_id and action='revoke';
  select case when action='grant' and text_version='2026-12-02' then created_at end
    into latest_grant from public.health_consent_log where user_id=new.user_id
    order by created_at desc,id desc limit 1;
  if scrub_only then rev:=greatest(rev,clock_timestamp()); end if;
  foreach t in array array[prior->>'healthConsentRevokedAt',new.payload->>'healthConsentRevokedAt'] loop
    if t is not null then
      begin
        if t ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then rev:=greatest(rev,t::timestamptz);
        elsif t ~ '^[0-9]{1,13}$' then rev:=greatest(rev,to_timestamp(t::float8/1000));
        else raise exception 'invalid revoke'; end if;
      exception when others then
        if not scrub_only then raise exception 'history_consent_invalid'; end if;
      end;
    end if;
  end loop;
  if rev is not null then
    new.payload:=jsonb_set(new.payload,'{healthConsentRevokedAt}',to_jsonb(to_char(rev at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
  end if;
  if not scrub_only and new.payload#>'{consentHealth,v}'='1'::jsonb
     and new.payload#>>'{consentHealth,text_version}'='2026-12-02'
     and new.payload#>>'{consentHealth,at}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T' then
    begin
      grant_at:=(new.payload#>>'{consentHealth,at}')::timestamptz;
      permit:=coalesce(latest_grant is not null and (rev is null or least(latest_grant,grant_at)>rev),false);
    exception when others then permit:=false; end;
  end if;
  new.payload := new.payload - '_historyEdit' - 'active' - 'exHold' - 'tEnd' - 'workoutNotes' - 'healthConsentQueue';
  if edit is not null and (tg_op <> 'UPDATE' or old.workout_commit_v1 is null or
     edit->>'base' is distinct from old.workout_commit_v1::text) then raise exception 'history_version_conflict'; end if;
  if not scrub_only then
    -- Reject corrupt shapes, ambiguous identities and duplicate live IDs. Do not repair by dropping data.
    foreach candidate in array array[prior,new.payload] loop
      if jsonb_typeof(candidate) is distinct from 'object'
         or jsonb_typeof(coalesce(candidate->'workouts','[]')) <> 'array'
         or jsonb_typeof(coalesce(candidate->'deletedWorkouts','[]')) <> 'array'
      then raise exception 'history_invalid'; end if;
      if exists (
        select 1 from (
          select w->'id' as id from jsonb_array_elements(candidate->'workouts') w
          union all select d from jsonb_array_elements(candidate->'deletedWorkouts') d
        ) ids where not case jsonb_typeof(id)
          when 'string' then (id#>>'{}') ~ '[^[:space:]]'
          when 'number' then (id#>>'{}') ~ '^-?[0-9]{1,16}$' and abs((id#>>'{}')::numeric)<=9007199254740991
          else false end)
         or exists (select 1 from jsonb_array_elements(candidate->'workouts') w
                    group by w->'id' having count(*)>1)
      then raise exception 'history_invalid'; end if;
    end loop;
    incoming := coalesce(new.payload->'workouts','[]');
    select coalesce(jsonb_agg(distinct d),'[]') into removed
      from jsonb_array_elements(coalesce(prior->'deletedWorkouts','[]') ||
                                coalesce(new.payload->'deletedWorkouts','[]')) d;
    -- Refuse the entire stale write. Never acknowledge a rejected workout.
    if exists (select 1 from jsonb_array_elements(incoming) w
               join jsonb_array_elements(removed) d on d=w->'id')
    then raise exception 'history_conflict_v1'; end if;
    select coalesce(jsonb_agg(o.w order by o.n),'[]') into carried
      from jsonb_array_elements(prior->'workouts') with ordinality as o(w,n)
      where o.w->'id' not in (select src.item->'id' from jsonb_array_elements(incoming) as src(item)
                             union all select d from jsonb_array_elements(removed) d);
    if carried <> '[]' then
      -- Do not copy health fields past a withdrawal or reintroduce a filtered version.
      -- Require a fresh client-side merge through the existing consent filter.
      if exists (select 1 from jsonb_array_elements(carried) w
                 where w ?| array['hr','kcal','kcalSource','hrSamples'] or
                   exists (select 1 from jsonb_array_elements(w->'items') i
                           where i ?| array['pain','limAck','swapped','limFrom','limStop','merged']))
      then raise exception 'history_conflict_v1'; end if;
      new.payload := jsonb_set(new.payload,'{workouts}',carried || incoming);
    end if;
    if removed <> '[]' then
      new.payload := jsonb_set(new.payload,'{deletedWorkouts}',removed);
    end if;
  end if;

  -- Normalize both versions without private fields for content equality.
  -- On withdrawal use the sanitized FINAL union, including incoming IDs.
  foreach candidate in array array[prior,new.payload] loop
    select coalesce(jsonb_agg(case when jsonb_typeof(w)='object' then
      (w - 'hr' - 'kcal' - 'kcalSource' - 'hrSamples') ||
      case when jsonb_typeof(w->'items')='array' then
        jsonb_build_object('items',(select coalesce(jsonb_agg(case when jsonb_typeof(i)='object' then
          i - 'pain' - 'limAck' - 'swapped' - 'limFrom' - 'limStop' - 'merged' else i end order by k),'[]')
          from jsonb_array_elements(w->'items') with ordinality as item(i,k) )) else '{}'::jsonb end
      else w end order by n),'[]') into clean
      from jsonb_array_elements(case when jsonb_typeof(candidate->'workouts')='array' then candidate->'workouts' else '[]' end)
        with ordinality as workouts(w,n);
    versions:=array_append(versions,clean);
  end loop;
  if not scrub_only then
    -- Explicit single-set correction only. A matching end timestamp, an
    -- import flag, or a claim by an old snapshot writer is not evidence.
    for pair in
      select a-'syncedAt'||jsonb_build_object('notes',coalesce(a->>'notes','')) as was,
             b-'syncedAt'||jsonb_build_object('notes',coalesce(b->>'notes','')) as now
      from jsonb_array_elements(versions[1]) a join jsonb_array_elements(versions[2]) b on a->'id'=b->'id'
    loop
      if pair.was=pair.now then continue; end if;
      path:=array['items',edit->>'i','sets',edit->>'k','r'];
      if changed or edit is null or edit->'id' is distinct from pair.was->'id'
        or coalesce(edit->>'i','') !~ '^(0|[1-9][0-9]{0,5})$' or coalesce(edit->>'k','') !~ '^(0|[1-9][0-9]{0,5})$'
      then raise exception 'history_version_conflict'; end if;
      if coalesce(pair.was#>>array['items',edit->>'i','sec'],'0') not in ('0','false')
        or coalesce(pair.was#>>array['items',edit->>'i','perSide'],'0') not in ('0','false')
        or coalesce(pair.was#>>array['items',edit->>'i','doseUnit'],'')='min'
        or jsonb_typeof(pair.was#>path) is distinct from 'number'
        or jsonb_typeof(pair.now#>path) is distinct from 'number'
        or pair.now#>>path !~ '^[1-9][0-9]*$'
        or jsonb_set(pair.was,path,pair.now#>path,false) is distinct from pair.now
      then raise exception 'history_version_conflict'; end if;
      changed:=true;
    end loop;
    if edit is not null and not changed then raise exception 'history_version_conflict'; end if;
  end if;
  if not permit then
    clean:=new.payload - 'body' - 'height' - 'weightKg' - 'age' - 'deletedBody' - 'consentHealth' - 'limSeen' - 'limLog';
    if jsonb_typeof(clean->'workouts')='array' then clean:=jsonb_set(clean,'{workouts}',versions[2]); end if;
    if jsonb_typeof(clean->'prof')='object' then clean:=jsonb_set(clean,'{prof}',(clean->'prof')-'lim'-'sex'); end if;
    if jsonb_typeof(clean->'why')='array' then
      select jsonb_set(clean,'{why}',coalesce(jsonb_agg(x order by n),'[]')) into clean
        from jsonb_array_elements(clean->'why') with ordinality t1(x,n)
        where coalesce(x->>0,'') !~ '^(Ограничения |Пол: )' and not coalesce(x->1 ? 'sx',false);
    end if;
    if jsonb_typeof(clean->'pg')='object' then
      select jsonb_set(clean,'{pg}',coalesce(jsonb_object_agg(k,
        case when progress#>>'{next,note}' in ('pain','pain2')
          then jsonb_set(progress,'{next,note}','"same"') else progress end),'{}'))
        into clean from (
          select k,case when jsonb_typeof(v->'st')='object'
            then v #- '{st,pain}' else v end as progress
          from jsonb_each(clean->'pg') t2(k,v)
        ) filtered;
    end if;
    if jsonb_typeof(clean->'program')='array' then
      select jsonb_set(clean,'{program}',coalesce(jsonb_agg(case when jsonb_typeof(d)='object' then
        (d-'limWarn'-'limAckWuCd') || case when jsonb_typeof(d->'items')='array' then jsonb_build_object('items',
          (select coalesce(jsonb_agg(case when jsonb_typeof(i)='object' then
           i-'limAck'-'swapped'-'limFrom'-'limStop'-'merged'-'pain' else i end order by k),'[]')
           from jsonb_array_elements(d->'items') with ordinality t3(i,k))) else '{}'::jsonb end
        else d end order by n),'[]')) into clean from jsonb_array_elements(clean->'program') with ordinality t4(d,n);
    end if;
    new.payload:=clean;
  end if;
  -- jsonb text may include extra whitespace. Fail conservatively. A revoke
  -- must still scrub an already oversized legacy row without truncating it.
  if not scrub_only and octet_length(new.payload::text)>921600 then raise exception 'history_too_large'; end if;
  new.workout_commit_v1 := gen_random_uuid();
  return new;
end $$;
revoke all on function public.guard_workout_history_v1() from public, anon, authenticated;
-- Runs after user_state_guard. Preserve the existing RLS and account-delete RPC.
create trigger user_state_workout_guard_v1 before insert or update on public.user_state
for each row execute function public.guard_workout_history_v1();
-- Serialize the revoke itself with writers, even if the snapshot did not
-- exist yet. Only the server-generated marker and sanitized data persist.
create function public.scrub_workout_revoke_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
begin
  insert into public.user_state as s(user_id,payload)
    values(new.user_id,'{"_historyRevoke":true}'::jsonb)
    on conflict(user_id) do update set
      payload=s.payload||'{"_historyRevoke":true}'::jsonb, updated_at=clock_timestamp();
  return new;
end $$;
revoke all on function public.scrub_workout_revoke_v1() from public, anon, authenticated;
create trigger workout_revoke_v1 after insert on public.health_consent_log
for each row when (new.action='revoke') execute function public.scrub_workout_revoke_v1();
-- The account-deletion SECURITY DEFINER function runs as owner. Never allow
-- snapshot clients to drop the row and its tombstones then insert stale data.
create policy user_state_protect_history_v1 on public.user_state
  as restrictive for delete to authenticated using (false);
commit;
