import { openMpgPayload, readSandboxConfig } from "../_shared/shop-physical-newebpay.mts";
import { returnRedirect } from "../_shared/shop-physical-flow.mts";

Deno.serve(async (req) => {
  const env = Deno.env.toObject();
  const fields: Record<string, string> = {};
  if (req.method === "POST" && (req.headers.get("content-type") || "").toLowerCase().includes("multipart/form-data")) {
    for (const [key, value] of (await req.formData()).entries()) if (typeof value === "string") fields[key] = value;
  } else {
    const params = req.method === "POST" ? new URLSearchParams(await req.text()) : new URL(req.url).searchParams;
    Object.assign(fields, Object.fromEntries(params.entries()));
  }
  let merchantTradeNo = String(fields.MerchantOrderNo || "");
  if (!merchantTradeNo && fields.TradeInfo) {
    const config = readSandboxConfig(env);
    if (!config.ok) return new Response("付款設定不足，尚未核對付款。", { status: 503 });
    const payload = await openMpgPayload(fields, config.hashKey, config.hashIV, config.merchantId);
    const result = payload && typeof payload.Result === "object" && payload.Result
      ? payload.Result as Record<string, unknown>
      : payload;
    merchantTradeNo = String(result?.MerchantOrderNo || "");
  }
  const location = returnRedirect(env, merchantTradeNo);
  if (!location) return new Response("付款結果尚未核對。請回到訂單頁，不要把這個畫面當成已付款。", { status: 400 });
  return new Response(null, { status: 303, headers: { Location: location } });
});
