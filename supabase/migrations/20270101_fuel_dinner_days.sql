-- ── Fuel: which day each dinner is on (FOR-441) ─────────────────────────────
-- A plan says which dinners and which week. This adds the day.
--
-- fuel_plans.dinner_days is an array beside meal_ids: entry n of one is the day
-- of entry n of the other, counted from week_start (0 is that Monday, 7 the
-- second Monday of a fortnight). NULL, on every plan there is today, means
-- nobody has moved a dinner: the app spreads them itself (src/lib/fuel/week.ts).
--
-- A dinner stays in its own week, because the second week's fresh food is
-- bought on the second trip. One dinner a day at most.
--
-- The same guards as fuel_set_item_have: the caller's own plan, the lock the
-- version writer takes, and FU001 on a plan a newer version replaced. SECURITY
-- INVOKER, so row security and the Pro trigger still decide.
--
-- Every day is sent at once, so the caller also says what was stored when it
-- read the plan (p_was, NULL when nobody had moved a dinner). If another tab has
-- moved one since, nothing is written and the answer is FU002. Sending the days
-- that are already stored is not a conflict: that is a retry whose first answer
-- was lost.
-- Additive: one nullable column and one new function. No row is written.
-- Idempotent.
--
-- REVERT, exactly:
--   DROP FUNCTION public.fuel_set_dinner_days(uuid, jsonb, jsonb);
--   ALTER TABLE public.fuel_plans DROP COLUMN dinner_days;

ALTER TABLE public.fuel_plans ADD COLUMN IF NOT EXISTS dinner_days jsonb;
COMMENT ON COLUMN public.fuel_plans.dinner_days IS
  'The day each meal_ids entry is cooked, counted from week_start, in the same order. NULL = nobody has moved a dinner (FOR-441).';

CREATE OR REPLACE FUNCTION public.fuel_set_dinner_days(p_plan_id uuid, p_days jsonb, p_was jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_week_start date;
  v_meals jsonb;
  v_stored jsonb;
  v_days jsonb;
BEGIN
  IF p_days IS NULL OR jsonb_typeof(p_days) <> 'array' OR jsonb_array_length(p_days) > 14 OR EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_days) AS t(d) WHERE d::text !~ '^([0-9]|1[0-3])$'
  ) THEN
    RAISE EXCEPTION 'p_days must be an array of days from 0 to 13' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT d) FROM jsonb_array_elements(p_days) AS t(d)) <> jsonb_array_length(p_days) THEN
    RAISE EXCEPTION 'two dinners are on one day' USING ERRCODE = '22023';
  END IF;

  SELECT p.week_start INTO v_week_start FROM public.fuel_plans p WHERE p.id = p_plan_id AND p.user_id = auth.uid();
  IF v_week_start IS NULL THEN
    RAISE EXCEPTION 'fuel plan % is not yours or does not exist', p_plan_id USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext(auth.uid()::text || ':' || v_week_start::text));
  IF EXISTS (
    SELECT 1
    FROM public.fuel_plans p
    JOIN public.fuel_plans newer
      ON newer.user_id = p.user_id AND newer.week_start = p.week_start AND newer.version > p.version
    WHERE p.id = p_plan_id
  ) THEN
    RAISE EXCEPTION 'fuel plan % is superseded by a newer version of its cycle', p_plan_id USING ERRCODE = 'FU001';
  END IF;

  SELECT p.meal_ids, p.dinner_days INTO v_meals, v_stored FROM public.fuel_plans p WHERE p.id = p_plan_id;
  IF jsonb_array_length(v_meals) <> jsonb_array_length(p_days) THEN
    RAISE EXCEPTION 'the plan has % dinners and % days were sent', jsonb_array_length(v_meals), jsonb_array_length(p_days) USING ERRCODE = '22023';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_days) WITH ORDINALITY AS t(d, n)
    WHERE d::text::int / 7 + 1 <> COALESCE((v_meals->(n::int - 1)->>'week')::int, 1)
  ) THEN
    RAISE EXCEPTION 'a dinner stays in its own week' USING ERRCODE = '22023';
  END IF;

  IF v_stored IS DISTINCT FROM NULLIF(p_was, 'null'::jsonb) AND v_stored IS DISTINCT FROM p_days THEN
    RAISE EXCEPTION 'the dinners of plan % were moved since they were read', p_plan_id USING ERRCODE = 'FU002';
  END IF;

  UPDATE public.fuel_plans SET dinner_days = p_days
  WHERE id = p_plan_id AND user_id = auth.uid()
  RETURNING dinner_days INTO v_days;
  IF v_days IS NULL THEN
    RAISE EXCEPTION 'fuel plan % is not yours or does not exist', p_plan_id USING ERRCODE = '42501';
  END IF;
  RETURN v_days;
END
$$;
REVOKE EXECUTE ON FUNCTION public.fuel_set_dinner_days(uuid, jsonb, jsonb) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.fuel_set_dinner_days(uuid, jsonb, jsonb) TO authenticated;
