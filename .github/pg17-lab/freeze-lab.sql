-- LAB ONLY. Synthetic three-table cut. No timer or "maintenance=true" bypass.
begin;
set local search_path=pg_catalog;
set local lock_timeout='6s';
lock table public.user_state,public.health_consent_log,public.deleted_accounts in access exclusive mode;
do $$
declare s oid:=pg_get_serial_sequence('public.health_consent_log','id')::regclass;
begin
 if current_database() not in ('postgres','template1') or session_user<>'postgres'
    or current_user<>session_user or to_regclass('lab_fixture.only_synthetic') is null
    or s is distinct from 'public.health_consent_log_id_seq'::regclass::oid
    or (select seqcache from pg_sequence where seqrelid=s) is distinct from 1::bigint
    or exists(select from pg_roles r cross join pg_roles m where r.rolname in ('anon','authenticated','service_role')
       and (r.oid=m.oid or pg_has_role(r.oid,m.oid,'SET') or pg_has_role(r.oid,m.oid,'USAGE'))
       and has_sequence_privilege(m.oid,s,'UPDATE,USAGE'))
 then raise exception 'lab_scope_or_sequence'; end if;
end $$;
create schema lab_stop;
revoke all on schema lab_stop from public;
-- START CONTRACT
-- Canonical catalog signature for this synthetic PG17 fixture only. No application row reads.
create function lab_stop.definition() returns text language sql stable set search_path=pg_catalog as $contract$
 with rel as (
  select * from pg_class where oid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,
   'public.deleted_accounts'::regclass,'public.health_consent_log_id_seq'::regclass)
 )
 select encode(sha256(convert_to(jsonb_build_array(
  (select jsonb_agg(jsonb_build_array(r.relname,r.relkind,r.relpersistence,pg_get_userbyid(r.relowner),
     r.relrowsecurity,r.relforcerowsecurity,r.relispartition,r.relreplident,
     (select jsonb_agg(jsonb_build_array(pg_get_userbyid(a.grantor),
      case when a.grantee=0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end,a.privilege_type,a.is_grantable)
      order by a.grantor::regrole::text collate "C",a.grantee::regrole::text collate "C",a.privilege_type collate "C")
      from aclexplode(coalesce(r.relacl,acldefault(case when r.relkind='S' then 's'::"char" else 'r'::"char" end,r.relowner))) a))
     order by r.relname) from rel r),
  (select jsonb_agg(jsonb_build_array(r.relname,a.attname,format_type(a.atttypid,a.atttypmod),
    a.attnotnull,a.attidentity,a.attgenerated,a.attacl::text,pg_get_expr(d.adbin,d.adrelid))
    order by r.relname,a.attname) from rel r join pg_attribute a on a.attrelid=r.oid
    left join pg_attrdef d on (d.adrelid,d.adnum)=(a.attrelid,a.attnum) where a.attnum>0 and not a.attisdropped),
  (select jsonb_agg(jsonb_build_array(r.relname,t.tgname,t.tgtype,t.tgenabled,t.tgfoid::regprocedure::text,
    t.tgdeferrable,t.tginitdeferred,pg_get_triggerdef(t.oid,false)) order by r.relname,t.tgname)
    from rel r join pg_trigger t on t.tgrelid=r.oid where not t.tgisinternal
    and t.tgname not in ('lab_no_write','lab_check_row')),
  (select jsonb_agg(jsonb_build_array(p.oid::regprocedure::text,pg_get_userbyid(p.proowner),p.proacl::text,
     p.prosecdef,p.proconfig,p.provolatile,p.proisstrict,p.proleakproof,p.proparallel,p.prosrc,pg_get_functiondef(p.oid))
    order by p.oid::regprocedure::text collate "C") from pg_proc p where p.pronamespace='public'::regnamespace
    or p.oid='auth.uid()'::regprocedure),
  (select jsonb_agg(jsonb_build_array(r.relname,c.conname,c.contype,c.convalidated,c.condeferrable,c.condeferred,
    pg_get_constraintdef(c.oid,false)) order by r.relname,c.conname) from rel r join pg_constraint c on c.conrelid=r.oid),
  (select jsonb_agg(jsonb_build_array(r.relname,p.polname,p.polcmd,p.polpermissive,
     (select jsonb_agg(case when x=0 then 'PUBLIC' else pg_get_userbyid(x) end order by x::regrole::text collate "C")
       from unnest(p.polroles) x),pg_get_expr(p.polqual,p.polrelid),pg_get_expr(p.polwithcheck,p.polrelid))
     order by r.relname,p.polname) from rel r join pg_policy p on p.polrelid=r.oid),
  (select jsonb_agg(jsonb_build_array(r.relname,pg_get_indexdef(i.indexrelid),i.indisvalid,i.indisready)
     order by r.relname,i.indexrelid::regclass::text collate "C") from rel r join pg_index i on i.indrelid=r.oid),
  (select jsonb_agg(jsonb_build_array(rolname,rolsuper,rolinherit,rolcreaterole,rolcreatedb,rolcanlogin,
    rolreplication,rolbypassrls,rolconfig) order by rolname) from pg_roles
    where rolname in ('anon','authenticated','service_role','gc_gateway','indirect')),
  (select jsonb_agg(jsonb_build_array(m.rolname,r.rolname,pg_get_userbyid(a.grantor),
    a.admin_option,a.inherit_option,a.set_option) order by m.rolname,r.rolname,a.grantor::regrole::text collate "C")
    from pg_auth_members a join pg_roles m on m.oid=a.member join pg_roles r on r.oid=a.roleid
    where m.rolname in ('anon','authenticated','service_role','gc_gateway','indirect')
       or r.rolname in ('anon','authenticated','service_role','gc_gateway','indirect')),
  (select jsonb_agg(jsonb_build_array(c.conname,t.tgrelid::regclass::text,t.tgfoid::regprocedure::text,
    t.tgenabled,t.tgtype,t.tgdeferrable,t.tginitdeferred)
    order by c.conname,t.tgrelid::regclass::text collate "C",t.tgfoid::regprocedure::text collate "C")
    from pg_trigger t join pg_constraint c on c.oid=t.tgconstraint join rel r on r.oid=c.conrelid where t.tgisinternal),
  pg_get_serial_sequence('public.health_consent_log','id'),
  (select to_jsonb(s)-'seqrelid' from pg_sequence s where s.seqrelid='public.health_consent_log_id_seq'::regclass),
  (select jsonb_agg(jsonb_build_array(r.relname,d.deptype,d.refobjid::regclass::text,a.attname)
    order by r.relname,a.attname) from rel r join pg_depend d on d.objid=r.oid and d.classid='pg_class'::regclass
    join pg_attribute a on a.attrelid=d.refobjid and a.attnum=d.refobjsubid
    where r.relkind='S' and d.refclassid='pg_class'::regclass and d.deptype in ('a','i'))
 )::text,'UTF8')),'hex')
