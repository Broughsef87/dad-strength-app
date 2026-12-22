-- Program start time comes from the database clock, not the phone.
-- A phone clock ahead of the server can stamp started_at after the first
-- workout is saved, and progress queries then miss that workout.
-- Additive: no existing row is rewritten.

create or replace function public.user_programs_started_at_db_clock()
returns trigger
language plpgsql
as $$
begin
  -- A changed started_at is a restart, including of the same program.
  if tg_op = 'INSERT' or new.program_slug is distinct from old.program_slug
     or new.started_at is distinct from old.started_at then
    new.started_at = now();
  end if;
  return new;
end;
$$;

drop trigger if exists user_programs_started_at_db_clock on public.user_programs;
create trigger user_programs_started_at_db_clock
before insert or update on public.user_programs
for each row execute function public.user_programs_started_at_db_clock();
