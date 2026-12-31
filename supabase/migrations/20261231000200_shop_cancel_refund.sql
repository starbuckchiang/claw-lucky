-- Day 8: member cancellation, refund handling, and scheduled stock release
-- for card-paid, manually shipped orders.
--
-- Lock order everywhere: advisory lock per buyer (when needed), then the
-- orders row, then shop_order_cases, then shop_products by id.

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS cancel_requested_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS cancel_state TEXT;

CREATE INDEX IF NOT EXISTS idx_orders_open_manual_unpaid
    ON public.orders (reserved_until)
 WHERE fulfillment_channel = 'physical_manual' AND payment_status = 'unpaid';

CREATE TABLE IF NOT EXISTS public.shop_order_cases (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('cancel', 'late_payment')),
    status TEXT NOT NULL DEFAULT 'requested'
        CHECK (status IN ('requested', 'rejected', 'refunding', 'refunded')),
    reason TEXT,
    prior_logistics_status TEXT,
    prior_payment_status TEXT,
    review_note TEXT,
    reviewed_by TEXT,
    reviewed_at TIMESTAMPTZ,
    shipment_check TEXT CHECK (shipment_check IN ('not_shipped', 'returned', 'not_recovered')),
    restock BOOLEAN NOT NULL DEFAULT FALSE,
    restocked_at TIMESTAMPTZ,
    paid_amount NUMERIC(10, 2),
    paid_trade_no TEXT,
    refund_result TEXT CHECK (refund_result IN ('pending', 'failed', 'succeeded')),
    refund_amount NUMERIC(10, 2),
    refund_reference TEXT,
    refund_note TEXT,
    refund_recorded_by TEXT,
    refunded_at TIMESTAMPTZ,
    invoice_result TEXT CHECK (invoice_result IN ('pending', 'voided', 'allowance', 'not_issued')),
    invoice_no TEXT,
    invoice_reference TEXT,
    invoice_note TEXT,
    closed_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_shop_order_cases_open
    ON public.shop_order_cases (order_id) WHERE closed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_shop_order_cases_user ON public.shop_order_cases (user_id, created_at DESC);

ALTER TABLE public.shop_order_cases ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.shop_order_cases FROM PUBLIC, anon, authenticated;
GRANT ALL PRIVILEGES ON TABLE public.shop_order_cases TO service_role;

CREATE OR REPLACE FUNCTION public.shop_case_error(p_code TEXT)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = public, pg_temp AS $$
    SELECT jsonb_build_object('ok', false, 'code', p_code);
$$;

CREATE OR REPLACE FUNCTION public.shop_case_caller()
RETURNS TEXT LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT CASE WHEN COALESCE(auth.jwt() ->> 'is_anonymous', 'false') = 'true' THEN NULL
                ELSE auth.uid()::text END;
$$;

-- An issued NewebPay page cannot be revoked. It is safe to close the order
-- only when no page was issued or every issued page has lapsed.
CREATE OR REPLACE FUNCTION public.shop_payment_window_open(p_order public.orders)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT p_order.mpg_expires_at IS NOT NULL AND p_order.mpg_expires_at > NOW();
$$;

