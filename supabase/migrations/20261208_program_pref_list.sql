-- ── Program preferences: add or remove one list entry in the row (FOR-378) ──
--
-- WHY. Every other writer of user_programs.preferences (deload toggle, ramp
-- restart, fatigue-check dismiss, the deload question, skip a day) changed one
-- key on its own copy of the object and wrote the WHOLE object back. A copy
-- loaded before a knee score was saved erased that score, and with it the
-- sprint ladder's hold or drop (Codex PR #121 r2, P1).
--
-- program_pref_list edits ONE list key INSIDE the UPDATE, under the row lock:
-- it adds p_elem if absent or removes it if present, and leaves every other key
-- exactly as the row holds it. Lists of numbers come back sorted. It applies
-- only to the run the page loaded (p_started_at, a restart changes it); no
-- match returns NULL and writes nothing. Otherwise it returns the new list.
--
-- Keys are a fixed allowlist; anything else is refused with PP001.
-- SECURITY INVOKER, row addressed by auth.uid(); RLS on user_programs applies.
--
-- ADDITIVE: one new function and its grant. No table, column, policy or
-- existing row changes.

CREATE OR REPLACE FUNCTION public.program_pref_list(
  p_slug text, p_started_at timestamptz, p_key text, p_elem jsonb, p_add boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid  uuid := auth.uid();
  v_list jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'not signed in' USING ERRCODE = '42501';
  END IF;
  IF p_key NOT IN ('deload_weeks', 'deload_dismissed', 'deload_checks_dismissed',
                   'jump_ramp_restarts', 'skipped_days')
     OR p_elem IS NULL OR p_add IS NULL THEN
    RAISE EXCEPTION 'bad program preference edit' USING ERRCODE = 'PP001';
  END IF;

  UPDATE public.user_programs up
     SET preferences = COALESCE(up.preferences, '{}'::jsonb) || jsonb_build_object(p_key, (
           WITH cur AS (
             SELECT t.e, t.ord FROM jsonb_array_elements(
               CASE WHEN jsonb_typeof(up.preferences -> p_key) = 'array'
                    THEN up.preferences -> p_key ELSE '[]'::jsonb END) WITH ORDINALITY AS t(e, ord)
             WHERE t.e <> p_elem
             UNION ALL
             SELECT p_elem, 9223372036854775807 WHERE p_add
           )
           SELECT COALESCE(jsonb_agg(e ORDER BY
                    CASE WHEN jsonb_typeof(e) = 'number' THEN (e #>> '{}')::numeric END NULLS LAST, ord),
                  '[]'::jsonb)
           FROM cur))
   WHERE up.user_id = v_uid
     AND up.program_slug = p_slug
     AND up.status = 'active'
     AND up.started_at IS NOT DISTINCT FROM p_started_at
  RETURNING up.preferences -> p_key INTO v_list;
  RETURN v_list;
END
$fn$;

REVOKE ALL ON FUNCTION public.program_pref_list(text, timestamptz, text, jsonb, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.program_pref_list(text, timestamptz, text, jsonb, boolean) TO authenticated;
