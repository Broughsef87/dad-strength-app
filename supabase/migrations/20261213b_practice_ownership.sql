-- Daily Practice ownership guard (FOR-415, Codex P1 on PR #126).
-- RLS checks only that a row's user_id is the caller. It does not check that
-- the rows it points at are his too, so dad B could insert a
-- practice_practice_items row naming dad A's practice and item, and that row
-- (primary key practice_id, item_id) would then block dad A from linking them.
-- This trigger refuses any row that points at another dad's practice or item.
-- Additive: one function, triggers on existing tables; no row is changed.

create or replace function public.practice_owner_guard()
returns trigger
language plpgsql
set search_path = public
as $$
declare
  ref_item  uuid[];
  ref_prac  uuid[];
  r uuid;
  owner uuid;
begin
  case tg_table_name
    when 'practice_item_links'     then ref_item := array[new.item_id, new.other_item_id];
    when 'practice_practices'      then ref_item := array[new.primary_item_id];
    when 'practice_practice_items' then ref_item := array[new.item_id]; ref_prac := array[new.practice_id];
    when 'practice_stack'          then ref_prac := array[new.practice_id];
    when 'practice_stack_events'   then ref_prac := array[new.practice_id];
    when 'practice_reading'        then ref_item := array[new.source_item_id];
    when 'practice_plans'          then ref_item := array[new.inbox_item_id];
    else raise exception 'practice_owner_guard: no rule for %', tg_table_name;
  end case;

  foreach r in array coalesce(ref_item, '{}') loop
    continue when r is null;
    select user_id into owner from public.practice_items where id = r;
    if owner is distinct from new.user_id then
      raise exception '%: item % is not this user''s', tg_table_name, r using errcode = 'check_violation';
    end if;
  end loop;
  foreach r in array coalesce(ref_prac, '{}') loop
    continue when r is null;
    select user_id into owner from public.practice_practices where id = r;
    if owner is distinct from new.user_id then
      raise exception '%: practice % is not this user''s', tg_table_name, r using errcode = 'check_violation';
    end if;
  end loop;
  return new;
end
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'practice_item_links','practice_practices','practice_practice_items',
    'practice_stack','practice_stack_events','practice_reading','practice_plans']
  loop
    execute format('drop trigger if exists practice_owner_guard on public.%I', t);
    execute format('create trigger practice_owner_guard before insert or update on public.%I
      for each row execute function public.practice_owner_guard()', t);
  end loop;
end
$$;

-- ── Codex P2s on PR #126 ────────────────────────────────────────────────────

-- A dad answers his review; he does not rewrite it. The answer policy allows
-- an update, so this refuses a dad's update that touches any other column.
-- The server (service role, no auth.uid()) still writes reviews.
create or replace function public.practice_reviews_answer_only()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if auth.uid() is not null and (to_jsonb(new) - 'answer') is distinct from (to_jsonb(old) - 'answer') then
    raise exception 'practice_reviews: a dad can only answer his review' using errcode = 'check_violation';
  end if;
  return new;
end
$$;
drop trigger if exists practice_reviews_answer_only on public.practice_reviews;
create trigger practice_reviews_answer_only
  before update on public.practice_reviews
  for each row execute function public.practice_reviews_answer_only();

-- A source cannot be marked less read than what was already drawn from it:
-- the item rules (no practice or merge from an unread source, no ideas from an
-- unreadable one) hold after a downgrade, not only when the item is written.
create or replace function public.practice_sources_downgrade_guard()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.read_state is distinct from old.read_state and new.read_state in ('title_only','unreadable') then
    if exists (select 1 from public.practice_items i where i.source_id = new.id
               and (i.practice_what is not null or i.status = 'merged'
                    or (new.read_state = 'unreadable' and cardinality(i.core_ideas) > 0))) then
      raise exception 'practice_sources: items on this source were drawn from a read; it cannot be marked %', new.read_state
        using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;
drop trigger if exists practice_sources_downgrade_guard on public.practice_sources;
create trigger practice_sources_downgrade_guard
  before update on public.practice_sources
  for each row execute function public.practice_sources_downgrade_guard();

-- Merges stay one level deep, so they never form a cycle (A→B→A) or a chain:
-- the target is not itself merged, and an item others merge into is not merged.
create or replace function public.practice_items_merge_depth()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.merged_into is not null then
    if exists (select 1 from public.practice_items where id = new.merged_into and status = 'merged') then
      raise exception 'practice_items: the merge target is itself merged' using errcode = 'check_violation';
    end if;
    if exists (select 1 from public.practice_items where merged_into = new.id) then
      raise exception 'practice_items: other items merge into this one; it cannot be merged' using errcode = 'check_violation';
    end if;
  end if;
  return new;
end
$$;
drop trigger if exists practice_items_merge_depth on public.practice_items;
create trigger practice_items_merge_depth
  before insert or update on public.practice_items
  for each row execute function public.practice_items_merge_depth();

-- One item per source (Codex P2, PR #127). A drop that failed before its item
-- was saved is finished on the next try; this index keeps two racing drops of
-- the same source to one item.
create unique index if not exists practice_items_one_per_source
  on public.practice_items (source_id);

-- One practice per item (Codex P2, PR #128): two "try it" taps at once cannot
-- create two practices; the second insert is refused and reuses the first.
create unique index if not exists practice_practices_one_per_item
  on public.practice_practices (primary_item_id) where primary_item_id is not null;
