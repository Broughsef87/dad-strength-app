-- ── Fuel: have / need on the list itself (FOR-446) ──────────────────────────
-- "Have it" used to be asked on its own step before the list was built. It is
-- now a switch on every row of the built list. This function is its one write.
--
-- p_lines is an array of { key, stocked, qty, stocked_reason?, said?, some? }:
-- how each named line stands now. The amounts are worked out by the solver in
-- the app, as every amount on a list is; this only writes them, and only onto
-- lines the list already holds. A key the list does not hold is ignored.
--   said  what the athlete said about the line: have, need, or some
--   some  how much of it is on hand, when he said some
-- A line that becomes "have" loses its bought tick: it was not bought.
--
-- The same guards as fuel_set_item_checked: the caller's own list, the lock
-- the version writer takes, and FU001 on a list a newer version replaced.
-- SECURITY INVOKER, so row security and the Pro trigger still decide.
-- Additive: one new function, no table, column or row changed. Idempotent.

CREATE OR REPLACE FUNCTION public.fuel_set_item_have(p_list_id uuid, p_lines jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  new_items jsonb;
  v_plan_id uuid;
  v_week_start date;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 OR jsonb_array_length(p_lines) > 50 THEN
    RAISE EXCEPTION 'p_lines must be an array of 1 to 50 lines' USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_lines) AS t(ch)
    WHERE jsonb_typeof(ch) IS DISTINCT FROM 'object'
       OR jsonb_typeof(ch->'key') IS DISTINCT FROM 'string'
       OR jsonb_typeof(ch->'stocked') IS DISTINCT FROM 'boolean'
       OR jsonb_typeof(ch->'qty') IS DISTINCT FROM 'number'
       OR COALESCE(jsonb_typeof(ch->'stocked_reason'), 'null') NOT IN ('string', 'null')
       OR COALESCE(jsonb_typeof(ch->'some'), 'null') NOT IN ('number', 'null')
       OR COALESCE(ch->>'said', 'need') NOT IN ('have', 'need', 'some')
       OR ch->>'qty' LIKE '-%' OR COALESCE(ch->>'some', '0') LIKE '-%'
  ) THEN
    RAISE EXCEPTION 'a line needs a key, stocked and a quantity of zero or more' USING ERRCODE = '22023';
  END IF;

  SELECT l.plan_id, p.week_start INTO v_plan_id, v_week_start
  FROM public.fuel_lists l JOIN public.fuel_plans p ON p.id = l.plan_id
  WHERE l.id = p_list_id AND l.user_id = auth.uid();
  IF v_plan_id IS NULL THEN
    RAISE EXCEPTION 'fuel list % is not yours or does not exist', p_list_id USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(auth.uid()::text || ':' || v_week_start::text));
  IF EXISTS (
    SELECT 1
    FROM public.fuel_plans p
    JOIN public.fuel_plans newer
      ON newer.user_id = p.user_id AND newer.week_start = p.week_start AND newer.version > p.version
    WHERE p.id = v_plan_id
  ) THEN
    RAISE EXCEPTION 'fuel list % is superseded by a newer version of its cycle', p_list_id USING ERRCODE = 'FU001';
  END IF;

  UPDATE public.fuel_lists
  SET items = (
        SELECT COALESCE(
          jsonb_agg(
            CASE WHEN c.ch IS NULL THEN elem
            ELSE (elem - 'stocked_reason' - 'said' - 'some')
              || jsonb_strip_nulls(jsonb_build_object(
                   'stocked', c.ch->'stocked', 'qty', c.ch->'qty',
                   'stocked_reason', c.ch->'stocked_reason', 'said', c.ch->'said', 'some', c.ch->'some'))
              || CASE WHEN (c.ch->>'stocked')::boolean THEN '{"checked": false}'::jsonb ELSE '{}'::jsonb END
            END
            ORDER BY ord
          ), '[]'::jsonb)
        FROM jsonb_array_elements(items) WITH ORDINALITY AS t(elem, ord)
        LEFT JOIN LATERAL (
          SELECT ch FROM jsonb_array_elements(p_lines) AS x(ch) WHERE ch->>'key' = elem->>'key' LIMIT 1
        ) c ON true
      ),
      updated_at = now()
  WHERE id = p_list_id AND user_id = auth.uid()
  RETURNING items INTO new_items;
  IF new_items IS NULL THEN
    RAISE EXCEPTION 'fuel list % is not yours or does not exist', p_list_id USING ERRCODE = '42501';
  END IF;
  RETURN new_items;
END
$$;
REVOKE EXECUTE ON FUNCTION public.fuel_set_item_have(uuid, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fuel_set_item_have(uuid, jsonb) TO authenticated;
