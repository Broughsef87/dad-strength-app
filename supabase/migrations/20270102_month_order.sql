-- FOR-544: the order he put the month tracker's lines in. One row per dad,
-- holding row keys top to bottom ('morning', 'training', 'habit:<practice id>').
-- Additive: one new table. It says nothing about when a habit is done: that
-- stays practice_stack.slot, so moving a line here never moves it on Today.
create table if not exists public.month_order (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  keys text[] not null check (cardinality(keys) <= 500),
  updated_at timestamptz not null default now()
);
alter table public.month_order enable row level security;
drop policy if exists month_order_own on public.month_order;
create policy month_order_own on public.month_order for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.month_order from anon, authenticated;
grant select, insert, update, delete on public.month_order to authenticated;
