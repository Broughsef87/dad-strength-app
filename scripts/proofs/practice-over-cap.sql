-- Proof for 20270103_practice_over_cap.sql (FOR-569), run on an empty scratch Postgres from the repo root:
--   psql -qAt scratch -f scripts/proofs/practice-over-cap.sql
-- Expect: every line that says "expect refused" is followed by the cap's error, and the
-- counts read 5, 6, moved|evening, 5, 6, 6, 1.
\set ON_ERROR_STOP 0
create table practice_stack(id int primary key, user_id uuid not null, practice_id int not null, slot text not null, removed_at timestamptz);
-- The cap as it stands in production before this migration (20261213_daily_practice.sql).
create function practice_stack_cap() returns trigger language plpgsql as $$
declare active int; begin
  if new.removed_at is not null then return new; end if;
  select count(*) into active from practice_stack where user_id=new.user_id and removed_at is null and id<>new.id;
  if active >= 5 then raise exception 'practice_stack: the stack already holds 5 habits; take one out first' using errcode='check_violation'; end if;
  return new; end $$;
create trigger practice_stack_cap before insert or update on practice_stack for each row execute function practice_stack_cap();
\set a '''00000000-0000-0000-0000-000000000001'''
\set b '''00000000-0000-0000-0000-000000000002'''
insert into practice_stack select n, :a::uuid, n, 'morning' from generate_series(1,5) n;
\i supabase/migrations/20270103_practice_over_cap.sql
\i supabase/migrations/20270103_practice_over_cap.sql
\echo expect refused, a 6th nobody chose:
insert into practice_stack values(6,:a,6,'morning');
select count(*) from practice_stack where removed_at is null;
insert into practice_stack(id,user_id,practice_id,slot,over_cap) values(6,:a,6,'morning',true);
select count(*) from practice_stack where removed_at is null;
-- With six live, one of the first five can still be changed, taken out and swapped.
update practice_stack set slot='evening' where id=1;
select 'moved', slot from practice_stack where id=1;
update practice_stack set removed_at=now() where id=2;
select count(*) from practice_stack where removed_at is null;
\echo expect refused, put back without the choice:
update practice_stack set removed_at=null where id=2;
update practice_stack set removed_at=null, over_cap=true where id=2;
select count(*) from practice_stack where removed_at is null;
\echo expect refused, a 7th nobody chose:
insert into practice_stack values(7,:a,7,'morning');
select count(*) from practice_stack where removed_at is null;
-- Another dad's stack is his own.
insert into practice_stack values(8,:b,1,'morning');
select count(*) from practice_stack where user_id=:b and removed_at is null;
