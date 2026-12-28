-- FOR-419: the dad's own words when he keeps both sides of a contradiction.
-- Additive: one nullable column. No row is changed.
alter table public.practice_item_links
  add column if not exists dad_note text check (char_length(dad_note) <= 300);
