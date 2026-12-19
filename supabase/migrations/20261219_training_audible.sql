-- FOR-493. Only this completion may reverse its advance. Forget ownership
-- whenever another writer moves the pointer, even if it later comes back.
alter table public.user_programs add column if not exists advanced_by_audible uuid;

create or replace function public.clear_audible_advance() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.advanced_by_audible is not distinct from old.advanced_by_audible
     and (new.current_week, new.program_slug, new.started_at) is distinct from
         (old.current_week, old.program_slug, old.started_at) then
    new.advanced_by_audible := null;
  end if;
  return new;
end;
$$;

drop trigger if exists clear_audible_advance on public.user_programs;
create trigger clear_audible_advance
before update of current_week, program_slug, started_at on public.user_programs
for each row execute function public.clear_audible_advance();

-- Both finish buttons take the program lock before checking the day and
-- writing credit. p_scheduled comes from scheduledDayNumbers for this week.
-- Ares logs can be community-readable. Only a fixed tag goes there. The
-- private shim holds the optional details and shares the new sentinel's UUID.
create or replace function public.finish_training_session(
  p_workout uuid, p_started_at timestamptz, p_scheduled integer[],
  p_label text, p_audible jsonb
) returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  prog public.user_programs%rowtype;
  w public.generated_workouts%rowtype;
  mark uuid := gen_random_uuid();
  info jsonb;
  done integer[];
  skipped jsonb;
  refinish boolean := false;
begin
  select * into prog from public.user_programs
    where user_id = uid and status = 'active' and started_at is not distinct from p_started_at
    for update;
  if not found then raise exception 'Your program changed. Refresh and try again.'; end if;
  select * into w from public.generated_workouts
    where user_id = uid and id = p_workout and program_slug = prog.program_slug
      and created_at >= coalesce(prog.started_at, '-infinity'::timestamptz);

  if not found then raise exception 'This workout is no longer in your program.'; end if;
  if (w.day_number = any(p_scheduled)) is not true or w.workout_data #>> '{plan,dayType}' = 'rest' then
    raise exception 'Rest days cannot be finished.';
  end if;
  skipped := coalesce(prog.preferences -> 'skipped_days', '[]'::jsonb);
  if p_audible is not null then
    if prog.current_week <> w.week_number or skipped @> jsonb_build_array(
        jsonb_build_object('week', w.week_number, 'day', w.day_number)) then
      raise exception 'This day is no longer open. Refresh your program.';
    end if;
    if jsonb_typeof(p_audible -> 'note') is distinct from 'string' or length(p_audible ->> 'note') > 160
        or jsonb_typeof(p_audible -> 'minutes') not in ('number', 'null')
        or (p_audible ->> 'minutes')::integer not between 1 and 1440 then
      raise exception 'Check the note and minutes.';
    end if;
  end if;

  -- Include old duplicate workout rows in the same run. Never upsert an
  -- audible over a finish, or allow a stale finish to replace an audible.
  select coalesce(array_agg(l.day_number), '{}') into done
    from public.ares_session_logs l join public.generated_workouts g on g.id = l.generated_workout_id
    where g.user_id = uid and l.user_id = uid and g.program_slug = w.program_slug
      and g.week_number = w.week_number and g.created_at >= coalesce(prog.started_at, '-infinity'::timestamptz)
      and l.log_type = 'session_complete';
  if w.day_number = any(done) then
    if p_audible is null and exists (
      select 1 from public.ares_session_logs where user_id = uid and generated_workout_id = w.id
        and log_type = 'session_complete' and notes is distinct from 'audible:v1'
    ) then refinish := true;  -- a retried finish still rechecks week advancement below
    else raise exception 'This session is already done. Refresh to see it.';
    end if;
  end if;

  if not refinish then
  insert into public.ares_session_logs
    (id, user_id, generated_workout_id, week_number, day_number, log_type, block_name,
     completed, completed_at, created_at, notes)
    values (mark, uid, w.id, w.week_number, w.day_number, 'session_complete', '__session_complete__',
            true, now(), now(), case when p_audible is not null then 'audible:v1' end);

  info := jsonb_build_object('program', w.program_slug, 'week', w.week_number, 'day', w.day_number);
  if p_audible is not null then
    info := info || jsonb_build_object('audible', p_audible);
  end if;
  insert into public.workout_logs
    (id, user_id, generated_workout_id, exercise_name, set_number, weight_lbs, reps, completed, notes, created_at)
    values (mark, uid, w.id, p_label, 0, 0, 0, true, info::text, now());
  else
    -- An older finish may have saved the sentinel but not its streak shim.
    -- Repair the shim on retry, as the old upsert did (Codex r2 P2).
    insert into public.workout_logs
      (id, user_id, generated_workout_id, exercise_name, set_number, weight_lbs, reps, completed, notes, created_at)
      select mark, uid, w.id, p_label, 0, 0, 0, true,
             jsonb_build_object('program', w.program_slug, 'week', w.week_number, 'day', w.day_number)::text, now()
      where not exists (
        select 1 from public.workout_logs
        where user_id = uid and generated_workout_id = w.id and set_number = 0
      );
  end if;

  -- Same rule as weekFinished, evaluated under the lock with this finish.
  if prog.current_week = w.week_number and not exists (
    select 1 from unnest(p_scheduled) as s(day_no)
    where s.day_no <> w.day_number and not (s.day_no = any(done))
      and not (skipped @> jsonb_build_array(jsonb_build_object('week', w.week_number, 'day', s.day_no)))
  ) then
    update public.user_programs
      set current_week = w.week_number + 1,
          advanced_by_audible = case when p_audible is not null then mark end
      where user_id = uid and current_week = w.week_number;
    if not found then raise exception 'Could not advance your week.'; end if;
  end if;
end;
$$;

create or replace function public.undo_training_audible(p_id uuid, p_zone text)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  entry public.ares_session_logs%rowtype;
begin
  perform 1 from public.user_programs where user_id = uid for update;
  -- completed_at also protects a real re-finish from an older app version
  -- whose upsert replaces the timestamp but leaves the tag alone.
  delete from public.ares_session_logs
    where user_id = uid and id = p_id and log_type = 'session_complete'
      and notes = 'audible:v1' and block_name = '__session_complete__'
      and set_number is null and completed_at = created_at
      and (created_at at time zone p_zone)::date = (now() at time zone p_zone)::date
    returning * into entry;
  if not found then raise exception 'Only today’s audible can be undone.'; end if;

  delete from public.workout_logs
    where user_id = uid and id = p_id and generated_workout_id = entry.generated_workout_id
      and set_number = 0 and notes::jsonb ? 'audible' and created_at = entry.created_at;
  if not found then raise exception 'Could not undo this session. Refresh and try again.'; end if;

  update public.user_programs u set current_week = entry.week_number, advanced_by_audible = null
    from public.generated_workouts g
    where u.user_id = uid and u.status = 'active' and u.advanced_by_audible = p_id
      and u.current_week = entry.week_number + 1
      and g.id = entry.generated_workout_id and g.user_id = uid and g.program_slug = u.program_slug
      and g.created_at >= coalesce(u.started_at, '-infinity'::timestamptz);
end;
$$;

revoke all on function public.finish_training_session(uuid,timestamptz,integer[],text,jsonb) from public;
revoke all on function public.undo_training_audible(uuid,text) from public;
grant execute on function public.finish_training_session(uuid,timestamptz,integer[],text,jsonb) to authenticated;
grant execute on function public.undo_training_audible(uuid,text) to authenticated;
