-- Dedicated watch-ad reward. Fixed amounts and a daily cap live in SQL.
-- The browser only sends an idempotency key; identity comes from JWT
-- via wallet-ops. This does not prove the video was watched; it replaces
-- the paused generic adjustBalance path with a capped, idempotent grant.

CREATE TABLE IF NOT EXISTS public.watch_ad_reward_requests (
    idempotency_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    coins_earned INTEGER NOT NULL,
    tickets_earned INTEGER NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_watch_ad_reward_requests_user_created_at
    ON public.watch_ad_reward_requests (user_id, created_at DESC);

ALTER TABLE IF EXISTS public.watch_ad_reward_requests ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS p_watch_ad_reward_requests_select_owner ON public.watch_ad_reward_requests;
DROP POLICY IF EXISTS p_watch_ad_reward_requests_deny_write_authenticated ON public.watch_ad_reward_requests;

CREATE POLICY p_watch_ad_reward_requests_select_owner
    ON public.watch_ad_reward_requests
    FOR SELECT
    TO authenticated
    USING (user_id = public.request_user_key());

CREATE POLICY p_watch_ad_reward_requests_deny_write_authenticated
    ON public.watch_ad_reward_requests
    AS RESTRICTIVE
    FOR ALL
    TO authenticated
    USING (false)
    WITH CHECK (false);

CREATE OR REPLACE FUNCTION public.claim_watch_ad_reward(
    p_user_id TEXT,
    p_idempotency_key TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    c_coins CONSTANT INTEGER := 20;
    c_tickets CONSTANT INTEGER := 1;
    c_daily_limit CONSTANT INTEGER := 3;
    v_cached public.watch_ad_reward_requests;
    v_today_count INTEGER;
    v_remaining INTEGER;
    v_coins INTEGER;
    v_tickets INTEGER;
BEGIN
    IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'claim_watch_ad_reward: user not found';
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'claim_watch_ad_reward: idempotency key is required';
    END IF;

    PERFORM 1 FROM public.users WHERE user_id::text = p_user_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'claim_watch_ad_reward: user % not found', p_user_id;
    END IF;

    SELECT * INTO v_cached
      FROM public.watch_ad_reward_requests
     WHERE idempotency_key = p_idempotency_key
       FOR UPDATE;

    IF FOUND THEN
        IF v_cached.user_id IS DISTINCT FROM p_user_id THEN
            RAISE EXCEPTION 'claim_watch_ad_reward: idempotency key does not belong to this user';
        END IF;
        SELECT COUNT(*) INTO v_today_count
          FROM public.watch_ad_reward_requests
         WHERE user_id = p_user_id
           AND (created_at AT TIME ZONE 'Asia/Taipei')::date
               = (NOW() AT TIME ZONE 'Asia/Taipei')::date;
        SELECT coins, tickets INTO v_coins, v_tickets
          FROM public.users
         WHERE user_id::text = p_user_id;
        RETURN jsonb_build_object(
            'duplicate', true,
            'coins', v_cached.coins_earned,
            'tickets', v_cached.tickets_earned,
            'user_coins', v_coins,
            'user_tickets', v_tickets,
            'remaining', GREATEST(0, c_daily_limit - v_today_count)
        );
    END IF;

    SELECT COUNT(*) INTO v_today_count
      FROM public.watch_ad_reward_requests
     WHERE user_id = p_user_id
       AND (created_at AT TIME ZONE 'Asia/Taipei')::date
           = (NOW() AT TIME ZONE 'Asia/Taipei')::date;

    IF v_today_count >= c_daily_limit THEN
        RAISE EXCEPTION 'claim_watch_ad_reward: daily limit reached';
    END IF;

    PERFORM public.apply_coin_transaction(p_user_id, c_coins, 'watch_ad', NULL);
    PERFORM public.apply_ticket_transaction(p_user_id, c_tickets, 'watch_ad', NULL);

    INSERT INTO public.watch_ad_reward_requests (
        idempotency_key, user_id, coins_earned, tickets_earned
    ) VALUES (
        p_idempotency_key, p_user_id, c_coins, c_tickets
    );

    SELECT coins, tickets INTO v_coins, v_tickets
      FROM public.users
     WHERE user_id::text = p_user_id;

    v_remaining := GREATEST(0, c_daily_limit - (v_today_count + 1));

    RETURN jsonb_build_object(
        'duplicate', false,
        'coins', c_coins,
        'tickets', c_tickets,
        'user_coins', v_coins,
        'user_tickets', v_tickets,
        'remaining', v_remaining
    );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_watch_ad_reward(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_watch_ad_reward(TEXT, TEXT) TO service_role;
