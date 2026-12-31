-- Lets the signed-in user ask whether they are an admin, so the shop can
-- show admin entry points. Takes no argument and reveals nothing about
-- other users. Admin actions are still enforced by shop-physical.

CREATE OR REPLACE FUNCTION public.current_user_is_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.app_admins WHERE user_id = auth.uid()::text
    );
$$;

REVOKE ALL ON FUNCTION public.current_user_is_admin() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.current_user_is_admin() TO authenticated;
