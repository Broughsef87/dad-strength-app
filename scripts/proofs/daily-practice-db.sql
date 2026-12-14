-- Daily Practice database proof (FOR-415). Runs the migration's invariants on
-- a scratch Postgres with a minimal auth shim:
--   psql -v ON_ERROR_STOP=1 -f scripts/proofs/auth-shim.sql \
--        -f supabase/migrations/20261213_daily_practice.sql \
--        -f supabase/migrations/20261213b_practice_ownership.sql \
--        -f supabase/migrations/20261214_practice_model_calls.sql \
--        -f scripts/proofs/daily-practice-db.sql
-- Every case expects a refusal or a value; any surprise raises and fails the run.

insert into auth.users (id) values
  ('00000000-0000-0000-0000-00000000000a'), ('00000000-0000-0000-0000-00000000000b');

create or replace function pg_temp.expect_fail(sql text, label text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    raise notice 'PASS  % (refused: %)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL  % was allowed', label;
end $$;

create or replace function pg_temp.expect(cond boolean, label text) returns void language plpgsql as $$
begin
  if cond then raise notice 'PASS  %', label; else raise exception 'FAIL  %', label; end if;
end $$;

-- Fixtures, written as dad A.
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.practice_sources (id, user_id, canonical_url, source_type, read_state) values
  ('10000000-0000-0000-0000-000000000001', auth.uid(), 'https://youtube.com/watch?v=essays', 'youtube', 'full'),
  ('10000000-0000-0000-0000-000000000002', auth.uid(), 'https://youtube.com/watch?v=closed', 'youtube', 'full'),
  ('10000000-0000-0000-0000-000000000003', auth.uid(), 'https://youtube.com/watch?v=titleonly', 'youtube', 'title_only');
insert into public.practice_items (id, user_id, source_id, topic, core_ideas, practice_what) values
  ('20000000-0000-0000-0000-000000000001', auth.uid(), '10000000-0000-0000-0000-000000000001', 'learning', '{"Write the idea in plain words."}', 'Write a 10 minute note.'),
  ('20000000-0000-0000-0000-000000000002', auth.uid(), '10000000-0000-0000-0000-000000000002', 'learning', '{"Explain it to a friend."}', null);
insert into public.practice_items (id, user_id, source_id, topic, core_ideas) values
  ('20000000-0000-0000-0000-000000000003', auth.uid(), '10000000-0000-0000-0000-000000000003', 'learning', '{"From the title only."}');

select pg_temp.expect_fail($$insert into public.practice_sources (user_id, canonical_url, source_type) values (auth.uid(), 'https://youtube.com/watch?v=essays', 'youtube')$$, 'the same canonical URL twice is one source');
select pg_temp.expect_fail($$update public.practice_items set core_ideas = '{a,b,c,d}' where id = '20000000-0000-0000-0000-000000000001'$$, 'a 4th core idea');
select pg_temp.expect_fail($$update public.practice_items set topic = 'health' where id = '20000000-0000-0000-0000-000000000001'$$, 'a topic outside the 8');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged' where id = '20000000-0000-0000-0000-000000000002'$$, 'merged with no merged_into');
select pg_temp.expect_fail($$update public.practice_items set merged_into = '20000000-0000-0000-0000-000000000001' where id = '20000000-0000-0000-0000-000000000002'$$, 'merged_into with status still inbox');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged', merged_into = id where id = '20000000-0000-0000-0000-000000000002'$$, 'an item merged into itself');
select pg_temp.expect_fail($$update public.practice_items set practice_what = 'Try it.' where id = '20000000-0000-0000-0000-000000000003'$$, 'a practice on a title-only item');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged', merged_into = '20000000-0000-0000-0000-000000000001' where id = '20000000-0000-0000-0000-000000000003'$$, 'merging a title-only item');
update public.practice_items set status = 'merged', merged_into = '20000000-0000-0000-0000-000000000001' where id = '20000000-0000-0000-0000-000000000002';
select pg_temp.expect((select merged_into from public.practice_items where id = '20000000-0000-0000-0000-000000000002') = '20000000-0000-0000-0000-000000000001', 'Closed Stacks merges into Write Essays');
-- Merges stay one level deep (Codex P2, PR #126).
insert into public.practice_sources (id, user_id, canonical_url, source_type, read_state) values
  ('10000000-0000-0000-0000-000000000004', auth.uid(), 'https://youtube.com/watch?v=fourth', 'youtube', 'full');
insert into public.practice_items (id, user_id, source_id, topic, core_ideas) values
  ('20000000-0000-0000-0000-000000000004', auth.uid(), '10000000-0000-0000-0000-000000000004', 'learning', '{"A fourth idea."}');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged', merged_into = '20000000-0000-0000-0000-000000000002' where id = '20000000-0000-0000-0000-000000000001'$$, 'a merge cycle A into B into A');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged', merged_into = '20000000-0000-0000-0000-000000000002' where id = '20000000-0000-0000-0000-000000000004'$$, 'merging into an item that is itself merged');
select pg_temp.expect_fail($$update public.practice_items set status = 'merged', merged_into = '20000000-0000-0000-0000-000000000004' where id = '20000000-0000-0000-0000-000000000001'$$, 'merging an item other items merge into');
-- A source is never marked less read than what was drawn from it.
select pg_temp.expect_fail($$update public.practice_sources set read_state = 'title_only' where id = '10000000-0000-0000-0000-000000000001'$$, 'downgrading a source whose item carries a practice');
select pg_temp.expect_fail($$update public.practice_sources set read_state = 'unreadable' where id = '10000000-0000-0000-0000-000000000002'$$, 'downgrading a source whose item is merged');
select pg_temp.expect_fail($$update public.practice_sources set read_state = 'unreadable' where id = '10000000-0000-0000-0000-000000000003'$$, 'marking a source unreadable when its item has ideas');
update public.practice_sources set read_state = 'partial' where id = '10000000-0000-0000-0000-000000000004';
select pg_temp.expect((select read_state from public.practice_sources where id = '10000000-0000-0000-0000-000000000004') = 'partial', 'a change between read states is still allowed');
delete from public.practice_items where id = '20000000-0000-0000-0000-000000000001';
select pg_temp.expect((select count(*) from public.practice_items where id = '20000000-0000-0000-0000-000000000001') = 1, 'a dad cannot delete an item (dropped is a status)');

-- The stack: 5 active, never 6.
insert into public.practice_practices (id, user_id, title, what)
select ('30000000-0000-0000-0000-00000000000' || n)::uuid, auth.uid(), 'Habit ' || n, 'Do it ' || n from generate_series(1, 6) n;
insert into public.practice_stack (user_id, practice_id, slot)
select auth.uid(), ('30000000-0000-0000-0000-00000000000' || n)::uuid, 'morning' from generate_series(1, 5) n;
select pg_temp.expect_fail($$insert into public.practice_stack (user_id, practice_id, slot) values (auth.uid(), '30000000-0000-0000-0000-000000000006', 'night')$$, 'a 6th habit in the stack');
select pg_temp.expect_fail($$insert into public.practice_stack (user_id, practice_id, slot) values (auth.uid(), '30000000-0000-0000-0000-000000000001', 'night')$$, 'the same habit active twice');
update public.practice_stack set removed_at = now() where practice_id = '30000000-0000-0000-0000-000000000005';
insert into public.practice_stack (user_id, practice_id, slot) values (auth.uid(), '30000000-0000-0000-0000-000000000006', 'night');
select pg_temp.expect((select count(*) from public.practice_stack where removed_at is null) = 5, 'one out, one in: still 5');
select pg_temp.expect_fail($$update public.practice_stack set removed_at = null where practice_id = '30000000-0000-0000-0000-000000000005'$$, 'restoring a removed habit into a full stack');

-- Plans and reviews: the dad reads them; only the server writes them.
select pg_temp.expect_fail($$insert into public.practice_plans (user_id, local_date, lines, kind) values (auth.uid(), '2026-12-14', '{a}', 'full')$$, 'a dad writing his own plan');

-- Dad B sees none of A's rows and cannot write into them.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select pg_temp.expect((select count(*) from public.practice_items) = 0, 'dad B sees none of dad A''s items');
select pg_temp.expect((select count(*) from public.practice_stack) = 0, 'dad B sees none of dad A''s stack');
select pg_temp.expect_fail($$insert into public.practice_sources (user_id, canonical_url, source_type) values ('00000000-0000-0000-0000-00000000000a', 'https://x.com/a', 'x')$$, 'dad B writing a row as dad A');
-- Nor point his rows at A's practices or items (Codex P1, PR #126).
insert into public.practice_practices (id, user_id, title, what) values ('3b000000-0000-0000-0000-000000000001', auth.uid(), 'B habit', 'B does it');
select pg_temp.expect_fail($$insert into public.practice_practice_items (practice_id, item_id, user_id) values ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', auth.uid())$$, 'dad B linking dad A''s practice and item');
select pg_temp.expect_fail($$insert into public.practice_practice_items (practice_id, item_id, user_id) values ('3b000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', auth.uid())$$, 'dad B linking his practice to dad A''s item');
select pg_temp.expect_fail($$insert into public.practice_item_links (user_id, item_id, other_item_id, kind) values (auth.uid(), '20000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000002', 'overlaps')$$, 'dad B linking two of dad A''s items');
select pg_temp.expect_fail($$insert into public.practice_stack (user_id, practice_id, slot) values (auth.uid(), '30000000-0000-0000-0000-000000000002', 'night')$$, 'dad B stacking dad A''s practice');
select pg_temp.expect_fail($$insert into public.practice_practices (user_id, title, what, primary_item_id) values (auth.uid(), 't', 'w', '20000000-0000-0000-0000-000000000001')$$, 'dad B''s practice built on dad A''s item');
select pg_temp.expect_fail($$insert into public.practice_stack_events (user_id, practice_id, kind, actor) values (auth.uid(), '30000000-0000-0000-0000-000000000001', 'add', 'dad')$$, 'dad B logging an event on dad A''s practice');
select pg_temp.expect_fail($$insert into public.practice_reading (user_id, title, shelf, source_item_id) values (auth.uid(), 't', 'now', '20000000-0000-0000-0000-000000000001')$$, 'dad B''s reading pointing at dad A''s item');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
insert into public.practice_practice_items (practice_id, item_id, user_id) values ('30000000-0000-0000-0000-000000000001', '20000000-0000-0000-0000-000000000001', auth.uid());
select pg_temp.expect((select count(*) from public.practice_practice_items) = 1, 'dad A can still link his own practice and item');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
update public.practice_items set topic = 'faith' where id = '20000000-0000-0000-0000-000000000001';
reset role;
select pg_temp.expect((select topic from public.practice_items where id = '20000000-0000-0000-0000-000000000001') = 'learning', 'dad B''s update to dad A''s item changed nothing');

-- Server-side (service role) checks on plans.
select pg_temp.expect_fail($$insert into public.practice_plans (user_id, local_date, lines, kind) values ('00000000-0000-0000-0000-00000000000a', '2026-12-14', '{a,b,c,d,e,f}', 'full')$$, 'a 6-line plan');
insert into public.practice_plans (user_id, local_date, lines, kind) values ('00000000-0000-0000-0000-00000000000a', '2026-12-14', '{a,b}', 'stack_only');
select pg_temp.expect_fail($$insert into public.practice_plans (user_id, local_date, lines, kind) values ('00000000-0000-0000-0000-00000000000a', '2026-12-14', '{a}', 'full')$$, 'a second plan the same local day');
select pg_temp.expect_fail($$insert into public.practice_items (user_id, source_id, core_ideas) values ('00000000-0000-0000-0000-00000000000b', '10000000-0000-0000-0000-000000000001', '{x}')$$, 'an item on another dad''s source');

select pg_temp.expect_fail($$insert into public.practice_items (user_id, source_id, core_ideas) values ('00000000-0000-0000-0000-00000000000a', '10000000-0000-0000-0000-000000000001', '{x}')$$, 'a second item on one source');
insert into public.practice_practices (user_id, title, what, primary_item_id) values ('00000000-0000-0000-0000-00000000000a', 'one', 'w', '20000000-0000-0000-0000-000000000004');
select pg_temp.expect_fail($$insert into public.practice_practices (user_id, title, what, primary_item_id) values ('00000000-0000-0000-0000-00000000000a', 'two', 'w', '20000000-0000-0000-0000-000000000004')$$, 'a second practice for one item');

-- Model-call log and stored source text (FOR-424 / FOR-417): server writes, owner reads.
insert into public.practice_model_calls (user_id, step, model, tokens_in, tokens_out, latency_ms, outcome)
values ('00000000-0000-0000-0000-00000000000a', 'distill', 'm', 10, 5, 100, 'ok');
select pg_temp.expect_fail($$insert into public.practice_model_calls (user_id, step, model, outcome) values ('00000000-0000-0000-0000-00000000000a', 'chat', 'm', 'ok')$$, 'a model call with an unknown step');
insert into public.practice_source_text (source_id, user_id, body) values ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', 'text');
select pg_temp.expect_fail($$insert into public.practice_source_text (source_id, user_id, body) values ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-00000000000b', 'text')$$, 'source text filed under another dad');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
select pg_temp.expect((select count(*) from public.practice_model_calls) = 1, 'dad A reads his own model calls');
select pg_temp.expect((select count(*) from public.practice_source_text) = 1, 'dad A reads his own source text');
select pg_temp.expect_fail($$insert into public.practice_model_calls (user_id, step, model, outcome) values (auth.uid(), 'distill', 'm', 'ok')$$, 'a dad writing his own model-call row');
select pg_temp.expect_fail($$insert into public.practice_source_text (source_id, user_id, body) values ('10000000-0000-0000-0000-000000000001', auth.uid(), 'x')$$, 'a dad writing source text');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000b', false);
select pg_temp.expect((select count(*) from public.practice_model_calls) = 0, 'dad B sees none of dad A''s model calls');
select pg_temp.expect((select count(*) from public.practice_source_text) = 0, 'dad B sees none of dad A''s source text');
reset role;

-- A dad answers his review and changes nothing else (Codex P2, PR #126).
insert into public.practice_reviews (id, user_id, week_start, question) values
  ('40000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-00000000000a', '2026-12-07', 'Should the no-scroll hour earn a spot?');
set role authenticated;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-00000000000a', false);
update public.practice_reviews set answer = 'yes' where id = '40000000-0000-0000-0000-000000000001';
select pg_temp.expect((select answer from public.practice_reviews where id = '40000000-0000-0000-0000-000000000001') = 'yes', 'a dad answers his review');
select pg_temp.expect_fail($$update public.practice_reviews set question = 'Anything?' where id = '40000000-0000-0000-0000-000000000001'$$, 'a dad rewriting his review''s question');
select pg_temp.expect_fail($$update public.practice_reviews set promote = '{"add":"x"}' where id = '40000000-0000-0000-0000-000000000001'$$, 'a dad writing his own promotion');
reset role;
select set_config('request.jwt.claim.sub', '', false); -- the service role carries no user
update public.practice_reviews set question = 'Keep it?' where id = '40000000-0000-0000-0000-000000000001';
select pg_temp.expect((select question from public.practice_reviews where id = '40000000-0000-0000-0000-000000000001') = 'Keep it?', 'the server still writes reviews');
