-- ── Objectives: added lines survive old tabs; a retried add lands once ──────
-- PR #118 Codex round 2, on top of 20261202_checkin_objective_ops.sql.
--
-- P1. A tab opened before this release still ticks through checkin_patch and
-- sends the WHOLE pair as it loaded it. If another tab has since appended D to
-- [A,B,C], that old tick writes [A,B,C] back and D is gone. The card has no way
-- to remove a line, so a write whose list is a strict PREFIX of the locked list
-- the row holds can only be a stale copy. This trigger keeps the tail: the
-- missing lines and their flags come back from the row, and the stale writer's
-- own flags on the lines it did know about still apply.
--   Only on a LOCKED list (lockedIn true before the write). The draft save is
--   the one write that sets a list, and it runs only when nothing is locked.
--   Any other change (a different list, a longer list, keys outside the pair)
--   passes untouched.
--
-- P2. An add whose response is lost committed in the row, but the screen says
-- it failed and asks for another tap, which appended it twice. The card now
-- sends an op id per add attempt and keeps it across retries of the same text;
-- the row remembers the last one (mind_state.lastObjectiveAdd) and a repeat
-- returns the list without appending again.
--
-- ADDITIVE: one new trigger function and trigger, a three-argument
-- checkin_objective_add, and the two-argument version from earlier today is
-- dropped (no released client calls it; it shipped only to the PR preview).
-- No table, column, policy or existing row changes.

CREATE OR REPLACE FUNCTION public.checkin_keep_appended_objectives()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $fn$
DECLARE
  o    jsonb;
  n    jsonb;
  olen int;
  nlen int;
  i    int;
BEGIN
  IF jsonb_typeof(OLD.mind_state) IS DISTINCT FROM 'object'
     OR jsonb_typeof(NEW.mind_state) IS DISTINCT FROM 'object'
     OR (OLD.mind_state -> 'lockedIn') IS DISTINCT FROM 'true'::jsonb THEN
    RETURN NEW;
  END IF;

  o := public.checkin_objectives_dense(OLD.mind_state);
  n := public.checkin_objectives_dense(NEW.mind_state);
  olen := jsonb_array_length(o -> 'objectives');
  nlen := jsonb_array_length(n -> 'objectives');
  IF nlen = 0 OR nlen >= olen THEN RETURN NEW; END IF;

  FOR i IN 0 .. nlen - 1 LOOP
    IF (o -> 'objectives' -> i) IS DISTINCT FROM (n -> 'objectives' -> i) THEN
      RETURN NEW;                          -- a different list, not a stale copy
    END IF;
  END LOOP;

  NEW.mind_state := NEW.mind_state || jsonb_build_object(
    'objectives', (n -> 'objectives') || COALESCE((
      SELECT jsonb_agg(e ORDER BY k) FROM jsonb_array_elements(o -> 'objectives') WITH ORDINALITY AS t(e, k) WHERE k > nlen
    ), '[]'::jsonb),
    'completedObjectives', (n -> 'completedObjectives') || COALESCE((
      SELECT jsonb_agg(e ORDER BY k) FROM jsonb_array_elements(o -> 'completedObjectives') WITH ORDINALITY AS t(e, k) WHERE k > nlen
    ), '[]'::jsonb)
  );
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS daily_checkins_keep_appended_objectives ON public.daily_checkins;
CREATE TRIGGER daily_checkins_keep_appended_objectives
  BEFORE UPDATE OF mind_state ON public.daily_checkins
  FOR EACH ROW
  WHEN (OLD.mind_state IS DISTINCT FROM NEW.mind_state)
  EXECUTE FUNCTION public.checkin_keep_appended_objectives();

DROP FUNCTION IF EXISTS public.checkin_objective_add(date, text);

CREATE OR REPLACE FUNCTION public.checkin_objective_add(p_date date, p_text text, p_op uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid  uuid := auth.uid();
  v_mind jsonb;
  v_pair jsonb;
  v_text text := btrim(COALESCE(p_text, ''));
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'checkin_objective_add: no authenticated user' USING ERRCODE = '28000'; END IF;
  IF p_date IS NULL OR p_op IS NULL THEN RAISE EXCEPTION 'checkin_objective_add: date and op are required' USING ERRCODE = '22023'; END IF;
  IF v_text = '' THEN RAISE EXCEPTION 'checkin_objective_add: an objective needs words' USING ERRCODE = '22023'; END IF;

  SELECT mind_state INTO v_mind FROM public.daily_checkins
   WHERE user_id = v_uid AND date = p_date FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkin_objective_add: no entry for %', p_date USING ERRCODE = 'CK001'; END IF;
  IF v_mind IS NOT NULL AND jsonb_typeof(v_mind) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'checkin_objective_add: mind_state is a %', jsonb_typeof(v_mind) USING ERRCODE = '22023';
  END IF;
  v_mind := CASE WHEN v_mind IS NULL OR jsonb_typeof(v_mind) = 'null' THEN '{}'::jsonb ELSE v_mind END;

  v_pair := public.checkin_objectives_dense(v_mind);

  -- The same attempt again: it already landed, so say so and change nothing.
  IF (v_mind ->> 'lastObjectiveAdd') = p_op::text THEN
    RETURN v_pair || jsonb_build_object('applied', true);
  END IF;

  v_pair := jsonb_build_object(
    'objectives', (v_pair -> 'objectives') || to_jsonb(v_text),
    'completedObjectives', (v_pair -> 'completedObjectives') || 'false'::jsonb
  );

  UPDATE public.daily_checkins
     SET mind_state = v_mind || v_pair || jsonb_build_object('lastObjectiveAdd', p_op::text), updated_at = now()
   WHERE user_id = v_uid AND date = p_date;

  RETURN v_pair || jsonb_build_object('applied', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.checkin_objective_add(date, text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.checkin_objective_add(date, text, uuid) TO authenticated;
