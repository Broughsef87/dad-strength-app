-- ── Knee score: set one score in the row (FOR-359, Codex PR #121 r1) ──────
--
-- WHY AN RPC. The knee check read user_programs.preferences, changed one key
-- and wrote the WHOLE object back. Two saves close together (Thursday's score
-- in one tab, Friday's in another) each wrote their own copy and the first
-- score was lost, taking its level drop with it (P1). A save from a page
-- opened before a program restart also wrote the old run's preferences over
-- the new run's empty ones (P2).
--
-- set_knee_score merges the one score INSIDE the UPDATE, under the row lock,
-- so a concurrent save is re-read, not overwritten. It applies only to the run
-- the page loaded: p_started_at must equal the active row's started_at, which
-- a restart (build page upsert) changes. No match returns false and writes
-- nothing; the card says "not saved" and the athlete reloads.
--
-- SECURITY INVOKER, row addressed by auth.uid(), never by an argument; RLS on
-- user_programs applies. Scores outside 0-10 or a slot other than thu/fri are
-- refused with KN001.
--
-- ADDITIVE: one new function and its grant. No table, column, policy or
-- existing row changes.

CREATE OR REPLACE FUNCTION public.set_knee_score(
  p_slug text, p_started_at timestamptz, p_week int, p_when text, p_score int
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_n   int;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_when NOT IN ('thu', 'fri') OR p_score IS NULL OR p_score < 0 OR p_score > 10
     OR p_week IS NULL OR p_week < 1 THEN
    RAISE EXCEPTION 'bad knee score' USING ERRCODE = 'KN001';
  END IF;

  UPDATE public.user_programs up
     SET preferences = COALESCE(up.preferences, '{}'::jsonb) || jsonb_build_object(
           'knee_scores',
           (CASE WHEN jsonb_typeof(up.preferences -> 'knee_scores') = 'object'
                 THEN up.preferences -> 'knee_scores' ELSE '{}'::jsonb END)
           || jsonb_build_object(
                p_week::text,
                (CASE WHEN jsonb_typeof(up.preferences -> 'knee_scores' -> p_week::text) = 'object'
                      THEN up.preferences -> 'knee_scores' -> p_week::text ELSE '{}'::jsonb END)
                || jsonb_build_object(p_when, p_score)))
   WHERE up.user_id = v_uid
     AND up.program_slug = p_slug
     AND up.status = 'active'
     AND up.started_at = p_started_at;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n > 0;
END
$fn$;

REVOKE ALL ON FUNCTION public.set_knee_score(text, timestamptz, int, text, int) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_knee_score(text, timestamptz, int, text, int) TO authenticated;
