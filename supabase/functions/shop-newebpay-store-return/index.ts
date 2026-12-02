import { readSandboxConfig, tradeSha, decryptHex } from "../_shared/shop-physical-newebpay.mts";
import { returnRedirect } from "../_shared/shop-physical-flow.mts";
import { createServiceClient } from "../_shared/supabase-clients.ts";

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response("method", { status: 405 });
  const config = readSandboxConfig(Deno.env.toObject());
  const fields = Object.fromEntries(new URLSearchParams(await req.text()).entries());
  const cipher = fields.EncryptData_ || fields.EncryptData || "";
  const hash = fields.HashData_ || fields.HashData || "";
  if (!config.ok || !cipher || await tradeSha(cipher, config.hashKey, config.hashIV) !== hash) {
    return new Response("門市回傳簽章無法驗證，尚未儲存門市。", { status: 400 });
  }
  const plain = await decryptHex(cipher, config.hashKey, config.hashIV);
  const data = (() => {
    const trimmed = String(plain || "").trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed) as Record<string, unknown>;
        const result = parsed.Result && typeof parsed.Result === "object"
          ? parsed.Result as Record<string, unknown>
          : parsed;
        return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, String(value ?? "")]));
      } catch (_error) {
        return {} as Record<string, string>;
      }
    }
    return Object.fromEntries(new URLSearchParams(trimmed).entries());
  })();
  if (!data.MerchantOrderNo || !data.StoreID) return new Response("門市資料不完整。", { status: 400 });
  const client = createServiceClient();
  const { error } = await client.rpc("save_shop_pickup_store", {
    p_merchant_trade_no: data.MerchantOrderNo,
    p_store_id: data.StoreID,
    p_store_name: data.StoreName || "",
    p_store_addr: data.StoreAddr || "",
    p_store_tel: data.StoreTel || "",
    p_ship_type: data.ShipType || "",
  });
  if (error) return new Response("門市尚未寫入訂單。", { status: 409 });
  const location = returnRedirect(Deno.env.toObject(), data.MerchantOrderNo);
  if (!location) return new Response("門市已核對，請回到結帳頁。", { status: 200 });
  const next = location.replace("shop_pay_return.html", "shop_pay_checkout.html");
  return new Response(null, { status: 303, headers: { Location: next } });
});
