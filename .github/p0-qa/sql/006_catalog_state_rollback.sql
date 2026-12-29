-- Maintenance only. Keep ALL writers stopped until the replacement guard
-- has been installed and verified. Do not remove any saved plans or history.
begin;
set local lock_timeout = '5s';
lock table public.user_state in share row exclusive mode;
drop trigger user_state_z_catalog_commit_v1 on public.user_state;
drop function public.stamp_catalog_commit_v1();
alter table public.user_state drop constraint catalog_receipt_required_v1;
alter table public.user_state drop column catalog_commit_v1;
drop trigger user_state_v3_catalog_insert_v1 on public.user_state;
drop trigger user_state_v3_catalog_v1 on public.user_state;
drop function public.guard_catalog_v1();
commit;
