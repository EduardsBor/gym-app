-- Stop writes first. Old unguarded overwrites are unsafe after removal.
-- No workout or tombstone is removed. New clients fail closed without this column.
begin;
set local lock_timeout = '5s';
drop trigger workout_revoke_v1 on public.health_consent_log;
drop function public.scrub_workout_revoke_v1();
drop policy user_state_protect_history_v1 on public.user_state;
drop trigger user_state_workout_guard_v1 on public.user_state;
drop function public.guard_workout_history_v1();
alter table public.user_state drop column workout_commit_v1;
commit;
