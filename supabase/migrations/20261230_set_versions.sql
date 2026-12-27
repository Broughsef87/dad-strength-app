-- FOR-513. Each logged set carries a version. A save names the version it
-- read and raises it by one, so a delayed older save no longer matches.
-- Additive: existing rows read as version 0. Apply BEFORE the code that uses it.
alter table public.workout_logs add column if not exists version integer not null default 0;
alter table public.ares_session_logs add column if not exists version integer not null default 0;
