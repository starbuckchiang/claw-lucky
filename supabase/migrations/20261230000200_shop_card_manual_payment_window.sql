-- Avoid two payable NewebPay pages for the same buyer.

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS mpg_expires_at TIMESTAMPTZ;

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
       OR v_order.stock_released_at IS NOT NULL OR v_order.reserved_until IS NULL THEN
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

    PERFORM public.release_shop_physical_stock(id, 'expired')
      FROM public.orders
     WHERE fulfillment_channel IN ('physical_cvs', 'physical_manual')
       AND payment_status = 'unpaid'
       AND stock_released_at IS NULL
       AND reserved_until < NOW();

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
    v_other UUID;
    v_overlap BOOLEAN := FALSE;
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
    IF v_inserted = 0 OR v_order.payment_status IN ('paid', 'cod_collected') THEN
        RETURN jsonb_build_object('duplicate', true, 'payment_status', v_order.payment_status, 'order_id', v_order.id);
    END IF;

    IF p_hint = 'success' THEN
        IF p_amount IS DISTINCT FROM trunc(v_order.total_amount)::integer THEN
            RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'rejected', 'amount');
        END IF;

        -- Money was taken after the reservation lapsed. Record the payment,
        -- take the stock again, and flag any shortage for the operator.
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
            FOR v_other IN
                SELECT id FROM public.orders
                 WHERE user_id::text = v_order.user_id::text
                   AND id <> v_order.id
                   AND fulfillment_channel = 'physical_manual'
                   AND payment_status = 'unpaid'
                   AND stock_released_at IS NULL
            LOOP
                PERFORM public.release_shop_physical_stock(v_other, 'cancelled');
                v_overlap := TRUE;
            END LOOP;
        END IF;

        v_label := CASE
            WHEN v_order.fulfillment_channel = 'physical_cvs' THEN '已收款，待建立寄件'
            WHEN v_short OR v_overlap THEN '已付款／待確認庫存'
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
        RETURN jsonb_build_object('duplicate', false, 'payment_status', p_hint, 'order_id', v_order.id);
    END IF;

    RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'rejected', p_hint, 'order_id', v_order.id);
END;
$$;

REVOKE ALL ON FUNCTION public.open_shop_mpg_window(TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_shop_mpg_notify(TEXT, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.open_shop_mpg_window(TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_shop_mpg_notify(TEXT, TEXT, TEXT, INTEGER, TEXT) TO service_role;
