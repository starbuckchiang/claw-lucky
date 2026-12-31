-- Sandbox only. Exercises the Day 8 functions and rolls everything back.
-- Success ends with the error "SHOP_CANCEL_TESTS_PASSED".

CREATE OR REPLACE FUNCTION pg_temp.act_as(u TEXT, anon BOOLEAN DEFAULT FALSE) RETURNS VOID LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated', 'is_anonymous', anon)::text, true);
  SELECT set_config('request.jwt.claim.sub', u, true);
$$;

CREATE OR REPLACE FUNCTION pg_temp.buy(u TEXT, p UUID) RETURNS public.orders LANGUAGE plpgsql AS $$
DECLARE r jsonb; o public.orders;
BEGIN
  DELETE FROM public.shop_cart WHERE user_id = u;
  INSERT INTO public.shop_cart (user_id, product_id, quantity) VALUES (u, p, 1);
  r := public.create_shop_manual_card_checkout(u, gen_random_uuid()::text, '測試', '0912345678', 'a@example.test', '台北市中正區測試路1號');
  SELECT * INTO o FROM public.orders WHERE id = (r->>'order_id')::uuid;
  RETURN o;
END $$;

CREATE OR REPLACE FUNCTION pg_temp.pay(o public.orders) RETURNS jsonb LANGUAGE sql AS $$
  SELECT public.apply_shop_mpg_notify(o.merchant_trade_no, 'k:' || o.merchant_trade_no, 'success', o.total_amount::int, 'T' || o.merchant_trade_no);
$$;

CREATE OR REPLACE FUNCTION pg_temp.stock(p UUID) RETURNS INT LANGUAGE sql AS $$ SELECT stock FROM public.shop_products WHERE id = p $$;

CREATE OR REPLACE FUNCTION pg_temp.can_ship(a TEXT, o UUID) RETURNS BOOLEAN LANGUAGE plpgsql AS $$
BEGIN
  PERFORM public.admin_ship_shop_manual(a, o, '郵局', 'TEST1234', '已出貨');
  RETURN TRUE;
EXCEPTION WHEN raise_exception THEN RETURN FALSE;
END $$;

DO $$
DECLARE
  u TEXT := gen_random_uuid()::text;
  x TEXT := gen_random_uuid()::text;
  a TEXT := gen_random_uuid()::text;
  p UUID;
  o public.orders;
  r jsonb; r2 jsonb; good jsonb;
  c UUID;
  blocked BOOLEAN := FALSE;