CREATE OR REPLACE FUNCTION public.release_shop_physical_stock(p_order_id UUID, p_next_status TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_item RECORD;
    v_next TEXT := p_next_status;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF v_order.payment_status IN ('paid', 'cod_collected', 'refunded') THEN
        RETURN;
    END IF;
    IF v_order.stock_released_at IS NOT NULL THEN
        RETURN;
    END IF;
    IF v_order.fulfillment_channel IS NULL
       OR v_order.fulfillment_channel NOT IN ('physical_cvs', 'physical_manual') THEN
        RETURN;
    END IF;
    IF v_order.cancel_requested_at IS NOT NULL THEN
        v_next := 'cancelled';
    END IF;

    FOR v_item IN
        SELECT product_id, quantity FROM public.order_items
         WHERE order_id = p_order_id ORDER BY product_id::text
    LOOP
        UPDATE public.shop_products
           SET stock = COALESCE(stock, 0) + v_item.quantity,
               updated_at = NOW()
         WHERE id::text = v_item.product_id::text;
    END LOOP;

    UPDATE public.orders
       SET stock_released_at = NOW(),
           payment_status = COALESCE(v_next, payment_status),
           status = COALESCE(v_next, status),
           cancel_state = CASE WHEN cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE cancel_state END,
           updated_at = NOW()
     WHERE id = p_order_id;
END;
$$;

-- Shared by member cancellation, the scheduler, and checkout.
-- Returns 'cancelled', 'expired', 'cancel_pending', or 'open'.
CREATE OR REPLACE FUNCTION public.close_shop_unpaid_order(p_order_id UUID, p_cancel BOOLEAN)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_cancel BOOLEAN;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.fulfillment_channel IS DISTINCT FROM 'physical_manual'
       OR v_order.payment_status IS DISTINCT FROM 'unpaid' OR v_order.stock_released_at IS NOT NULL THEN
        RETURN COALESCE(v_order.payment_status, 'missing');
    END IF;
    v_cancel := p_cancel OR v_order.cancel_requested_at IS NOT NULL;
    IF NOT v_cancel AND (v_order.reserved_until IS NULL OR v_order.reserved_until >= NOW()) THEN
        RETURN 'open';
    END IF;
    IF p_cancel AND v_order.cancel_requested_at IS NULL THEN
        UPDATE public.orders
           SET cancel_requested_at = NOW(), cancel_state = 'cancel_pending', updated_at = NOW()
         WHERE id = p_order_id;
    END IF;
    IF public.shop_payment_window_open(v_order) THEN
        RETURN CASE WHEN v_cancel THEN 'cancel_pending' ELSE 'open' END;
    END IF;
    PERFORM public.release_shop_physical_stock(p_order_id, CASE WHEN v_cancel THEN 'cancelled' ELSE 'expired' END);
    RETURN CASE WHEN v_cancel THEN 'cancelled' ELSE 'expired' END;
END;
$$;

CREATE OR REPLACE FUNCTION public.sweep_shop_unpaid_orders()
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_id UUID;
    v_closed INTEGER := 0;
BEGIN
    FOR v_id IN
        SELECT id FROM public.orders
         WHERE fulfillment_channel = 'physical_manual'
           AND payment_status = 'unpaid'
           AND stock_released_at IS NULL
           AND (cancel_requested_at IS NOT NULL OR reserved_until < NOW())
           AND (mpg_expires_at IS NULL OR mpg_expires_at <= NOW())
         ORDER BY reserved_until
         LIMIT 200
           FOR UPDATE SKIP LOCKED
    LOOP
        IF public.close_shop_unpaid_order(v_id, FALSE) IN ('cancelled', 'expired') THEN
            v_closed := v_closed + 1;
        END IF;
    END LOOP;
    RETURN v_closed;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_my_unpaid_shop_order(p_order_id UUID)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user TEXT := public.shop_case_caller();
    v_order public.orders;
    v_result TEXT;
BEGIN
    IF v_user IS NULL THEN
        RETURN public.shop_case_error('LOGIN_REQUIRED');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtext('shop-physical-' || v_user));
    SELECT * INTO v_order FROM public.orders
     WHERE id = p_order_id AND user_id::text = v_user AND fulfillment_channel = 'physical_manual'
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN public.shop_case_error('NOT_FOUND');
    END IF;
    IF v_order.payment_status IN ('cancelled', 'expired', 'failed') THEN
        RETURN jsonb_build_object('ok', true, 'state', v_order.payment_status, 'duplicate', true);
    END IF;
    IF v_order.payment_status IS DISTINCT FROM 'unpaid' THEN
        RETURN public.shop_case_error('ALREADY_PAID');
    END IF;
    v_result := public.close_shop_unpaid_order(p_order_id, TRUE);
    RETURN jsonb_build_object(
        'ok', true,
        'state', v_result,
        'duplicate', v_order.cancel_requested_at IS NOT NULL,
        'closes_after', CASE WHEN v_result = 'cancel_pending' THEN v_order.mpg_expires_at END
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.open_shop_mpg_window(p_user_id TEXT, p_merchant_trade_no TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_limit INTEGER;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtext('shop-physical-' || p_user_id));
    SELECT * INTO v_order FROM public.orders
     WHERE merchant_trade_no = p_merchant_trade_no AND user_id::text = p_user_id
       FOR UPDATE;
    IF NOT FOUND OR v_order.payment_status IS DISTINCT FROM 'unpaid'
       OR v_order.stock_released_at IS NOT NULL OR v_order.reserved_until IS NULL
       OR v_order.cancel_requested_at IS NOT NULL THEN
        RETURN 0;
    END IF;
    v_limit := LEAST(900, floor(extract(epoch FROM (v_order.reserved_until - NOW())))::integer);
    IF v_limit < 60 THEN
        RETURN 0;
    END IF;
    -- Three extra minutes cover 3-D Secure and notify delivery.
    UPDATE public.orders
       SET mpg_expires_at = GREATEST(COALESCE(mpg_expires_at, NOW()), NOW() + make_interval(secs => v_limit + 180))
     WHERE id = v_order.id;
    RETURN v_limit;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_shop_manual_card_checkout(
    p_user_id TEXT,
    p_idempotency_key TEXT,
    p_recipient_name TEXT,
    p_recipient_phone TEXT,
    p_recipient_email TEXT,
    p_recipient_address TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_cached public.shop_physical_checkout_requests;
    v_order public.orders;
    v_cart_row RECORD;
    v_product RECORD;
    v_total_amount NUMERIC := 0;
    v_shipping_fee NUMERIC := 60;
    v_total_items INTEGER := 0;
    v_items jsonb := '[]'::jsonb;
    v_unit_price NUMERIC;
    v_subtotal NUMERIC;
    v_has_cart BOOLEAN;
    v_trade_no TEXT;
    v_address TEXT;
    v_has_cached BOOLEAN;
    v_cart_sig TEXT;
    v_order_sig TEXT;
    v_same BOOLEAN;
BEGIN
    IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: user is required';
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' OR char_length(p_idempotency_key) > 100 THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key is required';
    END IF;
    IF p_recipient_name IS NULL OR char_length(btrim(p_recipient_name)) < 1 OR char_length(btrim(p_recipient_name)) > 20 THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient name is invalid';
    END IF;
    IF p_recipient_phone IS NULL OR p_recipient_phone !~ '^09[0-9]{8}$' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient phone is invalid';
    END IF;
    IF p_recipient_email IS NULL OR char_length(p_recipient_email) > 50
       OR p_recipient_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient email is invalid';
    END IF;
    v_address := btrim(p_recipient_address);
    IF v_address IS NULL OR char_length(v_address) < 8 OR char_length(v_address) > 120 THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient address is invalid';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('shop-physical-' || p_user_id));

    PERFORM public.sweep_shop_unpaid_orders();
    PERFORM public.release_shop_physical_stock(id, 'expired')
      FROM public.orders
     WHERE fulfillment_channel = 'physical_cvs'
       AND payment_status = 'unpaid'
       AND stock_released_at IS NULL
       AND reserved_until < NOW();

    -- A cancellation waiting on a live payment page blocks a second payment.
    IF EXISTS (
        SELECT 1 FROM public.orders
         WHERE user_id::text = p_user_id
           AND fulfillment_channel = 'physical_manual'
           AND payment_status = 'unpaid'
           AND cancel_requested_at IS NOT NULL
    ) THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: payment in progress';
    END IF;

    SELECT * INTO v_cached
      FROM public.shop_physical_checkout_requests
     WHERE idempotency_key = p_idempotency_key
       FOR UPDATE;
    v_has_cached := FOUND;
    IF v_has_cached THEN
        IF v_cached.user_id <> p_user_id THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key does not belong to this user';
        END IF;
        SELECT * INTO v_order FROM public.orders WHERE id::text = v_cached.order_id FOR UPDATE;
        IF v_order.fulfillment_channel IS DISTINCT FROM 'physical_manual' THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key is stale';
        END IF;
        IF v_order.payment_status = 'paid' THEN
            RETURN jsonb_build_object(
                'order_id', v_order.id,
                'order_no', v_order.order_no,
                'merchant_trade_no', v_order.merchant_trade_no,
                'total_amount', v_order.total_amount,
                'shipping_fee', v_order.shipping_fee,
                'payment_status', v_order.payment_status,
                'payment_path', 'card_manual',
                'reused', true
            );
        END IF;
        IF v_order.payment_status IS DISTINCT FROM 'unpaid' OR v_order.stock_released_at IS NOT NULL THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key is stale';
        END IF;
    ELSE
        SELECT * INTO v_order
          FROM public.orders
         WHERE user_id::text = p_user_id
           AND fulfillment_channel = 'physical_manual'
           AND payment_status = 'unpaid'
           AND stock_released_at IS NULL
           AND reserved_until >= NOW()
         ORDER BY created_at DESC
         LIMIT 1
         FOR UPDATE;
    END IF;

    IF v_order.id IS NOT NULL THEN
        SELECT string_agg(c.product_id::text || ':' || c.quantity || ':' || trunc(COALESCE(p.price, -1))::text, ',' ORDER BY c.product_id::text)
          INTO v_cart_sig
          FROM public.shop_cart c
          LEFT JOIN public.shop_products p ON p.id::text = c.product_id::text AND p.enabled IS TRUE
         WHERE c.user_id::text = p_user_id;
        SELECT string_agg(i.product_id::text || ':' || i.quantity || ':' || trunc(i.price)::text, ',' ORDER BY i.product_id::text)
          INTO v_order_sig
          FROM public.order_items i
         WHERE i.order_id = v_order.id;

        v_same := v_cart_sig IS NOT NULL
            AND v_cart_sig IS NOT DISTINCT FROM v_order_sig
            AND v_order.recipient_name IS NOT DISTINCT FROM btrim(p_recipient_name)
            AND v_order.recipient_phone IS NOT DISTINCT FROM p_recipient_phone
            AND v_order.recipient_email IS NOT DISTINCT FROM p_recipient_email
            AND v_order.recipient_address IS NOT DISTINCT FROM v_address;

        IF v_same THEN
            IF NOT v_has_cached THEN
                INSERT INTO public.shop_physical_checkout_requests (idempotency_key, user_id, order_id)
                VALUES (p_idempotency_key, p_user_id, v_order.id::text);
            END IF;
            RETURN jsonb_build_object(
                'order_id', v_order.id,
                'order_no', v_order.order_no,
                'merchant_trade_no', v_order.merchant_trade_no,
                'total_amount', v_order.total_amount,
                'shipping_fee', v_order.shipping_fee,
                'payment_status', v_order.payment_status,
                'payment_path', 'card_manual',
                'reused', true
            );
        END IF;

        -- An issued payment page cannot be revoked, so do not open a second one.
        IF v_order.mpg_expires_at IS NOT NULL AND v_order.mpg_expires_at > NOW() THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: payment in progress';
        END IF;
        -- The buyer changed the cart or recipient. Retire the old order so
        -- the new one reflects what was just submitted.
        PERFORM public.release_shop_physical_stock(v_order.id, 'cancelled');
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.shop_cart WHERE user_id::text = p_user_id FOR UPDATE)
      INTO v_has_cart;
    IF NOT v_has_cart THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: cart is empty';
    END IF;

    FOR v_cart_row IN
        SELECT * FROM public.shop_cart WHERE user_id::text = p_user_id ORDER BY product_id::text ASC
    LOOP
        SELECT id, name, price, stock, enabled, image INTO v_product
          FROM public.shop_products
         WHERE id::text = v_cart_row.product_id::text
           FOR UPDATE;
        IF NOT FOUND OR v_product.enabled IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: product % not found or not enabled', v_cart_row.product_id;
        END IF;
        IF v_cart_row.quantity IS NULL OR v_cart_row.quantity < 1 THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: quantity is invalid';
        END IF;
        IF COALESCE(v_product.stock, 0) < v_cart_row.quantity THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: insufficient stock for product %', v_cart_row.product_id;
        END IF;
        IF v_product.price IS NULL OR v_product.price < 0 OR v_product.price <> trunc(v_product.price) THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: price is not an integer amount';
        END IF;
        v_unit_price := v_product.price;
        v_subtotal := v_unit_price * v_cart_row.quantity;
        v_total_amount := v_total_amount + v_subtotal;
        v_total_items := v_total_items + v_cart_row.quantity;
        v_items := v_items || jsonb_build_object(
            'product_id', v_product.id,
            'product_name', v_product.name,
            'product_image', v_product.image,
            'price', v_unit_price,
            'quantity', v_cart_row.quantity,
            'subtotal', v_subtotal
        );
        UPDATE public.shop_products
           SET stock = stock - v_cart_row.quantity, updated_at = NOW()
         WHERE id::text = v_product.id::text;
    END LOOP;

    IF v_total_amount < 1 OR v_total_amount + v_shipping_fee > 20000 THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: amount is outside the checkout limit';
    END IF;
    v_total_amount := v_total_amount + v_shipping_fee;

    v_trade_no := 'SP' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);

    INSERT INTO public.orders (
        user_id, total_amount, total_items, status, payment_provider, payment_method,
        payment_status, merchant_trade_no, fulfillment_channel, logistics_status,
        ship_type, shipping_fee, recipient_name, recipient_phone, recipient_email, recipient_address,
        reserved_until, invoice_status, created_at, updated_at
    ) VALUES (
        p_user_id, v_total_amount, v_total_items, 'awaiting_payment', 'newebpay_mpg',
        'CREDIT', 'unpaid', v_trade_no, 'physical_manual', '待付款，付款後人工出貨',
        'manual', v_shipping_fee, btrim(p_recipient_name), p_recipient_phone, p_recipient_email, v_address,
        NOW() + INTERVAL '30 minutes', 'pending_day3', NOW(), NOW()
    ) RETURNING * INTO v_order;

    INSERT INTO public.order_items (order_id, product_id, product_name, product_image, price, quantity, subtotal, created_at)
    SELECT v_order.id, (elem->>'product_id')::uuid, elem->>'product_name', elem->>'product_image',
           (elem->>'price')::numeric, (elem->>'quantity')::integer, (elem->>'subtotal')::numeric, NOW()
      FROM jsonb_array_elements(v_items) elem;

    INSERT INTO public.shop_physical_checkout_requests (idempotency_key, user_id, order_id)
    VALUES (p_idempotency_key, p_user_id, v_order.id::text)
    ON CONFLICT (idempotency_key) DO UPDATE SET order_id = EXCLUDED.order_id, created_at = NOW()
     WHERE public.shop_physical_checkout_requests.user_id = EXCLUDED.user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key does not belong to this user';
    END IF;

    RETURN jsonb_build_object(
        'order_id', v_order.id,
        'order_no', v_order.order_no,
        'merchant_trade_no', v_order.merchant_trade_no,
        'total_amount', v_order.total_amount,
        'shipping_fee', v_order.shipping_fee,
        'payment_status', v_order.payment_status,
        'payment_path', 'card_manual',
        'reused', false
    );
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_shop_mpg_notify(
    p_merchant_trade_no TEXT,
    p_charge_key TEXT,
    p_hint TEXT,
    p_amount INTEGER,
    p_trade_no TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_inserted INTEGER;
    v_item RECORD;
    v_stock INTEGER;
    v_short BOOLEAN := FALSE;
    v_label TEXT;
BEGIN
    SELECT * INTO v_order
      FROM public.orders
     WHERE merchant_trade_no = p_merchant_trade_no
       FOR UPDATE;
    IF NOT FOUND OR v_order.fulfillment_channel IS NULL
       OR v_order.fulfillment_channel NOT IN ('physical_cvs', 'physical_manual') THEN
        RAISE EXCEPTION 'apply_shop_mpg_notify: order not found';
    END IF;

    INSERT INTO public.shop_physical_events (charge_key, order_id, kind)
    VALUES (p_charge_key, v_order.id, p_hint)
    ON CONFLICT (charge_key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 OR v_order.payment_status IN ('paid', 'cod_collected', 'refunded') THEN
        RETURN jsonb_build_object('duplicate', true, 'payment_status', v_order.payment_status, 'order_id', v_order.id);
    END IF;

    IF p_hint = 'success' THEN
        IF p_amount IS DISTINCT FROM trunc(v_order.total_amount)::integer THEN
            RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'rejected', 'amount');
        END IF;

        -- Money arrived for an order that was closed or is being cancelled.
        -- Keep the payment record, free any held stock, and hand it to an operator.
        IF v_order.fulfillment_channel = 'physical_manual'
           AND (v_order.stock_released_at IS NOT NULL OR v_order.cancel_requested_at IS NOT NULL) THEN
            PERFORM public.release_shop_physical_stock(v_order.id, 'cancelled');
            INSERT INTO public.shop_order_cases (
                order_id, user_id, kind, reason, prior_logistics_status, prior_payment_status,
                paid_amount, paid_trade_no
            ) VALUES (
                v_order.id, v_order.user_id::text, 'late_payment', '訂單取消或結案後收到付款',
                v_order.logistics_status,
                CASE WHEN v_order.cancel_requested_at IS NOT NULL THEN 'cancelled' ELSE v_order.payment_status END,
                p_amount, p_trade_no
            );
            UPDATE public.orders
               SET payment_status = 'paid',
                   status = 'payment_review',
                   provider_trade_no = p_trade_no,
                   paid_at = NOW(),
                   cancel_state = 'reconciling',
                   logistics_status = '已收款／待人工對帳',
                   invoice_status = 'held',
                   updated_at = NOW()
             WHERE id = v_order.id;
            RETURN jsonb_build_object('duplicate', false, 'payment_status', 'paid', 'order_id', v_order.id, 'reconcile', true);
        END IF;

        -- Convenience-store orders keep their earlier behavior.
        IF v_order.stock_released_at IS NOT NULL THEN
            FOR v_item IN
                SELECT product_id, quantity FROM public.order_items
                 WHERE order_id = v_order.id ORDER BY product_id::text
            LOOP
                SELECT COALESCE(stock, 0) INTO v_stock
                  FROM public.shop_products
                 WHERE id::text = v_item.product_id::text
                   FOR UPDATE;
                IF NOT FOUND OR v_stock < v_item.quantity THEN
                    v_short := TRUE;
                END IF;
                UPDATE public.shop_products
                   SET stock = GREATEST(COALESCE(stock, 0) - v_item.quantity, 0),
                       updated_at = NOW()
                 WHERE id::text = v_item.product_id::text;
            END LOOP;
        END IF;

        v_label := CASE
            WHEN v_order.fulfillment_channel = 'physical_cvs' THEN '已收款，待建立寄件'
            ELSE '已付款／待人工出貨'
        END;

        UPDATE public.orders
           SET payment_status = 'paid',
               status = 'paid_awaiting_shipment',
               provider_trade_no = p_trade_no,
               paid_at = NOW(),
               stock_released_at = NULL,
               logistics_status = v_label,
               updated_at = NOW()
         WHERE id = v_order.id;
        PERFORM public.consume_shop_cart_for_paid_order(v_order.id);
        RETURN jsonb_build_object('duplicate', false, 'payment_status', 'paid', 'order_id', v_order.id);
    END IF;

    IF p_hint IN ('failed', 'cancelled') THEN
        PERFORM public.release_shop_physical_stock(v_order.id, p_hint);
        SELECT * INTO v_order FROM public.orders WHERE id = v_order.id;
        RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'order_id', v_order.id);
    END IF;

    RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'rejected', p_hint, 'order_id', v_order.id);
