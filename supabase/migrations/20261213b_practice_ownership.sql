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