$contract$;

-- Derived independently by reference.cjs on an empty, pinned fixture. Never learn these from S or R.
create function lab_stop.expect_stage(stage text) returns void language plpgsql set search_path=pg_catalog as $guard$
declare fingerprint text:=case stage
 when '004' then 'c6f0568eb699cab3de3c1f49c9ae6de27b22a1c5a0814d50f8e75c11ce0bd8dd'
 when '005' then 'a17201d080640bc0fe81f944edcf0352362c2bd1ab776f0a17f7f4df0b8b20bd'
 when '006' then '116de58a9a919c5ccda4f470c84ce04088074d7df76402ec703ff5722b408175'
 end;
begin
 if fingerprint is null or lab_stop.definition() is distinct from fingerprint then
  raise exception 'lab_contract_drift' using errcode='P7506';
 end if;
end $guard$;
-- Also detect re-creation with identical text and enable/disable changes since ACK.
create function lab_stop.identities() returns text language sql stable set search_path=pg_catalog as $ids$
 select jsonb_build_array(
  'public.health_consent_log_id_seq'::regclass::oid,
  (select jsonb_agg(jsonb_build_array(t.oid,t.xmin::text,t.tgfoid,t.tgenabled) order by t.oid)
   from pg_trigger t where t.tgrelid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass)),
  (select jsonb_agg(jsonb_build_array(p.oid,p.xmin::text) order by p.oid) from pg_proc p
    where p.pronamespace in ('public'::regnamespace,'lab_stop'::regnamespace) or p.oid='auth.uid()'::regprocedure),
  (select jsonb_agg(jsonb_build_array(c.oid,c.xmin::text) order by c.oid) from pg_constraint c
    where c.conrelid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass)),
  (select jsonb_agg(jsonb_build_array(p.oid,p.xmin::text) order by p.oid) from pg_policy p
    where p.polrelid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass))
 )::text
