-- DRAFT ONLY. Stop writers, require 001/004/005, install before the client.
-- Never remove the guard while any writer can submit a catalogue snapshot.
begin;
set local lock_timeout = '5s';
lock table public.user_state in share row exclusive mode;
do $$
begin
  if not exists (select 1 from pg_trigger where tgrelid='public.user_state'::regclass
                 and tgname='user_state_workout_guard_v1' and tgenabled in ('O','A'))
     or not exists (select 1 from pg_class where oid='public.user_state'::regclass and relrowsecurity)
  then raise exception 'expected history and RLS guards'; end if;
end $$;

alter table public.user_state add column catalog_commit_v1 jsonb;

create function public.guard_catalog_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  p jsonb := new.payload;
  c jsonb := p->'catalogV3';
  rev jsonb := p->'catalogRevision';
  base jsonb := p->'catalogParent';
  mirror jsonb;
  other_pg jsonb;
  item record;
begin
  -- INSERT ... ON CONFLICT runs BEFORE INSERT even for existing rows.
  -- Reject a missing parent row only for an INSERT that actually won.
  if tg_when='AFTER' then
    if c is not null and base is distinct from 'null'::jsonb then
      raise exception 'catalog_conflict';
    end if;
    return new;
  end if;

  -- Run after user_state_guard, BEFORE user_state_workout_guard_v1.
  -- 005 owns the nested withdrawal and the final size check after union.
  if pg_trigger_depth()>1 and p ? '_historyRevoke' then return new; end if;
  if tg_op='UPDATE' then
    -- First INSERT retains a JSON-null parent for the conflict path. A
    -- freshly installed v199 copies even unknown keys back verbatim. It
    -- never updates the receipt column. Modern UPSERT sets it to EXCLUDED
    -- (fresh from 005); modern plan PATCH sets it to NULL before 005.
    if base='null'::jsonb and old.workout_commit_v1 is not null
       and new.workout_commit_v1=old.workout_commit_v1 and old.payload ? 'catalogRevision' then
      base:=null;
    end if;
    if base is null then
      -- A snapshot (including v199) may write history, never a cursor.
      -- An unversioned v3 editor is ambiguous, unlike a mirror-only writer.
      if c is not null and rev is null and c is distinct from old.payload->'catalogV3' then
        raise exception 'catalog_conflict';
      end if;
      if rev is not null and rev=old.payload->'catalogRevision' and c is distinct from old.payload->'catalogV3' then
        raise exception 'catalog_conflict';
      end if;
      c:=old.payload->'catalogV3';
      rev:=old.payload->'catalogRevision';
    elsif rev is not distinct from old.payload->'catalogRevision' then
      if c is distinct from old.payload->'catalogV3' then raise exception 'catalog_conflict'; end if;
    elsif base is distinct from coalesce(old.payload->'catalogRevision','null'::jsonb) then
      raise exception 'catalog_conflict';
    end if;
    p:=p-'catalogParent';
  end if;

  if c is null and rev is null and base is null
     and not exists(select 1 from jsonb_object_keys(case when jsonb_typeof(p->'pg')='object' then p->'pg' else '{}' end)
                    as keys(k) where starts_with(keys.k,'@gc24-v3/'))
     and not (p ? 'catalogV3') and not (p ? 'catalogRevision') then
    return new;
  end if;
  if jsonb_typeof(coalesce(p->'pg','{}'))<>'object' then raise exception 'catalog_conflict'; end if;
  select coalesce(jsonb_object_agg(k,v),'{}') into other_pg
    from jsonb_each(coalesce(p->'pg','{}')) as fields(k,v) where not starts_with(k,'@gc24-v3/');
  p:=p-'catalogV3'-'catalogRevision';
  if c is not null then
    if jsonb_typeof(rev) is distinct from 'string' or
       (rev#>>'{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       or jsonb_typeof(c->'plans') is distinct from 'object'
       or not (c ? 'current') or jsonb_typeof(c->'selectedAt') is distinct from 'number'
       or c-array['current','selectedAt','plans'] <> '{}'
       or (c->'current'<>'null' and not ((c->'plans') ? (c->>'current'))) then
      raise exception 'catalog_conflict';
    end if;
    mirror:=jsonb_build_object('@gc24-v3/current',jsonb_build_object('current',c->'current','upd',c->'selectedAt'));
    for item in select key,value from jsonb_each(c->'plans') loop
      -- Do not promote arbitrary JSON (especially private draft or health fields) into pg.
      if item.key !~ '^gc24-v3-[GH]-[MRSE][1-3]$'
         or item.value-array['n','m','kit','picks','updatedAt','verifiedKit','bandRowAnchor'] <> '{}'
         or jsonb_typeof(item.value->'kit') is distinct from 'array'
         or jsonb_typeof(item.value->'picks') is distinct from 'object'
         or jsonb_typeof(item.value->'updatedAt') is distinct from 'number'
         or jsonb_typeof(item.value->'n') is distinct from 'number' or (item.value->>'n') !~ '^([1-9]|[12][0-9]|3[0-8])$'
         or jsonb_typeof(item.value->'m') is distinct from 'number'
         or (item.value ? 'verifiedKit' and item.value->'verifiedKit' not in ('"A"','"B"','"C"'))
         or (item.value ? 'bandRowAnchor' and jsonb_typeof(item.value->'bandRowAnchor')<>'boolean')
         or exists(select 1 from jsonb_array_elements(item.value->'kit') g(val) where jsonb_typeof(g.val)<>'string'
                   or (g.val#>>'{}') not in ('db','pair','adjustable','kb','twoKB','tube','anchor','loop','bench','box','step','towel','slide','wall'))
         or exists(select 1 from jsonb_each(item.value->'picks') h(k,v) where h.k !~ '^[0-9]+$' or jsonb_typeof(h.v)<>'number')
      then raise exception 'catalog_conflict'; end if;
      mirror:=mirror||jsonb_build_object('@gc24-v3/'||item.key,item.value);
    end loop;
    p:=p||jsonb_build_object('catalogV3',c,'catalogRevision',rev);
    other_pg:=other_pg||mirror;
  elsif base is not null or rev is not null then
    raise exception 'catalog_conflict';
  end if;
  new.payload:=jsonb_set(p,'{pg}',other_pg);
  return new;
end $$;
revoke all on function public.guard_catalog_v1() from public, anon, authenticated;
create trigger user_state_v3_catalog_v1 before insert or update on public.user_state
for each row execute function public.guard_catalog_v1();
create trigger user_state_v3_catalog_insert_v1 after insert on public.user_state
for each row execute function public.guard_catalog_v1();

-- The SDK supplies a fresh request UUID for a catalogue write and asks
-- for this column in RETURNING. Without 006 neither part can execute.
-- The history guard assigns a new receipt on each INSERT and UPDATE.
-- Tie the nonce and the actual final plan head to THAT receipt.
create function public.stamp_catalog_commit_v1() returns trigger
language plpgsql security invoker set search_path = pg_catalog
as $$
declare
  nonce jsonb := new.catalog_commit_v1->'request';
begin
  if tg_op='UPDATE' and new.catalog_commit_v1 is not distinct from old.catalog_commit_v1 then
    nonce:=null; -- v199, or the server's own nested health withdrawal
  end if;
  -- A damaged installation must not let an ordinary v199 write remove
  -- a head even when both the proposed catalogue and request are absent.
  if tg_op='UPDATE' and old.payload ? 'catalogV3' and not (new.payload ? 'catalogV3') then
    raise exception 'catalog_schema';
  end if;
  if new.payload ? 'catalogV3' or nonce is not null then
    if (select count(*) from pg_trigger where tgrelid=tg_relid and tgenabled in ('O','A')
         and ((tgname='user_state_v3_catalog_v1' and tgfoid='public.guard_catalog_v1()'::regprocedure)
           or (tgname='user_state_v3_catalog_insert_v1' and tgfoid='public.guard_catalog_v1()'::regprocedure)
           or (tgname='user_state_workout_guard_v1' and tgfoid='public.guard_workout_history_v1()'::regprocedure)
           or tgname='user_state_guard'))<>4
       or new.workout_commit_v1 is null or not (new.payload ? 'catalogRevision')
       or (nonce is not null and (jsonb_typeof(nonce)<>'string' or
          (nonce#>>'{}') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'))
    then raise exception 'catalog_schema'; end if;
    new.catalog_commit_v1:=jsonb_build_object('request',nonce,'receipt',new.workout_commit_v1,
                                            'revision',new.payload->'catalogRevision');
  else
    new.catalog_commit_v1:=null;
  end if;
  return new;
end $$;
revoke all on function public.stamp_catalog_commit_v1() from public, anon, authenticated;
create trigger user_state_z_catalog_commit_v1 before insert or update on public.user_state
for each row execute function public.stamp_catalog_commit_v1();
-- Even a disabled stamp trigger cannot commit an input nonce or an old stamp.
alter table public.user_state add constraint catalog_receipt_required_v1 check (
  case when payload ? 'catalogV3' or catalog_commit_v1 is not null then
    catalog_commit_v1 is not null and workout_commit_v1 is not null and
    (catalog_commit_v1->>'receipt') is not distinct from workout_commit_v1::text and
    (catalog_commit_v1->'revision') is not distinct from (payload->'catalogRevision')
  else true end
) not valid;

-- Under the installation lock, materialize a single complete legacy
-- representation, or an exactly matching pair. Never choose between two
-- different versions, infer missing confirmation or reconstruct a cursor.
-- Run through the same structural checks, history and consent triggers.
-- Any change outside the projection aborts the ENTIRE installation.
do $$
declare
  r record;
  c jsonb;
  m jsonb;
  marker jsonb;
  plans jsonb;
  v jsonb;
  projected jsonb;
  saved jsonb;
  stamp timestamptz;
begin
  if row_security_active('public.user_state'::regclass) then raise exception 'catalog_review_required'; end if;
  for r in select user_id,payload,updated_at from public.user_state
      where payload ?| array['catalogV3','catalogRevision','catalogParent']
        or exists(select 1 from jsonb_object_keys(case when jsonb_typeof(payload->'pg')='object' then payload->'pg' else '{}' end)
                    as keys(k) where starts_with(keys.k,'@gc24-v3/'))
  loop
    c:=r.payload->'catalogV3';
    v:=r.payload->'catalogRevision';
    select coalesce(jsonb_object_agg(f.k,f.val),'{}') into m
      from jsonb_each(coalesce(r.payload->'pg','{}')) as f(k,val) where starts_with(f.k,'@gc24-v3/');
    if r.payload->'catalogParent'<>'null' or (v is not null and c is null)
       or (r.payload ? 'catalogParent' and v is null) then raise exception 'catalog_review_required'; end if;
    if m<>'{}' then
      marker:=m->'@gc24-v3/current';
      if jsonb_typeof(marker) is distinct from 'object' or not (marker ?& array['current','upd'])
         or marker-array['current','upd']<>'{}' then raise exception 'catalog_review_required'; end if;
      select coalesce(jsonb_object_agg(substr(f.k,10),f.val),'{}') into plans
        from jsonb_each(m-'@gc24-v3/current') as f(k,val);
      projected:=jsonb_build_object('current',marker->'current','selectedAt',marker->'upd','plans',plans);
      if c is not null and c<>projected then raise exception 'catalog_review_required'; end if;
      c:=projected;
    end if;
    if c is null then raise exception 'catalog_review_required'; end if;
    v:=coalesce(v,to_jsonb(gen_random_uuid()));
    update public.user_state set payload=payload||jsonb_build_object('catalogV3',c,'catalogRevision',v,'catalogParent',null),
          workout_commit_v1=null where user_id=r.user_id returning payload,updated_at into strict saved,stamp;
    if (saved-'catalogRevision'-'catalogV3'-'catalogParent'-'pg') <>
         (r.payload-'catalogRevision'-'catalogV3'-'catalogParent'-'pg')
       or (saved->'catalogV3') is distinct from c or (saved->'catalogRevision') is distinct from v
       or ((saved->'pg')-array(select k from jsonb_object_keys(saved->'pg') keys(k) where starts_with(k,'@gc24-v3/')))
          is distinct from (coalesce(r.payload->'pg','{}')-array(select jsonb_object_keys(m)))
       or stamp is distinct from r.updated_at
    then raise exception 'catalog_review_required'; end if;
  end loop;
end $$;
alter table public.user_state validate constraint catalog_receipt_required_v1;
commit;
