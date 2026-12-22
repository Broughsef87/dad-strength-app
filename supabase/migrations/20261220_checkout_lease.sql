-- FOR-298: serialize checkout before a Stripe customer or profile exists.
-- Additive only. The service role supplies the authenticated user's id.
CREATE TABLE IF NOT EXISTS public.checkout_leases (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  holder uuid NOT NULL,
  expires_at timestamptz NOT NULL
);

ALTER TABLE public.checkout_leases ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.checkout_leases FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.checkout_leases TO service_role;

CREATE OR REPLACE FUNCTION public.take_checkout_lease(
  p_user_id uuid,
  p_holder uuid,
  p_renew_only boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
DECLARE
  ttl CONSTANT interval := interval '60 seconds';
BEGIN
  -- A request with a snapshot must never reacquire after losing ownership,
  -- even if a newer holder has already finished and removed its row.
  IF p_renew_only THEN
    UPDATE public.checkout_leases
       SET expires_at = clock_timestamp() + ttl
     WHERE user_id = p_user_id AND holder = p_holder
       AND expires_at > clock_timestamp();
  ELSE
    INSERT INTO public.checkout_leases AS lease (user_id, holder, expires_at)
    VALUES (p_user_id, p_holder, clock_timestamp() + ttl)
    ON CONFLICT (user_id) DO UPDATE
       SET holder = EXCLUDED.holder, expires_at = clock_timestamp() + ttl
     WHERE lease.expires_at <= clock_timestamp() OR lease.holder = EXCLUDED.holder;
  END IF;
  RETURN FOUND;
END;
$fn$;

CREATE OR REPLACE FUNCTION public.release_checkout_lease(p_user_id uuid, p_holder uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
AS $fn$
BEGIN
  DELETE FROM public.checkout_leases
   WHERE user_id = p_user_id AND holder = p_holder AND expires_at > clock_timestamp();
  RETURN FOUND;
END;
$fn$;

REVOKE ALL ON FUNCTION public.take_checkout_lease(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.release_checkout_lease(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.take_checkout_lease(uuid, uuid, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.release_checkout_lease(uuid, uuid) TO service_role;