$ids$;
-- END CONTRACT
do $$ begin perform lab_stop.expect_stage('004'); end $$;
-- Restricted to this lab. The cut is neither a row export nor a superuser fence.
create function lab_stop.side() returns text language sql volatile set search_path=pg_catalog as $$
 select jsonb_build_array(
  (select jsonb_agg(to_jsonb(l) order by id) from public.health_consent_log l),
  (select jsonb_agg(to_jsonb(d) order by user_id) from public.deleted_accounts d),
  (select jsonb_agg(to_jsonb(a) order by id) from auth.users a),
  (select jsonb_agg(to_jsonb(e) order by id) from public.events e),
  (select jsonb_build_array(last_value,is_called) from public.health_consent_log_id_seq),
  (select to_jsonb(p) from pg_sequence p where seqrelid='public.health_consent_log_id_seq'::regclass),
  (select jsonb_agg(jsonb_build_array(c.relname,c.relowner,c.relacl,c.relrowsecurity,c.relforcerowsecurity)
     order by c.relname) from pg_class c where c.oid in
       ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass,
        'public.health_consent_log_id_seq'::regclass)),
  (select jsonb_agg(jsonb_build_array(a.attrelid,a.attnum,a.attname,a.atttypid,a.attnotnull,a.attidentity,a.attacl)
     order by a.attrelid,a.attnum) from pg_attribute a where a.attrelid in
       ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass)
       and a.attnum>0 and not a.attisdropped
       and not (a.attrelid='public.user_state'::regclass and a.attname in ('workout_commit_v1','catalog_commit_v1'))),
  (select jsonb_agg(jsonb_build_array(p.oid,p.proowner,p.proacl,pg_get_functiondef(p.oid)) order by p.oid)
      from pg_proc p where p.oid in ('public.delete_my_account()'::regprocedure,'public.account_is_deleted()'::regprocedure,
       'public.user_state_guard()'::regprocedure,'public.health_consent_log_set_uid()'::regprocedure,
       'public.health_consent_is_active(uuid)'::regprocedure,'auth.uid()'::regprocedure)),
  (select jsonb_agg(jsonb_build_array(t.tgrelid,t.tgname,t.tgenabled,pg_get_triggerdef(t.oid)) order by t.oid)
     from pg_trigger t where t.tgname in ('health_consent_log_set_uid','user_state_guard')),
  (select jsonb_agg(to_jsonb(p) order by p.oid) from pg_policy p where
      p.polrelid in ('public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass)
      and p.polname<>'user_state_protect_history_v1'),
  pg_get_serial_sequence('public.health_consent_log','id')
 )::text
$$;
create function lab_stop.rows_now() returns jsonb language sql volatile set search_path=pg_catalog as $$
 select jsonb_object_agg(user_id::text,to_jsonb(s)) from public.user_state s
$$;
create table lab_stop.cut as select lab_stop.side() side, lab_stop.rows_now() original, null::text as verified, null::text as sealed;
create function lab_stop.intact() returns void language plpgsql set search_path=pg_catalog as $$
begin
 if (select count(*) from lab_stop.cut)<>1 or
    (select side from lab_stop.cut) is distinct from lab_stop.side() then
  raise exception 'lab_side_changed' using errcode='P7502';
 end if;
 if (select verified is not null from lab_stop.cut) then
  perform lab_stop.expect_stage('006');
  if (select sealed from lab_stop.cut) is distinct from lab_stop.identities() then
   raise exception 'lab_identity_drift' using errcode='P7506';
  end if;
 end if;
end $$;

-- Lab fixture only: A has direct H-M2 and B its mirror. Neither is chosen over a conflicting twin.
create function lab_stop.projection(prior jsonb, final_row jsonb) returns boolean
 language plpgsql set search_path=pg_catalog as $$
declare
 p jsonb:=prior->'payload'; c jsonb:=p->'catalogV3'; g jsonb:=coalesce(p->'pg','{}');
 k text:='gc24-v3-H-M2'; marker jsonb:=g->'@gc24-v3/current'; plan jsonb:=g->('@gc24-v3/'||k);
 expected jsonb; copy jsonb; rev text:=final_row#>>'{payload,catalogRevision}';
 w text:=final_row->>'workout_commit_v1'; rx constant text:='^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
