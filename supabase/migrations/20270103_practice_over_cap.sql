-- Add a habit without swapping one out (FOR-569). Andrew, 2027-01-02: "I want
-- an option to add without swapping."
--
-- Five is still where the stack is full. A 6th goes in only when the row says
-- he chose that (over_cap), so an add that did not ask is refused as before.
--
-- The cap is now checked when a habit GOES IN (a new row, or one put back), not
-- on every update: with six live, changing one of the first five would otherwise
-- count the other five and be refused.
--
-- Additive: one column with a default and a replaced function. No row's
-- meaning changes. Safe to run before the app that uses it is live.

alter table public.practice_stack
  add column if not exists over_cap boolean not null default false;

comment on column public.practice_stack.over_cap is
  'He chose to add this habit to a full stack without taking one out (FOR-569).';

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
  -- Already in the stack and staying there: nothing is being added.
  if tg_op = 'UPDATE' and old.removed_at is null and old.user_id = new.user_id then
    return new;
  end if;
  -- Serialise adds for one dad so two at once cannot both see 4.
  perform pg_advisory_xact_lock(hashtext('practice_stack:' || new.user_id::text));
  select count(*) into active from public.practice_stack
   where user_id = new.user_id and removed_at is null and id <> new.id;
  if active >= 5 and not new.over_cap then
    raise exception 'practice_stack: the stack already holds 5 habits; take one out first'
      using errcode = 'check_violation';
  end if;
  return new;
end
$$;
