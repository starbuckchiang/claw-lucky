import { handleCorsPreflight, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient, resolveAuthenticatedUser } from "../_shared/supabase-clients.ts";
import { createCodShipment, createPaidCvsShipment, createPhysicalCheckout, mpgFormForOrder, storeMapForm } from "../_shared/shop-physical-flow.mts";

function env() {
  return Deno.env.toObject();
}

function thrownMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (error && typeof error === "object" && "message" in error) {
    const message = String((error as { message?: unknown }).message || "").trim();
    if (message) return message;
  }
  return "建立訂單失敗。";
}

function repoFrom(client: ReturnType<typeof createServiceClient>) {
  return {
    async createShopPhysicalCheckout(args: Record<string, unknown>) {
      const { data, error } = await client.rpc("create_shop_physical_checkout", {
        p_user_id: args.userId,
        p_idempotency_key: args.idempotencyKey,
        p_payment_path: args.paymentPath,
        p_ship_type: args.shipType,
        p_recipient_name: args.recipientName,
        p_recipient_phone: args.recipientPhone,
        p_recipient_email: args.recipientEmail,
        p_cod_enabled: args.codEnabled,
      });
      if (error) throw error;
      return data;
    },
    async createShopManualCardCheckout(args: Record<string, unknown>) {
      const { data, error } = await client.rpc("create_shop_manual_card_checkout", {
        p_user_id: args.userId,
        p_idempotency_key: args.idempotencyKey,
        p_recipient_name: args.recipientName,
        p_recipient_phone: args.recipientPhone,
        p_recipient_email: args.recipientEmail,
        p_recipient_address: args.recipientAddress,
      });
      if (error) throw error;
      return data;
    },
    async openShopMpgWindow(userId: string, merchantTradeNo: string) {
      const { data, error } = await client.rpc("open_shop_mpg_window", { p_user_id: userId, p_merchant_trade_no: merchantTradeNo });
      if (error) throw error;
      return data;
    },
    async getOwnOrder(userId: string, merchantTradeNo: string) {
      const { data, error } = await client.from("orders").select("*")
        .eq("user_id", userId)
        .eq("merchant_trade_no", merchantTradeNo)
        .maybeSingle();
      if (error) throw error;
      return data;
    },
    async markShopLogisticsCreated(args: Record<string, unknown>) {
      const { data, error } = await client.rpc("mark_shop_logistics_created", {
        p_merchant_trade_no: args.merchantTradeNo,
        p_logistics_trade_no: args.logisticsTradeNo,
        p_logistics_no: args.logisticsNo,
      });
      if (error) throw error;
      return data;
    },
    async isAdmin(userId: string) {
      const { data, error } = await client.rpc("is_admin_user", { p_user_id: userId });
      if (error) throw error;
      return data === true;
    },
    async resolveManualOrderId(raw: string) {
      const value = String(raw || "").trim();
      if (/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
        return value;
      }
      if (!/^LUCK-\d{6}-\d{6}$/.test(value)) return "";
      const { data, error } = await client.from("orders").select("id")
        .eq("order_no", value)
        .eq("fulfillment_channel", "physical_manual")
        .maybeSingle();
      if (error) throw error;
      return String(data?.id || "");
    },
    async listPaidManualOrders() {
      const paid = () => client.from("orders")
        .select("order_no,paid_at,total_amount,recipient_name,recipient_phone,recipient_address,logistics_status,shipping_carrier,logistics_no,invoice_status,invoice_no,invoice_error,order_items(product_name,quantity)")
        .eq("fulfillment_channel", "physical_manual")
        .eq("payment_status", "paid");
      // Every unshipped order, oldest first, followed by recent shipments.
      const [open, shipped] = await Promise.all([
        paid().neq("logistics_status", "已出貨").order("paid_at", { ascending: true }),
        paid().eq("logistics_status", "已出貨").order("paid_at", { ascending: false }).limit(20),
      ]);
      if (open.error || shipped.error) throw open.error || shipped.error;
      return [...(open.data || []), ...(shipped.data || [])];
    },
    async adminShipManual(args: Record<string, unknown>) {
      const { data, error } = await client.rpc("admin_ship_shop_manual", {
        p_admin_user_id: args.userId,
        p_order_id: args.orderId,
        p_carrier: args.carrier,
        p_tracking_no: args.trackingNo,
        p_status: args.status,
      });
      if (error) throw error;
      return data;
    },
  };
}

async function listManualOrders(userId: string, repo: ReturnType<typeof repoFrom>) {
  if (!(await repo.isAdmin(userId))) {
    return { status: 403, body: { ok: false, error: { code: "NOT_ADMIN", message: "沒有管理權限。" } } };
  }
  return { status: 200, body: { ok: true, data: await repo.listPaidManualOrders() } };
}

// Same membership rule as the existing production one-time MPG checkout.
// deno-lint-ignore no-explicit-any
function isVerifiedMember(user: any) {
  if (user.is_anonymous === true) return false;
  return Boolean(user.email_confirmed_at) || (user.identities || []).some((item: { provider?: string }) => item?.provider === "google");
}

