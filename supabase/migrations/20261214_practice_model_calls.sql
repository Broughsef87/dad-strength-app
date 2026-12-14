-- Daily Practice model service (FOR-424) and stored source text (FOR-417).
-- Additive only: two new tables, no change to existing rows.

-- One row per model call: who, which step, tokens, estimated cost, latency, outcome.
-- Written only by the server (service role); a dad can read his own.
create table if not exists public.practice_model_calls (
  id bigint generated always as identity primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  step text not null check (step in ('distill','merge_judge','plan_write','review_write')),
  model text not null,
  tokens_in integer not null default 0 check (tokens_in >= 0),
  tokens_out integer not null default 0 check (tokens_out >= 0),
  est_cost_usd numeric(10,6),
  latency_ms integer not null default 0 check (latency_ms >= 0),
  outcome text not null check (outcome in ('ok','invalid','error')),
  created_at timestamptz not null default now()
);
create index if not exists practice_model_calls_user_time on public.practice_model_calls (user_id, created_at desc);
create index if not exists practice_model_calls_step_time on public.practice_model_calls (step, created_at desc);
alter table public.practice_model_calls enable row level security;
drop policy if exists practice_model_calls_owner_read on public.practice_model_calls;
create policy practice_model_calls_owner_read on public.practice_model_calls
  for select to authenticated using (user_id = auth.uid());

-- The text that was actually read for a source (spec 2.2: store what was read,
-- so a later re-distill or a dispute can see it). Server writes, owner reads.
create table if not exists public.practice_source_text (
  source_id uuid primary key references public.practice_sources(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  body text not null,
  comments jsonb not null default '[]',
  read_note text,
  truncated boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists practice_source_text_user on public.practice_source_text (user_id);
alter table public.practice_source_text enable row level security;
drop policy if exists practice_source_text_owner_read on public.practice_source_text;
create policy practice_source_text_owner_read on public.practice_source_text
  for select to authenticated using (user_id = auth.uid());

-- The text row must belong to the same dad as its source.
create or replace function public.practice_source_text_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from public.practice_sources where id = new.source_id and user_id = new.user_id) then
    raise exception 'practice_source_text: source % is not this user''s', new.source_id;
  end if;
  return new;
end $$;
drop trigger if exists practice_source_text_guard on public.practice_source_text;
create trigger practice_source_text_guard before insert or update on public.practice_source_text
  for each row execute function public.practice_source_text_guard();
