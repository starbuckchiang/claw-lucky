-- Day 3 invoice record. Does not call Giveme and does not change payment_status.
-- invoice_no is written only after a payable order is claimed, and a second
-- success cannot replace it.

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS invoice_no TEXT,
    ADD COLUMN IF NOT EXISTS invoice_error TEXT,
    ADD COLUMN IF NOT EXISTS invoice_retry_status TEXT NOT NULL DEFAULT 'idle',
    ADD COLUMN IF NOT EXISTS invoice_claimed_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.claim_shop_invoice(p_order_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('result', 'not_payable');
    END IF;
    IF v_order.payment_status NOT IN ('paid', 'cod_collected') THEN
        RETURN jsonb_build_object('result', 'not_payable');
    END IF;
    IF v_order.invoice_no IS NOT NULL OR v_order.invoice_status = 'issued' THEN
        RETURN jsonb_build_object('result', 'duplicate');
    END IF;
    IF v_order.invoice_status = 'issuing'
       AND v_order.invoice_claimed_at IS NOT NULL
       AND v_order.invoice_claimed_at > NOW() - INTERVAL '2 minutes' THEN
        RETURN jsonb_build_object('result', 'in_progress');
    END IF;
    UPDATE public.orders
       SET invoice_status = 'issuing',
           invoice_retry_status = 'issuing',
           invoice_claimed_at = NOW(),
           updated_at = NOW()
     WHERE id = p_order_id;
    RETURN jsonb_build_object('result', 'claimed');
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_shop_invoice(p_order_id UUID, p_invoice_no TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_code TEXT;
BEGIN
    v_code := upper(btrim(p_invoice_no));
    IF v_code !~ '^[A-Z0-9]{10}$' THEN
        RETURN jsonb_build_object('result', 'rejected');
    END IF;
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.payment_status NOT IN ('paid', 'cod_collected') THEN
        RETURN jsonb_build_object('result', 'rejected');
    END IF;
    IF v_order.invoice_status = 'issued' OR v_order.invoice_no IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'duplicate');
    END IF;
    IF v_order.invoice_status IS DISTINCT FROM 'issuing' THEN
        RETURN jsonb_build_object('result', 'rejected');
    END IF;
    UPDATE public.orders
       SET invoice_status = 'issued',
           invoice_no = v_code,
           invoice_error = NULL,
           invoice_retry_status = 'settled',
           updated_at = NOW()
     WHERE id = p_order_id;
    RETURN jsonb_build_object('result', 'issued');
END;
$$;

CREATE OR REPLACE FUNCTION public.fail_shop_invoice(p_order_id UUID, p_error TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_error TEXT;
BEGIN
    v_error := left(btrim(COALESCE(p_error, '')), 80);
    IF v_error !~ '^[a-z0-9_-]{1,80}$' THEN
        v_error := 'gateway_rejected';
    END IF;
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.invoice_status = 'issued' OR v_order.invoice_no IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'duplicate');
    END IF;
    UPDATE public.orders
       SET invoice_status = 'failed',
           invoice_error = v_error,
           invoice_retry_status = 'retryable',
           invoice_claimed_at = NULL,
           updated_at = NOW()
     WHERE id = p_order_id;
    RETURN jsonb_build_object('result', 'failed');
END;
$$;

REVOKE ALL ON FUNCTION public.claim_shop_invoice(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_shop_invoice(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fail_shop_invoice(UUID, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.claim_shop_invoice(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION public.complete_shop_invoice(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.fail_shop_invoice(UUID, TEXT) TO service_role;
