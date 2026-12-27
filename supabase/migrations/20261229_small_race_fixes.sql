-- FOR-496 and FOR-515. Two new functions. No table or row is changed.

-- After a skip: move the week on if nothing scheduled is left. It takes the
-- same program lock as finish_training_session and undo_training_audible, so
-- an undo at the same moment is either seen here or waits for this.
create or replace function public.advance_week_if_done(
  p_started_at timestamptz, p_week integer, p_scheduled integer[]
) returns boolean language plpgsql security invoker set search_path = public, pg_temp as $$
declare
  uid uuid := auth.uid();
  prog public.user_programs%rowtype;
  done integer[];
  skipped jsonb;
begin
  select * into prog from public.user_programs
    where user_id = uid and status = 'active' and started_at is not distinct from p_started_at
    for update;
  if not found then raise exception 'Your program changed. Refresh and try again.'; end if;
  if prog.current_week <> p_week or coalesce(cardinality(p_scheduled), 0) = 0 then return false; end if;

  skipped := coalesce(prog.preferences -> 'skipped_days', '[]'::jsonb);
  select coalesce(array_agg(l.day_number), '{}') into done
    from public.ares_session_logs l join public.generated_workouts g on g.id = l.generated_workout_id
    where g.user_id = uid and l.user_id = uid and g.program_slug = prog.program_slug
      and g.week_number = p_week and g.created_at >= coalesce(prog.started_at, '-infinity'::timestamptz)
      and l.log_type = 'session_complete';
  if exists (
    select 1 from unnest(p_scheduled) as s(day_no)
    where not (s.day_no = any(done))
      and not (skipped @> jsonb_build_array(jsonb_build_object('week', p_week, 'day', s.day_no)))
  ) then return false; end if;

  update public.user_programs set current_week = p_week + 1
    where user_id = uid and id = prog.id and current_week = p_week;
  return found;
end;
$$;

-- One workout's note, set inside the update, so notes for two workouts saved
-- at once both stay.
create or replace function public.set_workout_note(p_workout uuid, p_note text)
returns void language plpgsql security invoker set search_path = public, pg_temp as $$
begin
  if auth.uid() is null then raise exception 'Sign in again.'; end if;
  insert into public.user_profiles as p (id, workout_notes)
    values (auth.uid(), jsonb_build_object(p_workout::text, p_note))
    on conflict (id) do update
      set workout_notes = coalesce(p.workout_notes, '{}'::jsonb) || excluded.workout_notes;
end;
$$;

revoke all on function public.advance_week_if_done(timestamptz,integer,integer[]) from public, anon;
revoke all on function public.set_workout_note(uuid,text) from public, anon;
grant execute on function public.advance_week_if_done(timestamptz,integer,integer[]) to authenticated;
grant execute on function public.set_workout_note(uuid,text) to authenticated;
