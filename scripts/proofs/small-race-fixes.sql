-- FOR-496 and FOR-515 database proof, on a scratch Postgres:
--   psql -v ON_ERROR_STOP=1 -f scripts/proofs/auth-shim.sql -f scripts/proofs/small-race-fixes.sql
--   Both races with two connections: small-race-fixes-concurrent.sql, run after this one.
-- The tables are the columns these functions touch, then the real migrations.
create table public.user_programs (id uuid primary key default gen_random_uuid(), user_id uuid, program_slug text, status text, current_week integer, preferences jsonb, started_at timestamptz);
create table public.generated_workouts (id uuid primary key default gen_random_uuid(), user_id uuid, program_slug text, week_number integer, day_number integer, workout_data jsonb, created_at timestamptz default now());
create table public.ares_session_logs (id uuid primary key default gen_random_uuid(), user_id uuid, generated_workout_id uuid, week_number integer, day_number integer, log_type text, block_name text, set_number integer, completed boolean, completed_at timestamptz, created_at timestamptz default now(), notes text);
create table public.workout_logs (id uuid primary key default gen_random_uuid(), user_id uuid, generated_workout_id uuid, exercise_name text, set_number integer, weight_lbs numeric, reps integer, completed boolean, notes text, created_at timestamptz default now());
create table public.user_profiles (id uuid primary key, workout_notes jsonb, full_name text);
\ir ../../supabase/migrations/20261219_training_audible.sql
\ir ../../supabase/migrations/20261229_small_race_fixes.sql

create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin if cond then raise notice 'PASS  %', label; else raise exception 'FAIL  %', label; end if; end $$;

set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.user_programs (user_id, program_slug, status, current_week, preferences, started_at) values
  (auth.uid(), 'p', 'active', 2, '{"skipped_days":[{"week":2,"day":3},{"week":1,"day":2}]}', '2026-12-01');
insert into public.generated_workouts (id, user_id, program_slug, week_number, day_number, created_at) values
  ('10000000-0000-0000-0000-000000000001', auth.uid(), 'p', 2, 1, '2026-12-10'),
  ('10000000-0000-0000-0000-000000000002', auth.uid(), 'p', 2, 2, '2026-12-11'),
  ('10000000-0000-0000-0000-000000000003', auth.uid(), 'p', 2, 2, '2026-11-01');
insert into public.ares_session_logs (user_id, generated_workout_id, day_number, log_type) values
  (auth.uid(), '10000000-0000-0000-0000-000000000001', 1, 'session_complete'),
  (auth.uid(), '10000000-0000-0000-0000-000000000003', 2, 'session_complete');
select pg_temp.expect(not public.advance_week_if_done('2026-12-01', 2, '{1,2,3}'), 'a day done only in an earlier run, or skipped in another week, does not count');
insert into public.ares_session_logs (user_id, generated_workout_id, day_number, log_type) values (auth.uid(), '10000000-0000-0000-0000-000000000002', 2, 'session_complete');
select pg_temp.expect(not public.advance_week_if_done('2026-12-01', 1, '{1,2,3}'), 'a week that is not the current one never moves the pointer');
select pg_temp.expect(not public.advance_week_if_done('2026-12-01', 2, '{}'), 'no schedule, no move');
select pg_temp.expect(public.advance_week_if_done('2026-12-01', 2, '{1,2,3}'), 'done and skipped days together move the week on');
select pg_temp.expect((select current_week from public.user_programs) = 3, 'by exactly one');
select pg_temp.expect(not public.advance_week_if_done('2026-12-01', 2, '{1,2,3}'), 'a repeat does not move it again');
do $$ begin perform public.advance_week_if_done('2026-12-02', 3, '{1}'); raise exception 'FAIL  a restarted run was accepted';
exception when others then if sqlerrm like 'FAIL%' then raise; end if; raise notice 'PASS  a restarted run is refused'; end $$;

insert into public.user_profiles (id, full_name, workout_notes) values (auth.uid(), 'A', '{"old":"kept"}');
select public.set_workout_note('10000000-0000-0000-0000-000000000001', 'one');
select public.set_workout_note('10000000-0000-0000-0000-000000000002', 'two');
select public.set_workout_note('10000000-0000-0000-0000-000000000001', 'one again');
select pg_temp.expect((select workout_notes = '{"old":"kept","10000000-0000-0000-0000-000000000001":"one again","10000000-0000-0000-0000-000000000002":"two"}' and full_name = 'A' from public.user_profiles), 'each note keeps the others, and the rest of the profile');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select public.set_workout_note('10000000-0000-0000-0000-000000000001', 'mine');
select pg_temp.expect((select count(*) = 2 from public.user_profiles), 'a dad with no profile row gets one, and never another dad''s');
reset role;
do $$ begin if has_function_privilege('anon', 'public.set_workout_note(uuid,text)', 'execute') or has_function_privilege('anon', 'public.advance_week_if_done(timestamptz,integer,integer[])', 'execute') then raise exception 'FAIL  signed out can call them'; end if; raise notice 'PASS  signed out cannot call them'; end $$;