BEGIN
  INSERT INTO public.app_admins (user_id, note) VALUES (a, 'test');
  INSERT INTO public.shop_products (name, price, stock, enabled) VALUES ('d8 test', 100, 1, TRUE) RETURNING id INTO p;

  ASSERT NOT has_function_privilege('anon', 'public.cancel_my_unpaid_shop_order(uuid)', 'execute'), 'anon cancel';
  ASSERT NOT has_function_privilege('authenticated', 'public.sweep_shop_unpaid_orders()', 'execute'), 'sweep grant';
  ASSERT NOT has_table_privilege('authenticated', 'public.shop_order_cases', 'select'), 'table grant';

  -- Immediate cancel, cross-account, replay.
  o := pg_temp.buy(u, p);
  ASSERT pg_temp.stock(p) = 0, 'reserved';
  PERFORM pg_temp.act_as(u, TRUE);
  ASSERT public.cancel_my_unpaid_shop_order(o.id)->>'code' = 'LOGIN_REQUIRED', 'anonymous';
  PERFORM pg_temp.act_as(x);
  ASSERT public.cancel_my_unpaid_shop_order(o.id)->>'code' = 'NOT_FOUND', 'cross cancel';
  PERFORM pg_temp.act_as(u);
  ASSERT public.cancel_my_unpaid_shop_order(o.id)->>'state' = 'cancelled', 'cancel';
  ASSERT (public.cancel_my_unpaid_shop_order(o.id)->>'duplicate')::boolean, 'cancel replay';
  PERFORM public.sweep_shop_unpaid_orders();
  ASSERT pg_temp.stock(p) = 1, 'released once';

  -- Late payment after cancel.
  r := pg_temp.pay(o);
  ASSERT (r->>'reconcile')::boolean, 'late payment';
  ASSERT (pg_temp.pay(o)->>'duplicate')::boolean, 'late replay';
  ASSERT pg_temp.stock(p) = 1, 'late keeps stock';
  ASSERT public.claim_shop_invoice(o.id)->>'result' = 'not_payable', 'late no invoice';
  ASSERT NOT pg_temp.can_ship(a, o.id), 'late no ship';
  SELECT id INTO c FROM public.shop_order_cases WHERE order_id = o.id AND kind = 'late_payment' AND paid_amount = 160;
  PERFORM pg_temp.act_as(a);
  ASSERT public.admin_handle_shop_case(c, 'reject', '{"note":"x"}')->>'code' = 'INVALID_STATE', 'late reject';
  ASSERT public.admin_handle_shop_case(c, 'approve', '{"shipment_check":"not_shipped","restock":true}')->>'code' = 'RESTOCK_NOT_ALLOWED', 'late restock';
  ASSERT public.admin_handle_shop_case(c, 'approve', '{"shipment_check":"not_shipped"}')->>'status' = 'refunding', 'late approve';

  -- Cancel while the payment page is live.
  o := pg_temp.buy(u, p);
  ASSERT public.open_shop_mpg_window(u, o.merchant_trade_no) >= 60, 'window';
  PERFORM pg_temp.act_as(u);
  ASSERT public.cancel_my_unpaid_shop_order(o.id)->>'state' = 'cancel_pending', 'pending';
  ASSERT public.open_shop_mpg_window(u, o.merchant_trade_no) = 0, 'no new window';
  PERFORM public.sweep_shop_unpaid_orders();
  ASSERT pg_temp.stock(p) = 0, 'held while live';
  BEGIN PERFORM pg_temp.buy(u, p);
  EXCEPTION WHEN raise_exception THEN blocked := SQLERRM LIKE '%payment in progress%'; END;
  ASSERT blocked, 'second checkout blocked';
  UPDATE public.orders SET mpg_expires_at = NOW() - interval '1 second' WHERE id = o.id;
  PERFORM public.sweep_shop_unpaid_orders();
  PERFORM public.sweep_shop_unpaid_orders();
  ASSERT (SELECT payment_status FROM public.orders WHERE id = o.id) = 'cancelled' AND pg_temp.stock(p) = 1, 'pending closed';

  -- Payment during a pending cancel goes to reconciliation.
  o := pg_temp.buy(u, p);
  PERFORM public.open_shop_mpg_window(u, o.merchant_trade_no);
  PERFORM public.cancel_my_unpaid_shop_order(o.id);
  ASSERT (pg_temp.pay(o)->>'reconcile')::boolean AND pg_temp.stock(p) = 1, 'paid while pending';

  -- Expiry waits for the payment window.
  o := pg_temp.buy(u, p);
  UPDATE public.orders SET reserved_until = NOW() - interval '1 minute', mpg_expires_at = NOW() + interval '1 minute' WHERE id = o.id;
  PERFORM public.sweep_shop_unpaid_orders();
  ASSERT pg_temp.stock(p) = 0, 'expiry waits';
  UPDATE public.orders SET mpg_expires_at = NOW() - interval '1 second' WHERE id = o.id;
  PERFORM public.sweep_shop_unpaid_orders();
  ASSERT (SELECT payment_status FROM public.orders WHERE id = o.id) = 'expired' AND pg_temp.stock(p) = 1, 'expired';

  -- Paid cancellation.
  o := pg_temp.buy(u, p);
  ASSERT public.request_my_shop_cancellation(o.id, 'x')->>'code' = 'NOT_PAID', 'unpaid request';
  PERFORM pg_temp.pay(o);
  PERFORM public.claim_shop_invoice(o.id);
  ASSERT public.cancel_my_unpaid_shop_order(o.id)->>'code' = 'ALREADY_PAID', 'paid cancel';
  PERFORM pg_temp.act_as(x);
  ASSERT public.request_my_shop_cancellation(o.id, 'x')->>'code' = 'NOT_FOUND', 'cross request';
  ASSERT jsonb_array_length(public.list_my_shop_cases()) = 0, 'cross list';
  PERFORM pg_temp.act_as(u);
  r := public.request_my_shop_cancellation(o.id, '不想要了');
  r2 := public.request_my_shop_cancellation(o.id, '再一次');
  ASSERT r->>'case_id' = r2->>'case_id' AND (r2->>'duplicate')::boolean, 'request replay';
  c := (r->>'case_id')::uuid;
  ASSERT NOT pg_temp.can_ship(a, o.id), 'ship blocked';
  ASSERT public.admin_list_shop_cases()->>'code' = 'NOT_ADMIN', 'member list';
  ASSERT public.admin_handle_shop_case(c, 'approve', '{}')->>'code' = 'NOT_ADMIN', 'member approve';

  PERFORM pg_temp.act_as(a);
  ASSERT jsonb_array_length(public.admin_list_shop_cases()->'cases') >= 3, 'admin list';
  good := jsonb_build_object('result', 'succeeded', 'verified', true, 'trade_no', 'T' || o.merchant_trade_no, 'amount', '160', 'reference', 'RF-0001');
  ASSERT public.admin_handle_shop_case(c, 'refund', good)->>'code' = 'INVALID_STATE', 'refund before approve';
  ASSERT public.admin_handle_shop_case(c, 'approve', '{}')->>'code' = 'SHIPMENT_CHECK_REQUIRED', 'check required';
  ASSERT public.admin_handle_shop_case(c, 'approve', '{"shipment_check":"not_shipped","restock":true}')->>'status' = 'refunding', 'approve';
  ASSERT (public.admin_handle_shop_case(c, 'approve', '{}')->>'duplicate')::boolean, 'approve replay';
  ASSERT public.admin_handle_shop_case(c, 'refund', good)->>'code' = 'INVOICE_IN_PROGRESS', 'invoice in flight';
  PERFORM public.complete_shop_invoice(o.id, 'ZZ00000001');
  ASSERT public.admin_handle_shop_case(c, 'refund', '{"result":"pending","note":"等待藍新"}')->>'status' = 'refunding', 'refund pending';
  ASSERT public.admin_handle_shop_case(c, 'refund', good - 'verified')->>'code' = 'VERIFY_REQUIRED', 'verify';
  ASSERT public.admin_handle_shop_case(c, 'refund', good || '{"trade_no":"nope"}')->>'code' = 'TRADE_NO_MISMATCH', 'trade';
  ASSERT public.admin_handle_shop_case(c, 'refund', good || '{"amount":"100"}')->>'code' = 'AMOUNT_MISMATCH', 'amount';
  ASSERT public.admin_handle_shop_case(c, 'refund', good - 'reference')->>'code' = 'REFERENCE_REQUIRED', 'reference';
  ASSERT pg_temp.stock(p) = 0, 'no restock yet';
  r := public.admin_handle_shop_case(c, 'refund', good);
  ASSERT r->>'status' = 'refunded' AND NOT (r->>'closed')::boolean, 'refunded';
  ASSERT (public.admin_handle_shop_case(c, 'refund', good)->>'duplicate')::boolean AND pg_temp.stock(p) = 1, 'restock once';
  ASSERT public.apply_shop_mpg_notify(o.merchant_trade_no, 'other-key', 'success', 160, 'T2')->>'payment_status' = 'refunded', 'stays refunded';
  ASSERT public.admin_handle_shop_case(c, 'invoice', '{"result":"not_issued"}')->>'code' = 'INVOICE_EXISTS', 'invoice exists';
  ASSERT public.admin_handle_shop_case(c, 'invoice', '{"result":"pending"}')->>'code' = 'NOTE_REQUIRED', 'pending reason';
  ASSERT public.admin_handle_shop_case(c, 'invoice', '{"result":"allowance"}')->>'code' = 'REFERENCE_REQUIRED', 'allowance ref';
  ASSERT (public.admin_handle_shop_case(c, 'invoice', '{"result":"voided","invoice_no":"ZZ00000001"}')->>'closed')::boolean, 'closed';

  -- Rejection restores shipping; shipped orders cannot be cancelled.
  o := pg_temp.buy(u, p);
  PERFORM pg_temp.pay(o);
  PERFORM pg_temp.act_as(u);
  c := (public.request_my_shop_cancellation(o.id, 'x')->>'case_id')::uuid;
  PERFORM pg_temp.act_as(a);
  ASSERT public.admin_handle_shop_case(c, 'reject', '{"note":"已備貨"}')->>'status' = 'rejected', 'reject';
  ASSERT pg_temp.can_ship(a, o.id), 'ship after reject';
  UPDATE public.shop_products SET stock = 1 WHERE id = p;
  o := pg_temp.buy(u, p);
  PERFORM pg_temp.pay(o);
  ASSERT pg_temp.can_ship(a, o.id), 'ship first';
  PERFORM pg_temp.act_as(u);
  ASSERT public.request_my_shop_cancellation(o.id, 'x')->>'code' = 'ALREADY_SHIPPED', 'shipped';

  RAISE EXCEPTION 'SHOP_CANCEL_TESTS_PASSED';
END $$;
