-- Production SQL Editor / 唯讀
-- 請只執行 SELECT。不要執行 UPDATE、DELETE、INSERT、RPC、migration。
-- 不含 user_id、地址、電話、Email、payment_raw。
-- 先跑第 1 段確認欄位，再跑後面 3 段。
-- checkout_cart 建立的單通常：status=pending、payment_status=unpaid、
-- merchant_trade_no / paid_at 為空，並在 shop_checkout_requests 有 claim。
-- stock_released_at、fulfillment_channel 若尚未存在，to_jsonb 會回傳空，不會報錯。

SELECT
  c.table_name,
  c.column_name,
  c.data_type
FROM information_schema.columns c
WHERE c.table_schema = 'public'
  AND c.table_name IN ('orders', 'order_items', 'shop_products', 'shop_checkout_requests')
ORDER BY c.table_name, c.ordinal_position;

SELECT to_regclass('public.shop_checkout_requests') AS shop_checkout_requests_table;

SELECT
  o.order_no,
  o.status,
  o.payment_status,
  o.payment_provider,
  o.payment_method,
  o.total_amount,
  o.total_items,
  o.created_at,
  (nullif(btrim(COALESCE(o.merchant_trade_no, '')), '') IS NOT NULL) AS has_newebpay_merchant_trade_no,
  (nullif(btrim(COALESCE(o.provider_trade_no, '')), '') IS NOT NULL) AS has_provider_trade_no,
  (o.paid_at IS NOT NULL) AS has_paid_at,
  (to_jsonb(o) ->> 'stock_released_at') IS NOT NULL AS stock_released,
  nullif(to_jsonb(o) ->> 'fulfillment_channel', '') AS fulfillment_channel,
  CASE
    WHEN to_regclass('public.shop_checkout_requests') IS NULL THEN NULL
    ELSE EXISTS (
      SELECT 1
      FROM public.shop_checkout_requests r
      WHERE r.order_id = o.id::text
    )
  END AS has_checkout_cart_claim
FROM public.orders o
WHERE o.status = 'pending'
   OR (
        COALESCE(o.payment_status, 'unpaid') = 'unpaid'
    AND COALESCE(o.merchant_trade_no, '') = ''
    AND o.paid_at IS NULL
   )
ORDER BY o.created_at;

SELECT
  o.order_no,
  o.status,
  o.payment_status,
  oi.product_id,
  oi.product_name,
  oi.quantity,
  oi.price,
  oi.subtotal,
  p.stock AS product_stock_now,
  p.enabled AS product_enabled
FROM public.orders o
JOIN public.order_items oi ON oi.order_id = o.id
LEFT JOIN public.shop_products p ON p.id = oi.product_id
WHERE o.status = 'pending'
   OR (
        COALESCE(o.payment_status, 'unpaid') = 'unpaid'
    AND COALESCE(o.merchant_trade_no, '') = ''
    AND o.paid_at IS NULL
   )
ORDER BY o.created_at, oi.created_at;

SELECT
  p.id,
  p.name,
  p.stock,
  p.enabled
FROM public.shop_products p
ORDER BY p.name;