END;
$$;

CREATE OR REPLACE FUNCTION public.shop_case_blocks_order(p_order_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = public, pg_temp AS $$
    SELECT EXISTS (
        SELECT 1 FROM public.shop_order_cases
         WHERE order_id = p_order_id AND status IN ('requested', 'refunding', 'refunded')
    );
$$;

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
    IF v_order.invoice_retry_status = 'manual_review' OR v_order.invoice_status = 'review' THEN
        RETURN jsonb_build_object('result', 'manual_review');
    END IF;
    IF v_order.invoice_no IS NOT NULL OR v_order.invoice_status = 'issued' THEN
        RETURN jsonb_build_object('result', 'duplicate');
    END IF;
    IF v_order.invoice_status = 'issuing' THEN
        IF v_order.invoice_claimed_at IS NOT NULL
           AND v_order.invoice_claimed_at > NOW() - INTERVAL '2 minutes' THEN
            RETURN jsonb_build_object('result', 'in_progress');
        END IF;
        UPDATE public.orders
           SET invoice_status = 'review',
               invoice_error = 'outcome_unknown',
               invoice_retry_status = 'manual_review',
               updated_at = NOW()
         WHERE id = p_order_id;
        RETURN jsonb_build_object('result', 'manual_review');
    END IF;
    IF public.shop_case_blocks_order(p_order_id) THEN
        RETURN jsonb_build_object('result', 'not_payable');
    END IF;
    UPDATE public.orders
       SET invoice_status = 'issuing',
           invoice_retry_status = 'issuing',
           invoice_claimed_at = NOW(),
           invoice_attempted_at = NOW(),
           updated_at = NOW()
     WHERE id = p_order_id;
    RETURN jsonb_build_object('result', 'claimed');
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_ship_shop_manual(
    p_admin_user_id TEXT,
    p_order_id UUID,
    p_carrier TEXT,
    p_tracking_no TEXT,
    p_status TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
BEGIN
    IF public.is_admin_user(p_admin_user_id) IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: not an admin';
    END IF;
    IF p_status IS NULL OR p_status NOT IN ('已付款／待人工出貨', '已出貨') THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: status is invalid';
    END IF;
    IF p_carrier IS NULL OR char_length(btrim(p_carrier)) < 1 OR char_length(btrim(p_carrier)) > 20 THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: carrier is invalid';
    END IF;
    IF p_tracking_no IS NULL OR btrim(p_tracking_no) !~ '^[A-Za-z0-9-]{4,40}$' THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: tracking number is invalid';
    END IF;
    -- Same row lock as cancellation, so only one of the two can win.
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND OR v_order.fulfillment_channel IS DISTINCT FROM 'physical_manual'
       OR v_order.payment_status IS DISTINCT FROM 'paid'
       OR public.shop_case_blocks_order(p_order_id) THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: shippable paid manual order not found';
    END IF;
    UPDATE public.orders
       SET shipping_carrier = btrim(p_carrier),
           logistics_no = btrim(p_tracking_no),
           logistics_status = p_status,
           updated_at = NOW()
     WHERE id = p_order_id;
    INSERT INTO public.admin_audit_log (admin_user_id, action, target_table, target_id, detail)
    VALUES (p_admin_user_id, 'shop_manual_ship', 'orders', p_order_id::text,
            jsonb_build_object('carrier', btrim(p_carrier), 'tracking_no', btrim(p_tracking_no), 'status', p_status));
    RETURN jsonb_build_object('ok', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.request_my_shop_cancellation(p_order_id UUID, p_reason TEXT)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_user TEXT := public.shop_case_caller();
    v_order public.orders;
    v_case public.shop_order_cases;
    v_reason TEXT := btrim(COALESCE(p_reason, ''));
BEGIN
    IF v_user IS NULL THEN
        RETURN public.shop_case_error('LOGIN_REQUIRED');
    END IF;
    SELECT * INTO v_order FROM public.orders
     WHERE id = p_order_id AND user_id::text = v_user AND fulfillment_channel = 'physical_manual'
       FOR UPDATE;
    IF NOT FOUND THEN
        RETURN public.shop_case_error('NOT_FOUND');
    END IF;
    SELECT * INTO v_case FROM public.shop_order_cases
     WHERE order_id = p_order_id ORDER BY created_at DESC LIMIT 1;
    IF FOUND THEN
        IF v_case.status = 'rejected' THEN
            RETURN public.shop_case_error('ALREADY_REVIEWED');
        END IF;
        RETURN jsonb_build_object('ok', true, 'case_id', v_case.id, 'state', v_order.cancel_state, 'duplicate', true);
    END IF;
    IF v_order.payment_status IS DISTINCT FROM 'paid' THEN
        RETURN public.shop_case_error('NOT_PAID');
    END IF;
    IF v_order.logistics_status = '已出貨' THEN
        RETURN public.shop_case_error('ALREADY_SHIPPED');
    END IF;
    IF char_length(v_reason) < 1 OR char_length(v_reason) > 200 THEN
        RETURN public.shop_case_error('REASON_REQUIRED');
    END IF;

    INSERT INTO public.shop_order_cases (
        order_id, user_id, kind, reason, prior_logistics_status, prior_payment_status, paid_amount, paid_trade_no
    ) VALUES (
        v_order.id, v_user, 'cancel', v_reason, v_order.logistics_status, v_order.payment_status,
        v_order.total_amount, v_order.provider_trade_no
    ) RETURNING * INTO v_case;
    UPDATE public.orders
       SET cancel_state = 'requested', logistics_status = '取消審核中', updated_at = NOW()
     WHERE id = p_order_id;
    RETURN jsonb_build_object('ok', true, 'case_id', v_case.id, 'state', 'requested', 'duplicate', false);
END;
$$;

CREATE OR REPLACE FUNCTION public.list_my_shop_cases()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT COALESCE(jsonb_agg(jsonb_build_object(
        'order_id', c.order_id,
        'kind', c.kind,
        'status', c.status,
        'reason', c.reason,
        'review_note', c.review_note,
        'created_at', c.created_at,
        'reviewed_at', c.reviewed_at,
        'refund_amount', CASE WHEN c.status = 'refunded' THEN c.refund_amount END,
        'refunded_at', c.refunded_at,
        'invoice_result', c.invoice_result
    ) ORDER BY c.created_at DESC), '[]'::jsonb)
      FROM public.shop_order_cases c
     WHERE c.user_id = public.shop_case_caller();
$$;

CREATE OR REPLACE FUNCTION public.admin_list_shop_cases()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin TEXT := public.shop_case_caller();
BEGIN
    IF v_admin IS NULL OR public.is_admin_user(v_admin) IS DISTINCT FROM TRUE THEN
        RETURN public.shop_case_error('NOT_ADMIN');
    END IF;
    RETURN jsonb_build_object('ok', true, 'cases', COALESCE((
        SELECT jsonb_agg(to_jsonb(c) || jsonb_build_object(
            'order_no', o.order_no,
            'merchant_trade_no', o.merchant_trade_no,
            'total_amount', o.total_amount,
            'paid_at', o.paid_at,
            'recipient_name', o.recipient_name,
            'recipient_phone', o.recipient_phone,
            'logistics_status', o.logistics_status,
            'shipping_carrier', o.shipping_carrier,
            'logistics_no', o.logistics_no,
            'order_invoice_no', o.invoice_no,
            'order_invoice_status', o.invoice_status,
            'stock_held', o.stock_released_at IS NULL AND c.prior_logistics_status IS DISTINCT FROM '已付款／待確認庫存',
            'items', (SELECT COALESCE(jsonb_agg(jsonb_build_object('name', i.product_name, 'quantity', i.quantity)), '[]'::jsonb)
                        FROM public.order_items i WHERE i.order_id = o.id)
        ) ORDER BY (c.closed_at IS NOT NULL), CASE WHEN c.closed_at IS NULL THEN c.created_at END ASC, c.closed_at DESC)
          FROM (
            (SELECT * FROM public.shop_order_cases WHERE closed_at IS NULL)
            UNION ALL
            (SELECT * FROM public.shop_order_cases WHERE closed_at IS NOT NULL ORDER BY closed_at DESC LIMIT 20)
          ) c
          JOIN public.orders o ON o.id = c.order_id
    ), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_handle_shop_case(p_case_id UUID, p_action TEXT, p_data jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_admin TEXT := public.shop_case_caller();
    v_data jsonb := COALESCE(p_data, '{}'::jsonb);
    v_order_id UUID;
    v_order public.orders;
    v_case public.shop_order_cases;
    v_item RECORD;
    v_note TEXT := NULLIF(btrim(COALESCE(v_data ->> 'note', '')), '');
    v_ref TEXT := NULLIF(btrim(COALESCE(v_data ->> 'reference', '')), '');
    v_result TEXT := v_data ->> 'result';
    v_check TEXT := v_data ->> 'shipment_check';
    v_restock BOOLEAN := COALESCE(v_data ->> 'restock', '') = 'true';
    v_amount NUMERIC;
    v_invoice TEXT := NULLIF(upper(btrim(COALESCE(v_data ->> 'invoice_no', ''))), '');
BEGIN
    IF v_admin IS NULL OR public.is_admin_user(v_admin) IS DISTINCT FROM TRUE THEN
        RETURN public.shop_case_error('NOT_ADMIN');
    END IF;
    IF char_length(v_note) > 300 OR char_length(v_ref) > 100 THEN
        RETURN public.shop_case_error('TEXT_TOO_LONG');
    END IF;
    SELECT order_id INTO v_order_id FROM public.shop_order_cases WHERE id = p_case_id;
    IF NOT FOUND THEN
        RETURN public.shop_case_error('NOT_FOUND');
    END IF;
    SELECT * INTO v_order FROM public.orders WHERE id = v_order_id FOR UPDATE;
    SELECT * INTO v_case FROM public.shop_order_cases WHERE id = p_case_id FOR UPDATE;

    IF p_action = 'reject' THEN
        IF v_case.status = 'rejected' THEN
            RETURN jsonb_build_object('ok', true, 'status', 'rejected', 'duplicate', true);
        END IF;
        IF v_case.status <> 'requested' OR v_case.kind <> 'cancel' THEN
            RETURN public.shop_case_error('INVALID_STATE');
        END IF;
        IF v_note IS NULL THEN
            RETURN public.shop_case_error('NOTE_REQUIRED');
        END IF;
        UPDATE public.shop_order_cases
           SET status = 'rejected', review_note = v_note, reviewed_by = v_admin, reviewed_at = NOW(), closed_at = NOW()
         WHERE id = p_case_id;
        UPDATE public.orders
           SET cancel_state = 'rejected',
               logistics_status = COALESCE(v_case.prior_logistics_status, '已付款／待人工出貨'),
               updated_at = NOW()
         WHERE id = v_order_id;

    ELSIF p_action = 'approve' THEN
        IF v_case.status IN ('refunding', 'refunded') THEN
            RETURN jsonb_build_object('ok', true, 'status', v_case.status, 'duplicate', true);
        END IF;
        IF v_case.status <> 'requested' OR v_order.payment_status IS DISTINCT FROM 'paid' THEN
            RETURN public.shop_case_error('INVALID_STATE');
        END IF;
        IF v_check IS NULL OR v_check NOT IN ('not_shipped', 'returned', 'not_recovered') THEN
            RETURN public.shop_case_error('SHIPMENT_CHECK_REQUIRED');
        END IF;
        IF v_restock AND (v_check = 'not_recovered' OR v_order.stock_released_at IS NOT NULL
                          OR v_case.prior_logistics_status = '已付款／待確認庫存') THEN
            RETURN public.shop_case_error('RESTOCK_NOT_ALLOWED');
        END IF;
        UPDATE public.shop_order_cases
           SET status = 'refunding', review_note = v_note, reviewed_by = v_admin, reviewed_at = NOW(),
               shipment_check = v_check, restock = v_restock, invoice_result = 'pending',
               invoice_note = '等待管理員到 Giveme 後台核對'
         WHERE id = p_case_id;
        UPDATE public.orders
           SET cancel_state = 'refunding', logistics_status = '已取消出貨', updated_at = NOW()
         WHERE id = v_order_id;

    ELSIF p_action IN ('refund', 'invoice') THEN
        IF p_action = 'refund' AND v_case.status = 'refunded' THEN
            RETURN jsonb_build_object('ok', true, 'status', 'refunded', 'duplicate', true);
        END IF;
        IF v_case.status NOT IN ('refunding', 'refunded') OR v_case.closed_at IS NOT NULL THEN
            RETURN public.shop_case_error('INVALID_STATE');
        END IF;
        -- Do not settle while an invoice may still be issued.
        IF v_order.invoice_status = 'issuing' THEN
            IF v_order.invoice_claimed_at > NOW() - INTERVAL '2 minutes' THEN
                RETURN public.shop_case_error('INVOICE_IN_PROGRESS');
            END IF;
            UPDATE public.orders
               SET invoice_status = 'review', invoice_error = 'outcome_unknown',
                   invoice_retry_status = 'manual_review', updated_at = NOW()
             WHERE id = v_order_id
            RETURNING * INTO v_order;
        END IF;

        IF p_action = 'refund' THEN
            IF v_result IS NULL OR v_result NOT IN ('pending', 'failed', 'succeeded') THEN
                RETURN public.shop_case_error('RESULT_REQUIRED');
            END IF;
            IF COALESCE(v_data ->> 'amount', '') <> '' THEN
                IF (v_data ->> 'amount') !~ '^[0-9]{1,6}$' THEN
                    RETURN public.shop_case_error('AMOUNT_MISMATCH');
                END IF;
                v_amount := (v_data ->> 'amount')::numeric;
            END IF;
            IF v_result = 'succeeded' THEN
                IF COALESCE(v_data ->> 'verified', '') <> 'true' THEN
                    RETURN public.shop_case_error('VERIFY_REQUIRED');
                END IF;
                IF v_case.paid_trade_no IS NULL OR btrim(COALESCE(v_data ->> 'trade_no', '')) <> v_case.paid_trade_no THEN
                    RETURN public.shop_case_error('TRADE_NO_MISMATCH');
                END IF;
                IF v_amount IS DISTINCT FROM v_case.paid_amount THEN
                    RETURN public.shop_case_error('AMOUNT_MISMATCH');
                END IF;
                IF v_ref IS NULL OR char_length(v_ref) < 4 THEN
                    RETURN public.shop_case_error('REFERENCE_REQUIRED');
                END IF;
                IF v_case.restock AND v_order.stock_released_at IS NULL THEN
                    FOR v_item IN
                        SELECT product_id, quantity FROM public.order_items
                         WHERE order_id = v_order_id ORDER BY product_id::text
                    LOOP
                        UPDATE public.shop_products
                           SET stock = COALESCE(stock, 0) + v_item.quantity, updated_at = NOW()
                         WHERE id::text = v_item.product_id::text;
                    END LOOP;
                    UPDATE public.orders SET stock_released_at = NOW() WHERE id = v_order_id;
                    UPDATE public.shop_order_cases SET restocked_at = NOW() WHERE id = p_case_id;
                END IF;
                UPDATE public.shop_order_cases
                   SET status = 'refunded', refunded_at = NOW()
                 WHERE id = p_case_id;
                UPDATE public.orders
                   SET payment_status = 'refunded', status = 'refunded', cancel_state = 'refunded', updated_at = NOW()
                 WHERE id = v_order_id;
            ELSIF v_note IS NULL THEN
                RETURN public.shop_case_error('NOTE_REQUIRED');
            END IF;
            UPDATE public.shop_order_cases
               SET refund_result = v_result, refund_amount = v_amount, refund_reference = v_ref,
                   refund_note = v_note, refund_recorded_by = v_admin
             WHERE id = p_case_id;
        ELSE
            IF v_result IS NULL OR v_result NOT IN ('pending', 'voided', 'allowance', 'not_issued') THEN
                RETURN public.shop_case_error('RESULT_REQUIRED');
            END IF;
            IF v_result = 'pending' AND v_note IS NULL THEN
                RETURN public.shop_case_error('NOTE_REQUIRED');
            END IF;
            IF v_result IN ('voided', 'allowance') THEN
                v_invoice := COALESCE(v_invoice, v_order.invoice_no);
                IF v_invoice IS NULL OR v_invoice !~ '^[A-Z0-9]{10}$'
                   OR (v_order.invoice_no IS NOT NULL AND v_invoice <> v_order.invoice_no) THEN
                    RETURN public.shop_case_error('INVOICE_NO_MISMATCH');
                END IF;
                IF v_result = 'allowance' AND v_ref IS NULL THEN
                    RETURN public.shop_case_error('REFERENCE_REQUIRED');
                END IF;
            ELSIF v_result = 'not_issued' THEN
                IF v_order.invoice_no IS NOT NULL THEN
                    RETURN public.shop_case_error('INVOICE_EXISTS');
                END IF;
                IF v_order.invoice_status = 'review' AND v_note IS NULL THEN
                    RETURN public.shop_case_error('NOTE_REQUIRED');
                END IF;
                v_invoice := NULL;
            ELSE
                v_invoice := NULL;
            END IF;
            UPDATE public.shop_order_cases
               SET invoice_result = v_result, invoice_no = v_invoice, invoice_reference = v_ref, invoice_note = v_note
             WHERE id = p_case_id;
        END IF;

        UPDATE public.shop_order_cases
           SET closed_at = NOW()
         WHERE id = p_case_id AND status = 'refunded' AND invoice_result <> 'pending';
    ELSE
        RETURN public.shop_case_error('INVALID_ACTION');
    END IF;

    UPDATE public.shop_order_cases SET updated_at = NOW() WHERE id = p_case_id RETURNING * INTO v_case;
    INSERT INTO public.admin_audit_log (admin_user_id, action, target_table, target_id, detail)
    VALUES (v_admin, 'shop_case_' || p_action, 'shop_order_cases', p_case_id::text,
            jsonb_build_object('order_id', v_order_id, 'status', v_case.status, 'input', v_data));
    RETURN jsonb_build_object('ok', true, 'status', v_case.status, 'closed', v_case.closed_at IS NOT NULL, 'duplicate', false);
END;
$$;

DO $$
DECLARE
    v_fn TEXT;
BEGIN
    FOREACH v_fn IN ARRAY ARRAY[
        'public.shop_case_error(TEXT)',
        'public.shop_case_caller()',
        'public.shop_payment_window_open(public.orders)',
        'public.shop_case_blocks_order(UUID)',
        'public.release_shop_physical_stock(UUID, TEXT)',
        'public.close_shop_unpaid_order(UUID, BOOLEAN)',
        'public.sweep_shop_unpaid_orders()',
        'public.open_shop_mpg_window(TEXT, TEXT)',
        'public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT)',
        'public.apply_shop_mpg_notify(TEXT, TEXT, TEXT, INTEGER, TEXT)',
        'public.claim_shop_invoice(UUID)',
        'public.admin_ship_shop_manual(TEXT, UUID, TEXT, TEXT, TEXT)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', v_fn);
    END LOOP;
    FOREACH v_fn IN ARRAY ARRAY[
        'public.cancel_my_unpaid_shop_order(UUID)',
        'public.request_my_shop_cancellation(UUID, TEXT)',
        'public.list_my_shop_cases()',
        'public.admin_list_shop_cases()',
        'public.admin_handle_shop_case(UUID, TEXT, jsonb)'
    ] LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_fn);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_fn);
    END LOOP;
END $$;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
SELECT cron.schedule('shop-release-unpaid-orders', '* * * * *', 'SELECT public.sweep_shop_unpaid_orders();');
