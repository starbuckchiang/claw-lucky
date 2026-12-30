import { applyMpgNotify } from "../_shared/shop-physical-flow.mts";
import { invoicePersistence, probeInvoiceGateway } from "../_shared/shop-invoice.mts";
import { buildShopMpgFields, readSandboxConfig } from "../_shared/shop-physical-newebpay.mts";
import { createServiceClient } from "../_shared/supabase-clients.ts";

async function digest(value: string) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)));
}

async function sameSecret(a: string, b: string) {
  const [x, y] = await Promise.all([digest(a), digest(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i += 1) diff |= x[i] ^ y[i];
  return diff === 0;
}

// Operator self-check. Creates no order, sends nothing to NewebPay, issues no invoice.
async function selfCheck(req: Request) {
  const env = Deno.env.toObject();
  const token = String(env.INVOICE_GATEWAY_TOKEN || "");
  if (!token || !(await sameSecret(req.headers.get("authorization") || "", `Bearer ${token}`))) {
    return new Response("method", { status: 405 });
  }
  const config = readSandboxConfig(env);
  const notifyUrl = `${env.SUPABASE_URL}/functions/v1/shop-newebpay-mpg-notify`;
  const returnUrl = `${env.SUPABASE_URL}/functions/v1/shop-newebpay-mpg-return`;
  let signing = false;
  if (config.ok) {
    try {
      await buildShopMpgFields({
        merchantId: config.merchantId, hashKey: config.hashKey, hashIV: config.hashIV,
        merchantOrderNo: "SELFCHECK", amount: 60, itemDesc: "self check", email: "",
        notifyUrl, returnUrl, timeStamp: Math.floor(Date.now() / 1000),
      });
      signing = true;
    } catch (_error) {
      signing = false;
    }
  }
  const { error } = await createServiceClient().from("orders").select("id,fulfillment_channel,invoice_no").limit(1);
  const gateway = await probeInvoiceGateway(env);
  const ok = config.ok && signing && !error && gateway.ok;
  return Response.json({
    ok,
    environment: config.environment,
    missing: config.missing,
    checkoutEnabled: config.checkoutEnabled,
    codEnabled: config.codEnabled,
    mpg: config.hosts?.mpg || "",
    origin: config.origin,
    notifyUrl,
    returnUrl,
    signing,
    database: !error,
    gateway,
  }, { status: ok ? 200 : 503, headers: { "cache-control": "no-store" } });
}

async function readFields(req: Request): Promise<Record<string, string>> {
  if ((req.headers.get("content-type") || "").toLowerCase().includes("multipart/form-data")) {
    const out: Record<string, string> = {};
    for (const [key, value] of (await req.formData()).entries()) if (typeof value === "string") out[key] = value;
    return out;
  }
  return Object.fromEntries(new URLSearchParams(await req.text()).entries());
}

Deno.serve(async (req) => {
  if (req.method === "GET" && new URL(req.url).pathname.endsWith("/self-check")) return selfCheck(req);
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const fields = await readFields(req);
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
