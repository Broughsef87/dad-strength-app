-- ── Objectives: add one line, tick one line, in the row (Andrew 2026-12-02) ──
-- Andrew: "a little + sign below that can add as many lines as someone wants."
--
-- WHY NOT checkin_patch. A tick and an add each sent BOTH arrays
-- (objectives, completedObjectives) from the tab's own copy. With a fixed list
-- that was safe; once lines can be added, a second tab still holding the old
-- list writes it back and the added line is gone (Codex, PR #118 r1, P1). So
-- these two read the arrays INSIDE the statement, under the row lock, and
-- change only the one line they are about:
--
--   checkin_objective_add(date, text)              appends text, unticked
--   checkin_objective_tick(date, index, text, done) sets flag[index] only if
--                                                   objectives[index] = text
--
-- A tick whose line moved under it (another tab added or the list was rewritten)
-- does not apply; it returns the row as it is and applied = false, so the
-- screen repaints the real list instead of ticking the wrong line.
--
-- Both normalise first: blanks dropped WITH their flags, flags padded/cut to
-- the objectives' length. The card's normalise() does the same, so an index
-- here is the index the card rendered.
--
-- SECURITY INVOKER, row addressed by auth.uid(), never by an argument; RLS on
-- daily_checkins applies. No row: CK001, the same no-entry code checkin_patch
-- callers already read.
--
-- ADDITIVE: two new functions and their grants. No table, column, policy or
-- existing row changes.

CREATE OR REPLACE FUNCTION public.checkin_objectives_dense(mind jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT jsonb_build_object(
    'objectives', COALESCE(jsonb_agg(o ORDER BY i), '[]'::jsonb),
    'completedObjectives', COALESCE(jsonb_agg(d ORDER BY i), '[]'::jsonb)
  )
  FROM (
    SELECT t.i,
           to_jsonb(btrim(t.v #>> '{}')) AS o,
           to_jsonb(COALESCE((mind -> 'completedObjectives' -> (t.i::int - 1)) = 'true'::jsonb, false)) AS d
    FROM jsonb_array_elements(
           CASE WHEN jsonb_typeof(mind -> 'objectives') = 'array' THEN mind -> 'objectives' ELSE '[]'::jsonb END
         ) WITH ORDINALITY AS t(v, i)
    WHERE jsonb_typeof(t.v) = 'string' AND btrim(t.v #>> '{}') <> ''
  ) s
$fn$;

CREATE OR REPLACE FUNCTION public.checkin_objective_add(p_date date, p_text text)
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
  IF p_date IS NULL THEN RAISE EXCEPTION 'checkin_objective_add: date is required' USING ERRCODE = '22023'; END IF;
  IF v_text = '' THEN RAISE EXCEPTION 'checkin_objective_add: an objective needs words' USING ERRCODE = '22023'; END IF;

  SELECT mind_state INTO v_mind FROM public.daily_checkins
   WHERE user_id = v_uid AND date = p_date FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkin_objective_add: no entry for %', p_date USING ERRCODE = 'CK001'; END IF;
  IF v_mind IS NOT NULL AND jsonb_typeof(v_mind) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'checkin_objective_add: mind_state is a %', jsonb_typeof(v_mind) USING ERRCODE = '22023';
  END IF;
  v_mind := CASE WHEN v_mind IS NULL OR jsonb_typeof(v_mind) = 'null' THEN '{}'::jsonb ELSE v_mind END;

  v_pair := public.checkin_objectives_dense(v_mind);
  v_pair := jsonb_build_object(
    'objectives', (v_pair -> 'objectives') || to_jsonb(v_text),
    'completedObjectives', (v_pair -> 'completedObjectives') || 'false'::jsonb
  );

  UPDATE public.daily_checkins
     SET mind_state = v_mind || v_pair, updated_at = now()
   WHERE user_id = v_uid AND date = p_date;

  RETURN v_pair || jsonb_build_object('applied', true);
END;
$fn$;

CREATE OR REPLACE FUNCTION public.checkin_objective_tick(p_date date, p_index int, p_text text, p_done boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid  uuid := auth.uid();
  v_mind jsonb;
  v_pair jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'checkin_objective_tick: no authenticated user' USING ERRCODE = '28000'; END IF;
  IF p_date IS NULL OR p_index IS NULL OR p_done IS NULL THEN
    RAISE EXCEPTION 'checkin_objective_tick: date, index and done are required' USING ERRCODE = '22023';
  END IF;

  SELECT mind_state INTO v_mind FROM public.daily_checkins
   WHERE user_id = v_uid AND date = p_date FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'checkin_objective_tick: no entry for %', p_date USING ERRCODE = 'CK001'; END IF;
  IF v_mind IS NOT NULL AND jsonb_typeof(v_mind) NOT IN ('object', 'null') THEN
    RAISE EXCEPTION 'checkin_objective_tick: mind_state is a %', jsonb_typeof(v_mind) USING ERRCODE = '22023';
  END IF;
  v_mind := CASE WHEN v_mind IS NULL OR jsonb_typeof(v_mind) = 'null' THEN '{}'::jsonb ELSE v_mind END;

  v_pair := public.checkin_objectives_dense(v_mind);

  -- The line the tap was about has to still be that line.
  IF p_index < 0 OR p_index >= jsonb_array_length(v_pair -> 'objectives')
     OR (v_pair -> 'objectives' ->> p_index) IS DISTINCT FROM btrim(COALESCE(p_text, '')) THEN
    RETURN v_pair || jsonb_build_object('applied', false);
  END IF;

  v_pair := jsonb_set(v_pair, ARRAY['completedObjectives', p_index::text], to_jsonb(p_done));

  UPDATE public.daily_checkins
     SET mind_state = v_mind || v_pair, updated_at = now()
   WHERE user_id = v_uid AND date = p_date;

  RETURN v_pair || jsonb_build_object('applied', true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.checkin_objectives_dense(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checkin_objective_add(date, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.checkin_objective_tick(date, int, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.checkin_objectives_dense(jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_objective_add(date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.checkin_objective_tick(date, int, text, boolean) TO authenticated;
