-- Daily Practice data model (FOR-415). Spec: Whetstone's method spec on FOR-414,
-- section 9. Additive: new tables only, nothing existing is touched.
--
-- The rules that must hold whatever the app does live here, so a bug in the
-- app cannot break them:
--   * a dad sees and writes only his own rows (RLS on every table)
--   * the habit stack holds at most 5 active habits (trigger)
--   * status 'merged' exactly when merged_into is set (check)
--   * an item has at most 3 core ideas (check)
--   * an item whose source was not read (title_only or unreadable) carries no
--     practice and is never merged (trigger)
--   * a morning plan has at most 5 lines (check), one per dad per local day
--   * one Sunday review per dad per week
-- The numbers that are only defaults (trial length, drop windows, the 15-minute
-- cap) live in src/lib/practice/config.ts, not here.

-- ── Sources: what the dad dropped in ─────────────────────────────────────────
create table if not exists public.practice_sources (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  canonical_url text,
  content_hash text,
  source_type text not null check (source_type in
    ('youtube','reddit','x','article','pdf','image','text','podcast','book')),
  title text,
  creator text,
  published_at date,
  read_state text not null default 'queued' check (read_state in
    ('queued','full','partial','title_only','unreadable')),
  fetched_text_ref text,
  added_at timestamptz not null default now(),
  check (canonical_url is not null or content_hash is not null)
);
create unique index if not exists practice_sources_user_url
  on public.practice_sources (user_id, canonical_url) where canonical_url is not null;
create unique index if not exists practice_sources_user_hash
  on public.practice_sources (user_id, content_hash) where content_hash is not null;

-- ── Items: one distilled source in the library ──────────────────────────────
create table if not exists public.practice_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  source_id uuid not null references public.practice_sources(id) on delete cascade,
  title text,
  creator text,
  date_added date not null default current_date,
  topic text check (topic in
    ('learning','reading','training','faith','discipline','mindset','business','family')),
  secondary_topics text[] not null default '{}'
    check (cardinality(secondary_topics) <= 2),
  core_ideas text[] not null default '{}'
    check (cardinality(core_ideas) <= 3),
  practice_what text,
  practice_when text,
  practice_how_long text,
  status text not null default 'inbox' check (status in
    ('inbox','trying','kept','dropped','merged')),
  merged_into uuid references public.practice_items(id) on delete set null,
  flags jsonb not null default '[]',
  fit_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((status = 'merged') = (merged_into is not null)),
  check (merged_into is null or merged_into <> id)
);
create index if not exists practice_items_user_status
  on public.practice_items (user_id, status);
create index if not exists practice_items_merged_into
  on public.practice_items (merged_into) where merged_into is not null;

create or replace function public.practice_items_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  rs text;
  parent_user uuid;
begin
  select read_state into rs from public.practice_sources
   where id = new.source_id and user_id = new.user_id;
  if rs is null then
    raise exception 'practice_items: source % is not this user''s', new.source_id;
  end if;
  -- Never summarize what was not read (spec 2.2).
  if rs in ('title_only','unreadable') then
    if new.practice_what is not null then
      raise exception 'practice_items: an unread source carries no practice';
    end if;
    if new.status = 'merged' then
      raise exception 'practice_items: an unread source is never merged';
    end if;
    if rs = 'unreadable' and cardinality(new.core_ideas) > 0 then
      raise exception 'practice_items: an unreadable source has no ideas';
    end if;
  end if;
  if new.merged_into is not null then
    select user_id into parent_user from public.practice_items where id = new.merged_into;
    if parent_user is distinct from new.user_id then
      raise exception 'practice_items: merged_into must be this user''s item';
    end if;
  end if;
  new.updated_at := now();
  return new;
end
$$;

create trigger practice_items_guard
  before insert or update on public.practice_items
  for each row execute function public.practice_items_guard();

-- ── Links between items: merges, overlaps, contradictions ───────────────────
create table if not exists public.practice_item_links (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  item_id uuid not null references public.practice_items(id) on delete cascade,
  other_item_id uuid not null references public.practice_items(id) on delete cascade,
  kind text not null check (kind in ('merged_into','overlaps','contradicts')),
  reason text,
  confidence text check (confidence in ('high','medium','low')),
  -- The dad's answer to a contradiction: keep_mine | switch | keep_both.
  -- Stored so the same pair is never flagged again (spec 4.4).
  dad_resolution text check (dad_resolution in ('keep_mine','switch','keep_both')),
  created_at timestamptz not null default now(),
  check (item_id <> other_item_id)
);
create unique index if not exists practice_item_links_pair
  on public.practice_item_links (user_id, kind, least(item_id, other_item_id), greatest(item_id, other_item_id));

