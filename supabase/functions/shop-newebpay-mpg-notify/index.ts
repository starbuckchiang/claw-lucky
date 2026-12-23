import { applyMpgNotify } from "../_shared/shop-physical-flow.mts";
import { invoicePersistence } from "../_shared/shop-invoice.mts";
import { createServiceClient } from "../_shared/supabase-clients.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const fields = Object.fromEntries(new URLSearchParams(await req.text()).entries());
  const client = createServiceClient();
  const result = await applyMpgNotify({
    fields,
    env: Deno.env.toObject(),
    repo: {
      async getOrderByTradeNo(merchantTradeNo: string) {
        const { data, error } = await client.from("orders").select("*").eq("merchant_trade_no", merchantTradeNo).maybeSingle();
        if (error) throw error;
        return data;
      },
      async applyShopMpgNotify(args: Record<string, unknown>) {
        const { data, error } = await client.rpc("apply_shop_mpg_notify", {
          p_merchant_trade_no: args.merchantTradeNo,
          p_charge_key: args.chargeKey,
          p_hint: args.hint,
          p_amount: args.amount,
          p_trade_no: args.tradeNo,
        });
        if (error) throw error;
        return data;
      },
      ...invoicePersistence(client),
      async markShopLogisticsCreated(args: Record<string, unknown>) {
        const { data, error } = await client.rpc("mark_shop_logistics_created", {
          p_merchant_trade_no: args.merchantTradeNo,
          p_logistics_trade_no: args.logisticsTradeNo,
          p_logistics_no: args.logisticsNo,
        });
        if (error) throw error;
        return data;
      },
    },
  });
  return new Response(result.body.ok ? "OK" : "FAIL", { status: result.status });
});
