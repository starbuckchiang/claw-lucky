import { handleCorsPreflight, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient, resolveAuthenticatedUser } from "../_shared/supabase-clients.ts";
import { createCodShipment, createPhysicalCheckout, mpgFormForOrder, storeMapForm } from "../_shared/shop-physical-flow.mts";

function env() {
  return Deno.env.toObject();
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
  };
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
      : await createPhysicalCheckout({ userId: String(user.id), body: body as Record<string, unknown>, env: env(), repo });
    return jsonResponse(result.status, result.body, correlationId, req);
  } catch (error) {
    const message = error instanceof Error ? error.message : "建立訂單失敗。";
    const code = /cod unavailable/i.test(message) ? "COD_UNAVAILABLE"
      : /insufficient stock/i.test(message) ? "OUT_OF_STOCK"
      : /cart is empty/i.test(message) ? "CART_EMPTY"
      : "CHECKOUT_FAILED";
    return jsonResponse(code === "CHECKOUT_FAILED" ? 502 : 409, { ok: false, error: { code, message } }, correlationId, req);
  }
});