begin
 if prior is null or final_row is null or not coalesce(w~rx and rev~rx,false)
   or p ? 'catalogParent' or (p ? 'catalogRevision' and p->>'catalogRevision' is distinct from rev)
   or prior->>'workout_commit_v1'=w then return false; end if;
 if marker is not null or plan is not null then
  copy:=jsonb_build_object('selectedAt',marker->'upd','current',marker->'current','plans',jsonb_build_object(k,plan));
  if c is not null and c::text is distinct from copy::text then return false; end if;
  c:=copy;
 end if;
 if c->>'current' is distinct from k or jsonb_typeof(c->'plans'->k) is distinct from 'object' then return false; end if;
 expected:=p||jsonb_build_object('catalogV3',c,'catalogRevision',rev,'pg',
   g||jsonb_build_object('@gc24-v3/current',jsonb_build_object('current',k,'upd',c->'selectedAt'),
                          '@gc24-v3/'||k,c->'plans'->k));
 return final_row::text=(prior||jsonb_build_object('payload',expected,'workout_commit_v1',w,
    'catalog_commit_v1',jsonb_build_object('request',null,'receipt',w,'revision',rev)))::text;
end $$;
create function lab_stop.validate_cut() returns void language plpgsql set search_path=pg_catalog as $$
declare
 src jsonb:=(select original from lab_stop.cut); dst jsonb:=lab_stop.rows_now(); pair record; matched integer:=0;
begin
 perform lab_stop.intact();
 perform lab_stop.expect_stage('006');
 if (select count(*) from jsonb_object_keys(src))<>4 or (select count(*) from jsonb_object_keys(dst))<>4 then
  raise exception 'lab_missing_rows' using errcode='P7503';
 end if;
 for pair in select key,value from jsonb_each(src) loop
  if pair.value->'payload' ? 'catalogV3' or pair.value#>'{payload,pg,@gc24-v3/current}' is not null then
   if lab_stop.projection(pair.value,dst->pair.key) is not true then
    raise exception 'lab_projection' using errcode='P7503';
   end if;
   matched:=matched+1;
  elsif (dst->pair.key)::text is distinct from
    (pair.value||'{"workout_commit_v1":null,"catalog_commit_v1":null}'::jsonb)::text then
   raise exception 'lab_non_target' using errcode='P7503';
  end if;
 end loop;
 if matched<>2 then raise exception 'lab_projection_count' using errcode='P7503'; end if;
end $$;

create function lab_stop.reject_writes() returns trigger
 language plpgsql security invoker set search_path=pg_catalog as $$
declare x xid8:=pg_current_xact_id_if_assigned();
begin
 -- Exact entire file as one simple query (-c), not a regex, user GUC, prefix or function call.
 if tg_op='UPDATE' and tg_relid='public.user_state'::regclass and pg_trigger_depth()=1
    and session_user='postgres' and current_user=session_user
    and encode(sha256(convert_to(current_query(),'UTF8')),'hex')='96d222f0021a498c3bf89d2f565989fc10745b282b7ab263b8d2d024c9217d22'
    and x is not null
    and exists(select from pg_trigger where tgrelid=tg_relid and tgname='user_state_z_catalog_commit_v1' and xmin=x::xid)
 then
  if pg_my_temp_schema()=0 or to_regclass('pg_temp.lab_once') is null then
   raise exception 'lab_frozen' using errcode='P7501',detail='lab_exact_006_missing_ticket';
  end if;
  update pg_temp.lab_once set tx=x
    where db=current_database() and pid=pg_backend_pid() and (tx is null or tx=x)
      and born=(select backend_start from pg_stat_activity where pid=pg_backend_pid());
  if found then
   perform lab_stop.intact();
   return null;
  end if;
 end if;
 raise exception 'lab_frozen' using errcode='P7501';
end $$;
create function lab_stop.check_row() returns trigger
 language plpgsql security invoker set search_path=pg_catalog as $$
begin
 if lab_stop.projection(to_jsonb(old),to_jsonb(new)) is not true then
   raise exception 'lab_projection' using errcode='P7503';
 end if;
 return null;
end $$;
revoke all on all functions in schema lab_stop from public;
revoke all on table lab_stop.cut from public;
do $$
declare tab text;
begin
 foreach tab in array array['user_state','health_consent_log','deleted_accounts'] loop
  execute format('create trigger lab_no_write before insert or update or delete or truncate on public.%I
       for each statement execute function lab_stop.reject_writes()',tab);
  execute format('alter table public.%I enable always trigger lab_no_write',tab);
 end loop;
end $$;
create trigger lab_check_row after update on public.user_state for each row execute function lab_stop.check_row();
alter table public.user_state enable always trigger lab_check_row;
commit;