-- ── Practices: the unit that reaches the stack ──────────────────────────────
create table if not exists public.practice_practices (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  what text not null,
  "when" text,
  how_long text,
  primary_item_id uuid references public.practice_items(id) on delete set null,
  status text not null default 'candidate' check (status in
    ('candidate','trying','kept','dropped')),
  started_trying_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.practice_practice_items (
  practice_id uuid not null references public.practice_practices(id) on delete cascade,
  item_id uuid not null references public.practice_items(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  primary key (practice_id, item_id)
);

-- ── The habit stack: at most 5 active habits ────────────────────────────────
create table if not exists public.practice_stack (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  practice_id uuid not null references public.practice_practices(id) on delete cascade,
  slot text not null check (slot in ('morning','training','work','evening','night')),
  position int not null default 0,
  added_at timestamptz not null default now(),
  removed_at timestamptz
);
create unique index if not exists practice_stack_one_active
  on public.practice_stack (user_id, practice_id) where removed_at is null;

create or replace function public.practice_stack_cap()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  active int;
begin
  if new.removed_at is not null then
    return new;
  end if;
  -- Serialise adds for one dad so two at once cannot both see 4.
  perform pg_advisory_xact_lock(hashtext('practice_stack:' || new.user_id::text));
  select count(*) into active from public.practice_stack
   where user_id = new.user_id and removed_at is null and id <> new.id;
  if active >= 5 then
    raise exception 'practice_stack: the stack already holds 5 habits; take one out first'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;

create trigger practice_stack_cap
  before insert or update on public.practice_stack
  for each row execute function public.practice_stack_cap();

create table if not exists public.practice_stack_events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  practice_id uuid references public.practice_practices(id) on delete set null,
  kind text not null check (kind in ('add','swap_out','remove','edit')),
  actor text not null check (actor in ('dad','review')),
  reason text,
  created_at timestamptz not null default now()
);

-- ── The dad's day and schedule ──────────────────────────────────────────────
create table if not exists public.practice_profile (
  user_id uuid primary key references auth.users(id) on delete cascade,
  tz text not null default 'America/Denver',
  anchors jsonb not null default '{}',
  constraints text[] not null default '{}',
  plan_time time not null default '06:30',
  review_dow int not null default 0 check (review_dow between 0 and 6),
  review_time time not null default '19:00',
  updated_at timestamptz not null default now()
);

-- ── Reading list ────────────────────────────────────────────────────────────
create table if not exists public.practice_reading (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  author text,
  shelf text not null check (shelf in ('mornings','now','next','later')),
  position int,
  why text,
  source_item_id uuid references public.practice_items(id) on delete set null,
  created_at timestamptz not null default now()
);

-- ── Morning plans and Sunday reviews ────────────────────────────────────────
create table if not exists public.practice_plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  lines text[] not null check (cardinality(lines) between 1 and 5),
  kind text not null check (kind in ('full','stack_only')),
  inbox_item_id uuid references public.practice_items(id) on delete set null,
  generated_at timestamptz not null default now(),
  unique (user_id, local_date)
);

create table if not exists public.practice_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  week_start date not null,
  added jsonb not null default '[]',
  promote jsonb,
  drop_items jsonb not null default '[]',
  flags jsonb not null default '[]',
  question text not null,
  answer text,
  generated_at timestamptz not null default now(),
  unique (user_id, week_start)
);

create table if not exists public.practice_checkins (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in
    ('opened_plan','habit_done','status_change','answered','stack_edit')),
  ref_id uuid,
  created_at timestamptz not null default now()
);
create index if not exists practice_checkins_user_time
  on public.practice_checkins (user_id, created_at);

-- ── Row level security: a dad sees only his own rows ────────────────────────
-- Plans and reviews are written by the server job only (service role), so the
-- dad can read them and answer a review, nothing more. Nothing here has a
-- delete policy: dropped is a status, not a delete (spec 3).
do $$
declare
  t text;
begin
  foreach t in array array[
    'practice_sources','practice_items','practice_item_links','practice_practices',
    'practice_practice_items','practice_stack','practice_stack_events',
    'practice_profile','practice_reading','practice_plans','practice_reviews',
    'practice_checkins']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "%s owner read" on public.%I for select using (auth.uid() = user_id)', t, t);
  end loop;

  foreach t in array array[
    'practice_sources','practice_items','practice_item_links','practice_practices',
    'practice_practice_items','practice_stack','practice_stack_events',
    'practice_profile','practice_reading','practice_checkins']
  loop
    execute format('create policy "%s owner insert" on public.%I for insert with check (auth.uid() = user_id)', t, t);
    execute format('create policy "%s owner update" on public.%I for update using (auth.uid() = user_id) with check (auth.uid() = user_id)', t, t);
  end loop;

  execute 'create policy "practice_reviews owner answer" on public.practice_reviews for update using (auth.uid() = user_id) with check (auth.uid() = user_id)';
end
$$;
