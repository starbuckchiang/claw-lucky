import { applyLogisticsNotify } from "../_shared/shop-physical-flow.mts";
import { createServiceClient } from "../_shared/supabase-clients.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const fields = Object.fromEntries(new URLSearchParams(await req.text()).entries());
  const client = createServiceClient();
  const result = await applyLogisticsNotify({
    fields,
    env: Deno.env.toObject(),
    repo: {
      async getOrderByTradeNo(merchantTradeNo: string) {
        const { data, error } = await client.from("orders").select("*").eq("merchant_trade_no", merchantTradeNo).maybeSingle();
        if (error) throw error;
        return data;
      },
      async applyShopLogisticsNotify(args: Record<string, unknown>) {
        const { data, error } = await client.rpc("apply_shop_logistics_notify", {
          p_merchant_trade_no: args.merchantTradeNo,
          p_charge_key: args.chargeKey,
          p_ret_id: args.retId,
          p_logistics_no: args.logisticsNo,
          p_label: args.label,
          p_payment_status: args.paymentStatus,
        });
        if (error) throw error;
        return data;
      },
    },
  });
  return new Response(result.body.ok ? "OK" : "FAIL", { status: result.status });
});
