-- Day 2 physical-goods checkout. Does not alter subscription or gift redemption.
-- Stock moves only inside these SECURITY DEFINER functions. Clients cannot
-- set payment_status. NewebPay notify is applied by service_role after the
-- Edge Function has checked the signature.

ALTER TABLE public.orders
    ADD COLUMN IF NOT EXISTS fulfillment_channel TEXT,
    ADD COLUMN IF NOT EXISTS logistics_status TEXT,
    ADD COLUMN IF NOT EXISTS logistics_trade_no TEXT,
    ADD COLUMN IF NOT EXISTS logistics_no TEXT,
    ADD COLUMN IF NOT EXISTS ship_type TEXT,
    ADD COLUMN IF NOT EXISTS pickup_store_id TEXT,
    ADD COLUMN IF NOT EXISTS pickup_store_name TEXT,
    ADD COLUMN IF NOT EXISTS pickup_store_addr TEXT,
    ADD COLUMN IF NOT EXISTS pickup_store_tel TEXT,
    ADD COLUMN IF NOT EXISTS logistics_trade_type TEXT,
    ADD COLUMN IF NOT EXISTS recipient_name TEXT,
    ADD COLUMN IF NOT EXISTS recipient_phone TEXT,
    ADD COLUMN IF NOT EXISTS recipient_email TEXT,
    ADD COLUMN IF NOT EXISTS reserved_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS stock_released_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS invoice_status TEXT NOT NULL DEFAULT 'pending_day3';

