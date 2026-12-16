-- FOR-463 (Codex r1 on PR #142): THE MORNING'S BLOCKS ARE SET IN THE ROW.
--
-- The fixed morning (prayer, meditation, gratitude) has no setup step, so the
-- day's first tick is also the write that makes the entry. Through
-- checkin_patch that first write had to send the WHOLE entry, and a second tab
-- that had read "no entry" replaced what the first tab saved (P1). And every
-- tick or gratitude save sent the whole `completed` array, so a stale tab put
-- back flags another tab had changed (P2): checkin_jsonb_set_deep refuses a
-- path through an array, so one flag could not be written alone.
--
-- checkin_morning_set does both in the row, in one statement, under the row
-- lock that INSERT ... ON CONFLICT DO UPDATE takes:
--   * the entry is made only if the row has none for its own day; an entry
--     already there is kept, with its protocol and its flags;
--   * only the flags named in p_flags change ({"0": true} sets block 0);
--   * the gratitude lines change only when p_gratitude is given.
-- It returns the entry as the row now holds it, so the screen paints the row.
--
-- ADDITIVE. Two new functions; nothing existing is changed or dropped. The
-- entry's shape ({date, protocol, completed, gratitude}) is unchanged, so
-- adherence and every reader count it as before.
--
-- SECURITY: SECURITY INVOKER, row addressed by auth.uid(), never an argument,
-- search_path pinned, same grants as checkin_patch. RLS applies to the upsert.
--
-- REVERT:
--   DROP FUNCTION IF EXISTS public.checkin_morning_set(date, jsonb, jsonb, jsonb);
--   DROP FUNCTION IF EXISTS public.checkin_morning_apply(jsonb, text, jsonb, jsonb, jsonb);

CREATE OR REPLACE FUNCTION public.checkin_morning_apply(
  m           jsonb,
  p_day       text,
  p_protocol  jsonb,
  p_flags     jsonb,
  p_gratitude jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_n         int;
  v_completed jsonb;
  k           text;
BEGIN
  -- No entry for this day (or a malformed one): make it, with nothing ticked.
  IF m IS NULL
     OR jsonb_typeof(m) IS DISTINCT FROM 'object'
     OR jsonb_typeof(m -> 'date') IS DISTINCT FROM 'string'
     OR (m ->> 'date') IS DISTINCT FROM p_day
     OR jsonb_typeof(m -> 'protocol') IS DISTINCT FROM 'object'
     OR jsonb_typeof(m #> '{protocol,steps}') IS DISTINCT FROM 'array'
     OR jsonb_array_length(m #> '{protocol,steps}') = 0 THEN
    m := jsonb_build_object(
      'date', p_day,
      'protocol', p_protocol,
      'completed', '[]'::jsonb,
      'gratitude', '["","",""]'::jsonb
    );
  END IF;

  v_n := jsonb_array_length(m #> '{protocol,steps}');

  FOR k IN SELECT jsonb_object_keys(p_flags) LOOP
    IF k::int >= v_n THEN
      RAISE EXCEPTION 'checkin_morning_set: block % is not in this morning', k
        USING ERRCODE = '22023';
    END IF;
  END LOOP;

  -- One boolean per block: the named flags from the call, the rest from the row.
  SELECT jsonb_agg(
           CASE
             WHEN p_flags ? g::text THEN p_flags -> (g::text)
             WHEN jsonb_typeof(m -> 'completed' -> g) = 'boolean' THEN m -> 'completed' -> g
             ELSE 'false'::jsonb
           END
           ORDER BY g)
    INTO v_completed
    FROM generate_series(0, v_n - 1) AS g;

  m := jsonb_set(m, '{completed}', v_completed);
  IF p_gratitude IS NOT NULL THEN
    m := jsonb_set(m, '{gratitude}', p_gratitude);
  END IF;
  RETURN m;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.checkin_morning_set(
  p_date      date,
  p_protocol  jsonb,
  p_flags     jsonb,
  p_gratitude jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid   uuid := auth.uid();
  v_day   text;
  v_entry jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'checkin_morning_set: no authenticated user'
      USING ERRCODE = '28000';
  END IF;

  -- The calendar day, from the date's own fields (as checkin_require_entry).
  IF p_date IS NULL OR NOT isfinite(p_date) OR EXTRACT(year FROM p_date) NOT BETWEEN 1 AND 9999 THEN
    RAISE EXCEPTION 'checkin_morning_set: a real date is required'
      USING ERRCODE = '22023';
  END IF;
  v_day := lpad(EXTRACT(year FROM p_date)::int::text, 4, '0') || '-'
        || lpad(EXTRACT(month FROM p_date)::int::text, 2, '0') || '-'
        || lpad(EXTRACT(day FROM p_date)::int::text, 2, '0');

  IF jsonb_typeof(p_protocol) IS DISTINCT FROM 'object'
     OR jsonb_typeof(p_protocol -> 'steps') IS DISTINCT FROM 'array'
     OR jsonb_array_length(p_protocol -> 'steps') NOT BETWEEN 1 AND 12 THEN
    RAISE EXCEPTION 'checkin_morning_set: the protocol needs 1 to 12 steps'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_typeof(p_flags) IS DISTINCT FROM 'object'
     OR EXISTS (
       SELECT 1 FROM jsonb_each(p_flags) AS f(k, v)
        WHERE f.k !~ '^[0-9]{1,2}$' OR jsonb_typeof(f.v) IS DISTINCT FROM 'boolean'
     ) THEN
    RAISE EXCEPTION 'checkin_morning_set: flags are {"<block index>": true|false}'
      USING ERRCODE = '22023';
  END IF;

  IF p_gratitude IS NOT NULL AND (
       jsonb_typeof(p_gratitude) IS DISTINCT FROM 'array'
       OR jsonb_array_length(p_gratitude) > 3
       OR EXISTS (
         SELECT 1 FROM jsonb_array_elements(p_gratitude) AS e(v)
          WHERE jsonb_typeof(e.v) IS DISTINCT FROM 'string' OR length(e.v #>> '{}') > 500
       )) THEN
    RAISE EXCEPTION 'checkin_morning_set: gratitude is up to 3 lines of text'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.daily_checkins (user_id, date, spirit_state, updated_at)
  VALUES (
    v_uid, p_date,
    jsonb_build_object('morning', public.checkin_morning_apply(NULL, v_day, p_protocol, p_flags, p_gratitude)),
    now()
  )
  ON CONFLICT (user_id, date) DO UPDATE
     SET spirit_state = jsonb_set(
           CASE WHEN jsonb_typeof(daily_checkins.spirit_state) = 'object'
                THEN daily_checkins.spirit_state ELSE '{}'::jsonb END,
           '{morning}',
           public.checkin_morning_apply(daily_checkins.spirit_state -> 'morning', v_day, p_protocol, p_flags, p_gratitude)
         ),
         updated_at = now()
  RETURNING spirit_state -> 'morning' INTO v_entry;

  RETURN v_entry;
END;
$fn$;

REVOKE ALL ON FUNCTION public.checkin_morning_apply(jsonb, text, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.checkin_morning_set(date, jsonb, jsonb, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.checkin_morning_apply(jsonb, text, jsonb, jsonb, jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.checkin_morning_set(date, jsonb, jsonb, jsonb) TO authenticated, service_role;
