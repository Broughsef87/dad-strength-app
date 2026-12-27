-- FOR-496 and FOR-515: both races, with two real connections at once.
-- Run as a superuser after small-race-fixes.sql, on the same scratch Postgres.
-- Each step: connection a does its write and holds it, b starts and must wait,
-- a commits, then b must have seen what a did.
create extension if not exists dblink;
truncate public.user_programs, public.generated_workouts, public.ares_session_logs, public.workout_logs, public.user_profiles;

insert into public.user_programs (user_id, program_slug, status, current_week, preferences, started_at) values
  ('00000000-0000-0000-0000-00000000000a', 'p', 'active', 2, '{"skipped_days":[{"week":2,"day":2}]}', now() - interval '20 days');
insert into public.generated_workouts (id, user_id, program_slug, week_number, day_number) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'p', 2, 1);
insert into public.ares_session_logs (id, user_id, generated_workout_id, week_number, day_number, log_type, block_name, completed, completed_at, created_at, notes)
  select '20000000-0000-0000-0000-000000000001', user_id, id, 2, 1, 'session_complete', '__session_complete__', true, created_at, created_at, 'audible:v1' from public.generated_workouts;
insert into public.workout_logs (id, user_id, generated_workout_id, set_number, notes, created_at)
  select '20000000-0000-0000-0000-000000000001', user_id, id, 0, '{"audible":{}}', created_at from public.generated_workouts;
insert into public.user_profiles (id, workout_notes) values ('00000000-0000-0000-0000-00000000000a', '{}');

create or replace function pg_temp.wait_blocked(pid integer, label text) returns void language plpgsql as $$
begin
  for i in 1..100 loop
    perform pg_stat_clear_snapshot();
    if cardinality(pg_blocking_pids(pid)) > 0 then raise notice 'PASS  %', label; return; end if;
    perform pg_sleep(0.05);
  end loop;
  raise exception 'FAIL  %', label;
end $$;

do $$
declare
  conn text := format('dbname=%s port=%s host=%s', current_database(), current_setting('port'), split_part(current_setting('unix_socket_directories'), ',', 1));
  c text; b_pid integer; moved boolean; started timestamptz;
begin
  foreach c in array array['a', 'b'] loop
    perform dblink_connect(c, conn);
    perform dblink_exec(c, 'set role authenticated');
    perform * from dblink(c, $q$select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false)$q$) as t(x text);
  end loop;
  select pid into b_pid from dblink('b', 'select pg_backend_pid()') as t(pid integer);
  select started_at into started from public.user_programs;

  -- An audible is undone while the skip checks whether the week is finished.
  perform dblink_exec('a', 'begin');
  perform * from dblink('a', $q$select public.undo_training_audible('20000000-0000-0000-0000-000000000001', 'UTC')::text$q$) as t(x text);
  perform dblink_send_query('b', format('select public.advance_week_if_done(%L, 2, ''{1,2}'')', started));
  perform pg_temp.wait_blocked(b_pid, 'the skip waits for the undo');
  perform dblink_exec('a', 'commit');
  select x into moved from dblink_get_result('b') as t(x boolean);
  perform * from dblink_get_result('b') as t(x boolean);
  if moved then raise exception 'FAIL  the week moved on with a day unfinished'; end if;
  raise notice 'PASS  the skip sees the undo and the week stays';

  -- Notes for two workouts, saved at once.
  perform dblink_exec('a', 'begin');
  perform * from dblink('a', $q$select public.set_workout_note('10000000-0000-0000-0000-000000000001', 'one')::text$q$) as t(x text);
  perform dblink_send_query('b', $q$select public.set_workout_note('10000000-0000-0000-0000-000000000002', 'two')::text$q$);
  perform pg_temp.wait_blocked(b_pid, 'the second note waits for the first');
  perform dblink_exec('a', 'commit');
  perform * from dblink_get_result('b') as t(x text);
  perform * from dblink_get_result('b') as t(x text);
  perform dblink_disconnect('a');
  perform dblink_disconnect('b');
end $$;

do $$ begin
  if (select current_week from public.user_programs) <> 2 then raise exception 'FAIL  the week pointer moved'; end if;
  if (select workout_notes from public.user_profiles) <> '{"10000000-0000-0000-0000-000000000001":"one","10000000-0000-0000-0000-000000000002":"two"}' then
    raise exception 'FAIL  a note was lost'; end if;
  raise notice 'PASS  both notes stay';
end $$;