CREATE TABLE IF NOT EXISTS public.shop_physical_checkout_requests (
    idempotency_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    order_id TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.shop_physical_events (
    charge_key TEXT PRIMARY KEY,
    order_id UUID NOT NULL,
    kind TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.shop_physical_checkout_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shop_physical_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL PRIVILEGES ON TABLE public.shop_physical_checkout_requests FROM anon, authenticated;
REVOKE ALL PRIVILEGES ON TABLE public.shop_physical_events FROM anon, authenticated;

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
    IF v_order.fulfillment_channel IS DISTINCT FROM 'physical_cvs' THEN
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

CREATE OR REPLACE FUNCTION public.create_shop_physical_checkout(
    p_user_id TEXT,
    p_idempotency_key TEXT,
    p_payment_path TEXT,
    p_ship_type TEXT,
    p_recipient_name TEXT,
    p_recipient_phone TEXT,
    p_recipient_email TEXT,
    p_cod_enabled BOOLEAN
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
    v_total_items INTEGER := 0;
    v_items jsonb := '[]'::jsonb;
    v_unit_price NUMERIC;
    v_subtotal NUMERIC;
    v_has_cart BOOLEAN;
    v_trade_no TEXT;
BEGIN
    IF p_user_id IS NULL OR btrim(p_user_id) = '' THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: user is required';
    END IF;
    IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: idempotency key is required';
    END IF;
    IF p_payment_path = 'cvs_cod' AND p_cod_enabled IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: cod unavailable';
    END IF;
    IF p_payment_path NOT IN ('card_cvs_nopay', 'cvs_cod') THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: payment path is invalid';
    END IF;
    IF p_ship_type NOT IN ('1', '2', '3', '4') THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: ship type is invalid';
    END IF;
    IF p_recipient_name IS NULL OR char_length(btrim(p_recipient_name)) < 1 OR char_length(btrim(p_recipient_name)) > 20 THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: recipient name is invalid';
    END IF;
    IF p_recipient_phone !~ '^09[0-9]{8}$' THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: recipient phone is invalid';
    END IF;
    IF p_recipient_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: recipient email is invalid';
    END IF;

    PERFORM pg_advisory_xact_lock(hashtext('shop-physical-' || p_user_id));

    PERFORM public.release_shop_physical_stock(id, 'expired')
      FROM public.orders
     WHERE fulfillment_channel = 'physical_cvs'
       AND payment_status = 'unpaid'
       AND stock_released_at IS NULL
       AND reserved_until < NOW();

    SELECT * INTO v_cached
      FROM public.shop_physical_checkout_requests
     WHERE idempotency_key = p_idempotency_key
       FOR UPDATE;
    IF FOUND THEN
        IF v_cached.user_id <> p_user_id THEN
            RAISE EXCEPTION 'create_shop_physical_checkout: idempotency key does not belong to this user';
        END IF;
        SELECT * INTO v_order FROM public.orders WHERE id::text = v_cached.order_id;
        RETURN jsonb_build_object(
            'order_id', v_order.id,
            'order_no', v_order.order_no,
            'merchant_trade_no', v_order.merchant_trade_no,
            'total_amount', v_order.total_amount,
            'payment_status', v_order.payment_status,
            'reused', true
        );
    END IF;

    SELECT EXISTS (SELECT 1 FROM public.shop_cart WHERE user_id::text = p_user_id FOR UPDATE)
      INTO v_has_cart;
    IF NOT v_has_cart THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: cart is empty';
    END IF;

    FOR v_cart_row IN
        SELECT * FROM public.shop_cart WHERE user_id::text = p_user_id ORDER BY created_at ASC
    LOOP
        SELECT id, name, price, stock, enabled INTO v_product
          FROM public.shop_products
         WHERE id::text = v_cart_row.product_id::text
           FOR UPDATE;
        IF NOT FOUND OR v_product.enabled IS DISTINCT FROM TRUE THEN
            RAISE EXCEPTION 'create_shop_physical_checkout: product % not found or not enabled', v_cart_row.product_id;
        END IF;
        IF COALESCE(v_product.stock, 0) < v_cart_row.quantity THEN
            RAISE EXCEPTION 'create_shop_physical_checkout: insufficient stock for product %', v_cart_row.product_id;
        END IF;
        IF v_product.price <> trunc(v_product.price) THEN
            RAISE EXCEPTION 'create_shop_physical_checkout: price is not an integer amount';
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

    IF v_total_amount < 1 OR v_total_amount > 20000 THEN
        RAISE EXCEPTION 'create_shop_physical_checkout: amount is outside the logistics limit';
    END IF;

    v_trade_no := 'SP' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 20);

    INSERT INTO public.orders (
        user_id, total_amount, total_items, status, payment_provider, payment_method,
        payment_status, merchant_trade_no, fulfillment_channel, logistics_status,
        ship_type, logistics_trade_type, recipient_name, recipient_phone, recipient_email,
        reserved_until, invoice_status, created_at, updated_at
    ) VALUES (
        p_user_id, v_total_amount, v_total_items, 'awaiting_payment', 'newebpay_mpg',
        CASE WHEN p_payment_path = 'cvs_cod' THEN 'CVS_COD' ELSE 'CREDIT' END,
        'unpaid', v_trade_no, 'physical_cvs', '待選擇門市',
        p_ship_type, CASE WHEN p_payment_path = 'cvs_cod' THEN '1' ELSE '3' END,
        btrim(p_recipient_name), p_recipient_phone, p_recipient_email,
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
        'payment_status', v_order.payment_status,
        'payment_path', p_payment_path,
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
    IF NOT FOUND OR v_order.fulfillment_channel IS DISTINCT FROM 'physical_cvs' THEN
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
               logistics_status = '已收款，待建立寄件',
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

CREATE OR REPLACE FUNCTION public.save_shop_pickup_store(
    p_merchant_trade_no TEXT,
    p_store_id TEXT,
    p_store_name TEXT,
    p_store_addr TEXT,
    p_store_tel TEXT,
    p_ship_type TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE merchant_trade_no = p_merchant_trade_no FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'save_shop_pickup_store: order not found';
    END IF;
    IF v_order.payment_status IS DISTINCT FROM 'unpaid' OR v_order.stock_released_at IS NOT NULL THEN
        RAISE EXCEPTION 'save_shop_pickup_store: order is not awaiting a store';
    END IF;
    IF p_ship_type IS DISTINCT FROM v_order.ship_type THEN
        RAISE EXCEPTION 'save_shop_pickup_store: ship type mismatch';
    END IF;
    IF p_store_id IS NULL OR btrim(p_store_id) = '' THEN
        RAISE EXCEPTION 'save_shop_pickup_store: store id is required';
    END IF;
    UPDATE public.orders
       SET pickup_store_id = p_store_id,
           pickup_store_name = p_store_name,
           pickup_store_addr = p_store_addr,
           pickup_store_tel = p_store_tel,
           logistics_status = '已選門市，待付款或建單',
           updated_at = NOW()
     WHERE id = v_order.id;
    RETURN jsonb_build_object('order_id', v_order.id, 'store_id', p_store_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.mark_shop_logistics_created(
    p_merchant_trade_no TEXT,
    p_logistics_trade_no TEXT,
    p_logistics_no TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE merchant_trade_no = p_merchant_trade_no FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'mark_shop_logistics_created: order not found';
    END IF;
    IF v_order.logistics_trade_no IS NOT NULL THEN
        RETURN jsonb_build_object('duplicate', true, 'logistics_trade_no', v_order.logistics_trade_no, 'logistics_no', v_order.logistics_no);
    END IF;
    IF v_order.logistics_trade_type = '3' AND v_order.payment_status IS DISTINCT FROM 'paid' THEN
        RAISE EXCEPTION 'mark_shop_logistics_created: card payment is not confirmed';
    END IF;
    IF v_order.logistics_trade_type = '1' AND v_order.payment_status IS DISTINCT FROM 'unpaid' THEN
        RAISE EXCEPTION 'mark_shop_logistics_created: cod order is not open';
    END IF;
    UPDATE public.orders
       SET logistics_trade_no = p_logistics_trade_no,
           logistics_no = NULLIF(p_logistics_no, ''),
           logistics_status = '已建立寄件，請到藍新物流中心列印寄貨單',
           payment_status = CASE WHEN logistics_trade_type = '1' THEN 'cod_awaiting_pickup' ELSE payment_status END,
           updated_at = NOW()
     WHERE id = v_order.id;
    RETURN jsonb_build_object('duplicate', false, 'logistics_trade_no', p_logistics_trade_no);
END;
$$;

CREATE OR REPLACE FUNCTION public.apply_shop_logistics_notify(
    p_merchant_trade_no TEXT,
    p_charge_key TEXT,
    p_ret_id TEXT,
    p_logistics_no TEXT,
    p_label TEXT,
    p_payment_status TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_order public.orders;
    v_inserted INTEGER;
BEGIN
    SELECT * INTO v_order FROM public.orders WHERE merchant_trade_no = p_merchant_trade_no FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'apply_shop_logistics_notify: order not found';
    END IF;
    INSERT INTO public.shop_physical_events (charge_key, order_id, kind)
    VALUES (p_charge_key, v_order.id, 'logistics:' || p_ret_id)
    ON CONFLICT (charge_key) DO NOTHING;
    GET DIAGNOSTICS v_inserted = ROW_COUNT;
    IF v_inserted = 0 THEN
        RETURN jsonb_build_object('duplicate', true, 'payment_status', v_order.payment_status);
    END IF;
    UPDATE public.orders
       SET logistics_status = p_label,
           logistics_no = COALESCE(NULLIF(p_logistics_no, ''), logistics_no),
           payment_status = CASE
               WHEN p_payment_status = 'cod_collected' AND logistics_trade_type = '1' THEN 'cod_collected'
               WHEN p_payment_status = 'cod_awaiting_pickup' AND payment_status = 'unpaid' AND logistics_trade_type = '1' THEN 'cod_awaiting_pickup'
               ELSE payment_status
           END,
           paid_at = CASE
               WHEN p_payment_status = 'cod_collected' AND logistics_trade_type = '1' AND paid_at IS NULL THEN NOW()
               ELSE paid_at
           END,
           updated_at = NOW()
     WHERE id = v_order.id;
    RETURN jsonb_build_object('duplicate', false, 'payment_status', p_payment_status);
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_note_shop_logistics(
    p_admin_user_id TEXT,
    p_order_id UUID,
    p_logistics_no TEXT,
    p_ret_id TEXT,
    p_label TEXT
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF public.is_admin_user(p_admin_user_id) IS DISTINCT FROM TRUE THEN
        RAISE EXCEPTION 'admin_note_shop_logistics: not an admin';
    END IF;
    IF p_ret_id IN ('paid', 'cod_collected') THEN
        RAISE EXCEPTION 'admin_note_shop_logistics: payment status cannot be set here';
    END IF;
    UPDATE public.orders
       SET logistics_no = COALESCE(NULLIF(p_logistics_no, ''), logistics_no),
           logistics_status = p_label,
           updated_at = NOW()
     WHERE id = p_order_id
       AND fulfillment_channel = 'physical_cvs';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'admin_note_shop_logistics: order not found';
    END IF;
    INSERT INTO public.admin_audit_log (admin_user_id, action, target_table, target_id, detail)
    VALUES (p_admin_user_id, 'shop_logistics_note', 'orders', p_order_id::text,
            jsonb_build_object('ret_id', p_ret_id, 'logistics_no', p_logistics_no));
    RETURN jsonb_build_object('ok', true);
END;
$$;

REVOKE ALL ON FUNCTION public.release_shop_physical_stock(UUID, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_shop_physical_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_shop_mpg_notify(TEXT, TEXT, TEXT, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.save_shop_pickup_store(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.mark_shop_logistics_created(TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.apply_shop_logistics_notify(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.admin_note_shop_logistics(TEXT, UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.release_shop_physical_stock(UUID, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.create_shop_physical_checkout(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_shop_mpg_notify(TEXT, TEXT, TEXT, INTEGER, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.save_shop_pickup_store(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.mark_shop_logistics_created(TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.apply_shop_logistics_notify(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;
GRANT EXECUTE ON FUNCTION public.admin_note_shop_logistics(TEXT, UUID, TEXT, TEXT, TEXT) TO service_role;
