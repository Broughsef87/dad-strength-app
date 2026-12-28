-- Proof for 20270102_month_order.sql (FOR-544), run on an empty scratch Postgres from the repo root:
--   psql -qAt scratch -f scripts/proofs/month-order.sql
-- Expect: own|{b,a}, a row security refusal, other sees|0, permission denied, after account delete|0.
\set ON_ERROR_STOP 0
create role anon; create role authenticated;
create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('t.uid',true),'')::uuid$$;
grant usage on schema auth,public to anon,authenticated; grant execute on function auth.uid() to anon,authenticated;
insert into auth.users values('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000002');
\i supabase/migrations/20270102_month_order.sql
\i supabase/migrations/20270102_month_order.sql
set role authenticated; set t.uid='00000000-0000-0000-0000-000000000001';
insert into month_order(user_id,keys) values(auth.uid(),'{a,b}') on conflict(user_id) do update set keys=excluded.keys;
insert into month_order(user_id,keys) values(auth.uid(),'{b,a}') on conflict(user_id) do update set keys=excluded.keys;
select 'own',keys from month_order;
\echo expect refused:
insert into month_order(user_id,keys) values('00000000-0000-0000-0000-000000000002','{x}');
set t.uid='00000000-0000-0000-0000-000000000002'; select 'other sees',count(*) from month_order; update month_order set keys='{z}';
\echo expect refused:
set role anon; select * from month_order;
reset role; delete from auth.users where id='00000000-0000-0000-0000-000000000001'; select 'after account delete',count(*) from month_order;
