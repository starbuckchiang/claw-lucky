-- Manual shipping for card checkout.
-- The payable total is the product total plus a fixed NT$60 shipping fee.

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS recipient_address TEXT,
    ADD COLUMN IF NOT EXISTS shipping_carrier TEXT,
    ADD COLUMN IF NOT EXISTS shipping_fee NUMERIC(10, 2);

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
        RETURN jsonb_build_object(
            'order_id', v_order.id,
            'order_no', v_order.order_no,
            'merchant_trade_no', v_order.merchant_trade_no,
            'total_amount', v_order.total_amount,
            'shipping_fee', v_order.shipping_fee,
            'payment_status', v_order.payment_status,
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

    DELETE FROM public.shop_cart WHERE user_id::text = p_user_id;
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
BEGIN
    SELECT * INTO v_order
      FROM public.orders
     WHERE merchant_trade_no = p_merchant_trade_no
       FOR UPDATE;
    IF NOT FOUND OR v_order.fulfillment_channel NOT IN ('physical_cvs', 'physical_manual') THEN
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
        UPDATE public.orders
           SET payment_status = 'paid',
               status = 'paid_awaiting_shipment',
               provider_trade_no = p_trade_no,
               paid_at = NOW(),
               logistics_status = '已付款／待人工出貨',
               updated_at = NOW()
         WHERE id = v_order.id;
        RETURN jsonb_build_object('duplicate', false, 'payment_status', 'paid', 'order_id', v_order.id);
    END IF;

    IF p_hint IN ('failed', 'cancelled') THEN
        PERFORM public.release_shop_physical_stock(v_order.id, p_hint);
        RETURN jsonb_build_object('duplicate', false, 'payment_status', p_hint, 'order_id', v_order.id);
    END IF;

    RETURN jsonb_build_object('duplicate', false, 'payment_status', v_order.payment_status, 'rejected', p_hint, 'order_id', v_order.id);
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
BEGIN
    IF public.is_admin_user(p_admin_user_id) IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: not an admin';
    END IF;
    IF p_status NOT IN ('已付款／待人工出貨', '已出貨') THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: status is invalid';
    END IF;
    IF p_carrier IS NULL OR char_length(btrim(p_carrier)) < 1 OR char_length(btrim(p_carrier)) > 20 THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: carrier is invalid';
    END IF;
    IF p_tracking_no IS NULL OR btrim(p_tracking_no) !~ '^[A-Za-z0-9-]{4,40}$' THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: tracking number is invalid';
    END IF;
    UPDATE public.orders
       SET shipping_carrier = btrim(p_carrier),
           logistics_no = btrim(p_tracking_no),
           logistics_status = p_status,
           updated_at = NOW()
     WHERE id = p_order_id
       AND fulfillment_channel = 'physical_manual'
       AND payment_status = 'paid';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'admin_ship_shop_manual: paid manual order not found';
    END IF;
    INSERT INTO public.admin_audit_log (admin_user_id, action, target_table, target_id, detail)
    VALUES (p_admin_user_id, 'shop_manual_ship', 'orders', p_order_id::text,
            jsonb_build_object('carrier', btrim(p_carrier), 'tracking_no', btrim(p_tracking_no), 'status', p_status));
    RETURN jsonb_build_object('ok', true);
END;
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
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    IF v_order.payment_status IN ('paid', 'cod_collected') THEN
        RETURN;
    END IF;
    IF v_order.stock_released_at IS NOT NULL THEN
        RETURN;
    END IF;
    IF v_order.fulfillment_channel NOT IN ('physical_cvs', 'physical_manual') THEN
        RETURN;
    END IF;

    FOR v_item IN
        SELECT product_id, quantity FROM public.order_items WHERE order_id = p_order_id
    LOOP
        UPDATE public.shop_products
           SET stock = stock + v_item.quantity,
               updated_at = NOW()
         WHERE id::text = v_item.product_id::text;
    END LOOP;

    UPDATE public.orders
       SET stock_released_at = NOW(),
           payment_status = COALESCE(p_next_status, payment_status),
           status = COALESCE(p_next_status, status),
           updated_at = NOW()
     WHERE id = p_order_id;
END;
$$;

REVOKE ALL ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_ship_shop_manual(TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_shop_manual_card_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_ship_shop_manual(TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;