async function noteManualShipment(
  userId: string,
  body: Record<string, unknown>,
  repo: ReturnType<typeof repoFrom>,
) {
  if (!(await repo.isAdmin(userId))) {
    return { status: 403, body: { ok: false, error: { code: "NOT_ADMIN", message: "沒有管理權限。" } } };
  }
  const orderId = await repo.resolveManualOrderId(String(body.orderId || body.orderNo || ""));
  if (!orderId) {
    return { status: 404, body: { ok: false, error: { code: "NOT_FOUND", message: "找不到這筆已付款的人工寄件訂單。" } } };
  }
  const data = await repo.adminShipManual({
    userId,
    orderId,
    carrier: String(body.carrier || ""),
    trackingNo: String(body.trackingNo || ""),
    status: String(body.status || ""),
  });
  return { status: 200, body: { ok: true, data } };
}

Deno.serve(async (req) => {
  const preflight = handleCorsPreflight(req);
  if (preflight) return preflight;
  const correlationId = crypto.randomUUID();
  if (req.method !== "POST") {
    return jsonResponse(405, { ok: false, error: { code: "INVALID_REQUEST", message: "Only POST is supported." } }, correlationId, req);
  }
  const user = await resolveAuthenticatedUser(req);
  if (!user?.id) {
    return jsonResponse(401, { ok: false, error: { code: "UNAUTHORIZED", message: "請先登入。" } }, correlationId, req);
  }
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object") {
    return jsonResponse(400, { ok: false, error: { code: "INVALID_REQUEST", message: "Request body must be a JSON object." } }, correlationId, req);
  }
  const repo = repoFrom(createServiceClient());
  const action = String((body as { action?: string }).action || "create");
  const buying = action !== "manual-ship" && action !== "manual-orders";
  if (buying && String(Deno.env.get("NEWEBPAY_ENV") || "").trim().toLowerCase() === "production" && !isVerifiedMember(user)) {
    return jsonResponse(403, { ok: false, error: { code: "IDENTITY_NOT_VERIFIED", message: "請先登入會員並完成 Email 或 Google 驗證再結帳。" } }, correlationId, req);
  }
  try {
    const merchantTradeNo = String((body as { merchantTradeNo?: string }).merchantTradeNo || "");
    const result = action === "mpg"
      ? await mpgFormForOrder({ userId: String(user.id), merchantTradeNo, env: env(), repo })
      : action === "store-map"
      ? await storeMapForm({ userId: String(user.id), merchantTradeNo, env: env(), repo })
      : action === "cod-shipment"
      ? await createCodShipment({ userId: String(user.id), merchantTradeNo, env: env(), repo })
      : action === "cvs-shipment"
      ? await createPaidCvsShipment({ userId: String(user.id), merchantTradeNo, env: env(), repo })
      : action === "manual-orders"
      ? await listManualOrders(String(user.id), repo)
      : action === "manual-ship"
      ? await noteManualShipment(String(user.id), body as Record<string, unknown>, repo)
      : await createPhysicalCheckout({ userId: String(user.id), body: body as Record<string, unknown>, env: env(), repo });
    return jsonResponse(result.status, result.body, correlationId, req);
  } catch (error) {
    const raw = thrownMessage(error);
    const code = /recipient address is invalid/i.test(raw) ? "ADDRESS_REQUIRED"
      : /not an admin|not found/i.test(raw) && action === "manual-ship" ? "NOT_ADMIN"
      : /cod unavailable/i.test(raw) ? "COD_UNAVAILABLE"
      : /insufficient stock/i.test(raw) ? "OUT_OF_STOCK"
      : /cart is empty/i.test(raw) ? "CART_EMPTY"
      : /idempotency key is stale/i.test(raw) ? "STALE_KEY"
      : /recipient (name|phone|email) is invalid/i.test(raw) ? "RECIPIENT_INVALID"
      : /not found or not enabled/i.test(raw) ? "PRODUCT_UNAVAILABLE"
      : /outside the checkout limit/i.test(raw) ? "AMOUNT_LIMIT"
      : /payment in progress/i.test(raw) ? "PAYMENT_IN_PROGRESS"
      : "CHECKOUT_FAILED";
    if (code === "CHECKOUT_FAILED") console.error(JSON.stringify({ event: "shop_physical_failed", correlationId, action, reason: raw.slice(0, 120) }));
    const messages: Record<string, string> = {
      ADDRESS_REQUIRED: "請填寫完整收件地址。",
      NOT_ADMIN: "沒有儲存。請確認這是已付款的人工寄件訂單，而且目前帳號有管理權限。",
      OUT_OF_STOCK: "商品庫存不足，請調整購物車後再試。",
      CART_EMPTY: "購物車沒有商品，請從商品頁再結帳一次。",
      COD_UNAVAILABLE: "目前無法使用超商取貨付款，請改選其他方式。",
      STALE_KEY: "idempotency key is stale",
      RECIPIENT_INVALID: "請確認收件人、手機與電子郵件格式。",
      PRODUCT_UNAVAILABLE: "購物車中有已下架的商品，請移除後再試。",
      PAYMENT_IN_PROGRESS: "你有一筆訂單的付款頁仍在有效期間。請用原本的購物車與收件資料繼續付款，或等最多 18 分鐘後再修改重送。",
      AMOUNT_LIMIT: "單筆訂單金額需在 NT$20,000 以內。",
      CHECKOUT_FAILED: /idempotency key/i.test(raw) ? "idempotency key is stale" : "系統暫時無法處理，請稍後再試。",
    };
    const message = messages[code];
    const status = code === "CHECKOUT_FAILED" ? 502 : code === "ADDRESS_REQUIRED" ? 400 : code === "NOT_ADMIN" || code === "NOT_FOUND" ? 403 : 409;
    return jsonResponse(status, { ok: false, error: { code, message } }, correlationId, req);
  }
});
