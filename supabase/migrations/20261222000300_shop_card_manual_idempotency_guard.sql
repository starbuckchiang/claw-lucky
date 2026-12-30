-- Ignore a reused checkout key when it belongs to a non-postal order.
-- A settled postal order still returns as reused so a paid retry cannot
-- create a second reservation.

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
BEGIN
    IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: user is required';
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key is required';
    END IF;
    IF p_recipient_name IS NULL OR char_length(btrim(p_recipient_name)) < 1 OR char_length(btrim(p_recipient_name)) > 20 THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient name is invalid';
    END IF;
    IF p_recipient_phone !~ '^09[0-9]{8}$' THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: recipient phone is invalid';
    END IF;
    IF p_recipient_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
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
    IF FOUND THEN
        IF v_cached.user_id <> p_user_id THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key does not belong to this user';
        END IF;
        SELECT * INTO v_order FROM public.orders WHERE id::text = v_cached.order_id;
        IF v_order.fulfillment_channel IS DISTINCT FROM 'physical_manual' THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: idempotency key is stale';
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
    IF FOUND THEN
        INSERT INTO public.shop_physical_checkout_requests (idempotency_key, user_id, order_id)
        VALUES (p_idempotency_key, p_user_id, v_order.id::text);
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

    SELECT EXISTS (SELECT 1 FROM public.shop_cart WHERE user_id::text = p_user_id FOR UPDATE)
      INTO v_has_cart;
    IF NOT v_has_cart THEN
        RAISE EXCEPTION 'create_shop_manual_card_checkout: cart is empty';
    END IF;

    FOR v_cart_row IN
        SELECT * FROM public.shop_cart WHERE user_id::text = p_user_id ORDER BY created_at ASC
    LOOP
        SELECT id, name, price, stock, enabled INTO v_product
          FROM public.shop_products
         WHERE id::text = v_cart_row.product_id::text
           FOR UPDATE;
        IF NOT FOUND OR v_product.enabled IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: product % not found or not enabled', v_cart_row.product_id;
        END IF;
        IF COALESCE(v_product.stock, 0) < v_cart_row.quantity THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: insufficient stock for product %', v_cart_row.product_id;
        END IF;
        IF v_product.price <> trunc(v_product.price) THEN
            RAISE EXCEPTION 'create_shop_manual_card_checkout: price is not an integer amount';
        END IF;
        v_unit_price := v_product.price;
        v_subtotal := v_unit_price * v_cart_row.quantity;
        v_total_amount := v_total_amount + v_subtotal;
        v_total_items := v_total_items + v_cart_row.quantity;
        v_items := v_items || jsonb_build_object(
            'product_id', v_product.id,
            'product_name', v_product.name,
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

    INSERT INTO public.order_items (order_id, product_id, product_name, price, quantity, subtotal, created_at)
    SELECT v_order.id, (elem->>'product_id')::uuid, elem->>'product_name',
           (elem->>'price')::numeric, (elem->>'quantity')::integer, (elem->>'subtotal')::numeric, NOW()
      FROM jsonb_array_elements(v_items) elem;

    INSERT INTO public.shop_physical_checkout_requests (idempotency_key, user_id, order_id)
    VALUES (p_idempotency_key, p_user_id, v_order.id::text);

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

REVOKE ALL ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
