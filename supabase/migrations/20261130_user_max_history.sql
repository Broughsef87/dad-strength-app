-- Max history (Andrew 2026-11-30: "a trend chart showing my maxes over time").
-- user_maxes holds only the current value per lift, so there was no history to
-- chart. This appends one row every time a max is set or changes. Additive: no
-- existing row is touched.

create table if not exists public.user_max_history (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete cascade not null,
  lift_key text not null,
  value_lbs numeric not null check (value_lbs > 0),
  recorded_at timestamptz not null default now()
);

create index if not exists user_max_history_user_lift_time
  on public.user_max_history (user_id, lift_key, recorded_at);

alter table public.user_max_history enable row level security;
-- Read-only to the owner. Rows are written by the trigger below, never by the app.
create policy "Users read own max history" on public.user_max_history
  for select using (auth.uid() = user_id);

create or replace function public.record_max_history()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- An upsert that re-saves the same number is not a new max.
  if tg_op = 'UPDATE' and new.value_lbs is not distinct from old.value_lbs then
    return new;
  end if;
  insert into public.user_max_history (user_id, lift_key, value_lbs, recorded_at)
  values (new.user_id, new.lift_key, new.value_lbs, now());
  return new;
end
$$;

create trigger user_maxes_history
  after insert or update on public.user_maxes
  for each row execute function public.record_max_history();

-- Seed with every current max, dated when it was last set. Runs once: a lift
-- that already has history is skipped.
insert into public.user_max_history (user_id, lift_key, value_lbs, recorded_at)
select m.user_id, m.lift_key, m.value_lbs, m.updated_at
from public.user_maxes m
where not exists (
  select 1 from public.user_max_history h
  where h.user_id = m.user_id and h.lift_key = m.lift_key
);
