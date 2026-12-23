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
      : "CHECKOUT_FAILED";
    const message = code === "CART_EMPTY" ? "購物車沒有商品，請從商品頁再結帳一次。"
      : code === "COD_UNAVAILABLE" ? "目前無法使用超商取貨付款，請改選其他方式。"
      : code === "STALE_KEY" ? "idempotency key is stale"
      : raw || "建立訂單失敗。";
    const status = code === "CHECKOUT_FAILED" ? 502 : code === "ADDRESS_REQUIRED" ? 400 : code === "NOT_ADMIN" || code === "NOT_FOUND" ? 403 : 409;
    return jsonResponse(status, { ok: false, error: { code, message } }, correlationId, req);
  }
});
