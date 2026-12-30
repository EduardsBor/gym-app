-- Read-only counts. No application rows, SQL text, role names outside the target or ACL dumps.
with targets as (
 select c.oid, c.relname, c.relowner, c.relacl, c.relrowsecurity
 from pg_class c join pg_namespace n on n.oid=c.relnamespace
 where n.nspname='public' and c.relname in ('user_state','health_consent_log','deleted_accounts')
), checks as (
 select t.*,r.oid client,r.rolname role_name, p.priv
 from targets t cross join pg_roles r cross join unnest(array['TRUNCATE','TRIGGER','MAINTAIN']) p(priv)
 where r.rolname in ('anon','authenticated')
)
select relname,role_name,priv,relrowsecurity,relowner='postgres'::regrole owner_ok,
 has_table_privilege(client,oid,priv) effective,
 has_table_privilege(client,oid,priv||' WITH GRANT OPTION') can_grant,
 exists(select from aclexplode(relacl) a where a.grantee=client and a.privilege_type=priv
   and a.grantor='postgres'::regrole and not a.is_grantable) direct_ok,
 exists(select from aclexplode(relacl) a where a.grantee=0 and a.privilege_type=priv) via_public,
 exists(select from pg_roles m where m.oid<>client and pg_has_role(client,m.oid,'USAGE')
        and has_table_privilege(m.oid,checks.oid,priv)) via_inheritance,
 exists(select from pg_roles m where m.oid<>client and pg_has_role(client,m.oid,'SET')
        and has_table_privilege(m.oid,checks.oid,priv)) via_set_role
from checks order by 1,2,3;
