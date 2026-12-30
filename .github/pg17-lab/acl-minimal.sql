-- Proposed only. One ACL change, no defaults. Expected baseline: 3 x 2 x 3 direct cells.
begin;
set local search_path=pg_catalog;
set local lock_timeout='3s';
set local statement_timeout='10s';
lock table public.user_state, public.health_consent_log, public.deleted_accounts in share row exclusive mode;
do $acl$
declare
 tabs oid[]:=array['public.user_state'::regclass,'public.health_consent_log'::regclass,'public.deleted_accounts'::regclass];
 clients oid[]:=array['anon'::regrole,'authenticated'::regrole];
 danger text[]:=array['TRUNCATE','TRIGGER','MAINTAIN'];
 retained jsonb; current_acl jsonb; cells int; step int;
begin
 if current_user<>'postgres' or session_user<>current_user or current_setting('server_version_num')::int/10000<>17
    or (select count(*) from pg_class where oid=any(tabs) and relowner='postgres'::regrole
        and relkind='r' and relrowsecurity and not relispartition)<>3
    or exists(select from pg_inherits where inhparent=any(tabs) or inhrelid=any(tabs))
 then raise exception 'acl_preconditions'; end if;
 for step in 0..1 loop
  with raw as (
    select c.oid as tbl, a.*, (a.grantee=any(clients) and a.privilege_type=any(danger)
      and a.grantor='postgres'::regrole and not a.is_grantable) as target
    from pg_class c cross join lateral aclexplode(c.relacl) a where c.oid=any(tabs)
  )
  select count(*) filter(where target),
    jsonb_agg(to_jsonb(raw) order by tbl,grantee,grantor,privilege_type) filter(where not target)
    into cells,current_acl from raw;
  if step=0 then
    if cells<>18 then raise exception 'acl_direct_drift'; end if;
    retained:=current_acl;
    revoke truncate, trigger, maintain on table public.user_state,public.health_consent_log,public.deleted_accounts
      from anon, authenticated restrict;
  elsif cells<>0 or retained is distinct from current_acl then
    raise exception 'acl_unexpected_diff';
  end if;
 end loop;
 if exists(select from unnest(tabs) t(tbl) cross join unnest(clients) r(client)
    cross join unnest(danger) p(priv)
    where has_table_privilege(client,tbl,priv)
       or exists(select from pg_roles m where (pg_has_role(client,m.oid,'SET') or pg_has_role(client,m.oid,'USAGE'))
           and has_table_privilege(m.oid,tbl,priv)))
 then raise exception 'acl_residual_access'; end if;
 if exists(select from (values ('public.user_state','SELECT'),('public.user_state','INSERT'),
   ('public.user_state','UPDATE'),('public.health_consent_log','SELECT'),('public.health_consent_log','INSERT'),
   ('public.deleted_accounts','SELECT')) p(tab,priv) where not has_table_privilege('authenticated',tab,priv))
   or not has_function_privilege('authenticated','public.delete_my_account()','EXECUTE')
   or not has_function_privilege('authenticated','public.account_is_deleted()','EXECUTE')
   or has_function_privilege('anon','public.delete_my_account()','EXECUTE')
   or has_function_privilege('anon','public.account_is_deleted()','EXECUTE')
 then raise exception 'acl_rpc_or_dml'; end if;
end $acl$;
commit;
