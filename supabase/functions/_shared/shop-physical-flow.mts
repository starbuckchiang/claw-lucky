import {
  assertLogisticsBrowserFields,
  assertMpgBrowserFields,
  buildLogisticsForm,
  buildShopMpgFields,
  codAvailable,
  decideLogisticsPayment,
  decideShopMpg,
  logisticsLabel,
  logisticsResponseContentType,
  openMpgPayload,
  parseLogisticsCreateShipmentJson,
  publicOrderView,
  readSandboxConfig,
  resolveShopHosts,
  shopPublicPage,
} from "./shop-physical-newebpay.mts";

// deno-lint-ignore no-explicit-any
type Repo = any;

function fail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { status, body: { ok: false, error: { code, message, ...extra } } };
}

export async function createPhysicalCheckout(input: {
  userId: string;
  body: Record<string, unknown>;
  env: Record<string, string | undefined>;
  repo: Repo;
}) {
  const config = readSandboxConfig(input.env);
  const paymentPath = String(input.body.paymentPath || "card_cvs_nopay");
  const cod = codAvailable(config);
  if (paymentPath === "cvs_cod" && !cod.ok) return fail(409, "COD_UNAVAILABLE", cod.reason);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  const order = await input.repo.createShopPhysicalCheckout({
    userId: input.userId,
    idempotencyKey: String(input.body.idempotencyKey || ""),
    paymentPath,
    shipType: String(input.body.shipType || ""),
    recipientName: String(input.body.recipientName || ""),
    recipientPhone: String(input.body.recipientPhone || ""),
    recipientEmail: String(input.body.recipientEmail || ""),
    codEnabled: config.codEnabled,
  });
  return {
    status: 200,
    body: {
      ok: true,
      data: {
        ...order,
        gateway: config.hosts.mpg,
        logisticBase: config.hosts.logistic,
        cod,
        invoiceStatus: "發票待處理",
      },
    },
  };
}

export async function mpgFormForOrder(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  now?: number;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  const order = await input.repo.getOwnOrder(input.userId, input.merchantTradeNo);
  if (!order) return fail(404, "NOT_FOUND", "找不到這筆訂單。");
  if (order.payment_method !== "CREDIT") return fail(409, "NOT_CARD", "這筆不是信用卡預付訂單。");
  if (order.payment_status !== "unpaid") return fail(409, "NOT_PAYABLE", "這筆訂單不能再付款。");
  if (!order.pickup_store_id) return fail(409, "STORE_REQUIRED", "請先從藍新門市地圖選取門市。");
  const amount = Number(order.total_amount);
  const fields = await buildShopMpgFields({
    merchantId: config.merchantId,
    hashKey: config.hashKey,
    hashIV: config.hashIV,
    merchantOrderNo: String(order.merchant_trade_no),
    amount,
    itemDesc: "Claw Lucky shop",
    email: String(order.recipient_email || ""),
    notifyUrl: `${input.env.SUPABASE_URL}/functions/v1/shop-newebpay-mpg-notify`,
    returnUrl: `${input.env.SUPABASE_URL}/functions/v1/shop-newebpay-mpg-return`,
    timeStamp: input.now || Math.floor(Date.now() / 1000),
  });
  if (!assertMpgBrowserFields(fields)) return fail(500, "NEWEBPAY_CONFIG", "付款欄位不完整。");
  if (resolveShopHosts("sandbox")?.mpg !== config.hosts.mpg) return fail(500, "NEWEBPAY_ENV", "Sandbox gateway mismatch.");
  return { status: 200, body: { ok: true, data: { gateway: config.hosts.mpg, fields, view: publicOrderView(order) } } };
}

export async function storeMapForm(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  now?: number;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  const order = await input.repo.getOwnOrder(input.userId, input.merchantTradeNo);
  if (!order || order.payment_status !== "unpaid") return fail(409, "NOT_PAYABLE", "這筆訂單不能再選門市。");
  const fields = await buildLogisticsForm({
    merchantId: config.merchantId,
    hashKey: config.hashKey,
    hashIV: config.hashIV,
    inner: {
      MerchantOrderNo: String(order.merchant_trade_no),
      LgsType: "C2C",
      ShipType: String(order.ship_type),
      ReturnURL: `${input.env.SUPABASE_URL}/functions/v1/shop-newebpay-store-return`,
      TimeStamp: String(input.now || Math.floor(Date.now() / 1000)),
    },
  });
  if (!assertLogisticsBrowserFields(fields)) return fail(500, "NEWEBPAY_CONFIG", "門市地圖欄位不完整。");
  return {
    status: 200,
    body: { ok: true, data: { action: `${config.hosts.logistic}/storeMap`, fields } },
  };
}

export async function applyMpgNotify(input: {
  fields: Record<string, string>;
  env: Record<string, string | undefined>;
  repo: Repo;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  const payload = await openMpgPayload(input.fields, config.hashKey, config.hashIV, config.merchantId);
  if (!payload) return fail(400, "BAD_SIGNATURE", "通知簽章無法驗證。");
  const merchantOrderNo = String((payload.Result as { MerchantOrderNo?: string } | undefined)?.MerchantOrderNo || payload.MerchantOrderNo || "");
  const order = await input.repo.getOrderByTradeNo(merchantOrderNo);
  if (!order) return fail(404, "NOT_FOUND", "找不到訂單。");
  const decision = decideShopMpg(payload, config.merchantId, Number(order.total_amount));
  if (!decision) return fail(400, "BAD_PAYLOAD", "通知內容無法讀取。");
  const applied = await input.repo.applyShopMpgNotify({
    merchantTradeNo: decision.merchantOrderNo,
    chargeKey: decision.chargeKey,
    hint: decision.hint,
    amount: decision.amount,
    tradeNo: decision.tradeNo,
  });
  if (decision.hint === "success" && applied.payment_status === "paid" && !applied.duplicate && order.pickup_store_id && !order.logistics_trade_no) {
    await createShipmentOnce({ order: { ...order, payment_status: "paid" }, env: input.env, repo: input.repo });
  }
  return { status: 200, body: { ok: true, data: { paymentStatus: applied.payment_status, duplicate: Boolean(applied.duplicate) } } };
}

export async function createCodShipment(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  fetchImpl?: typeof fetch;
  now?: number;
}) {
  const config = readSandboxConfig(input.env);
  const cod = codAvailable(config);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  if (!cod.ok) return fail(409, "COD_UNAVAILABLE", cod.reason);
  const order = await input.repo.getOwnOrder(input.userId, input.merchantTradeNo);
  if (!order) return fail(404, "NOT_FOUND", "找不到這筆訂單。");
  if (String(order.logistics_trade_type) !== "1" || order.payment_method !== "CVS_COD") {
    return fail(409, "NOT_COD", "這筆不是超商取貨付款訂單。");
  }
  if (order.logistics_trade_no) {
    return {
      status: 200,
      body: { ok: true, data: { duplicate: true, logisticsTradeNo: order.logistics_trade_no, logisticsNo: order.logistics_no || "" } },
    };
  }
  if (!order.pickup_store_id) return fail(409, "STORE_REQUIRED", "請先從藍新門市地圖選取門市。");
  if (order.payment_status !== "unpaid") return fail(409, "NOT_PAYABLE", "這筆取貨付款訂單不能再建立寄件。");
  const created = await createShipmentOnce({ order, env: input.env, repo: input.repo, fetchImpl: input.fetchImpl, now: input.now });
  if (created && created.created === false) {
    return fail(502, String(created.reason || "SHIPMENT_FAILED"), "取貨付款寄件尚未建立。這筆訂單仍未收款。", {
      httpStatus: created.httpStatus,
      contentType: created.contentType,
      parseFormat: created.parseFormat,
      newebpayStatus: created.newebpayStatus,
    });
  }
  return { status: 200, body: { ok: true, data: { ...created, invoiceStatus: "發票待處理", paymentStatus: "cod_awaiting_pickup" } } };
}

export async function createShipmentOnce(input: {
  order: Record<string, unknown>;
  env: Record<string, string | undefined>;
  repo: Repo;
  fetchImpl?: typeof fetch;
  now?: number;
}) {
  if (input.order.logistics_trade_no) {
    return { duplicate: true, logisticsTradeNo: input.order.logistics_trade_no };
  }
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return { created: false, missing: config.missing };
  const tradeType = String(input.order.logistics_trade_type || "");
  if (tradeType === "1" && !config.codEnabled) return { created: false, reason: "COD_UNAVAILABLE" };
  if (tradeType === "3" && input.order.payment_status !== "paid") return { created: false, reason: "UNPAID" };
  const fields = await buildLogisticsForm({
    merchantId: config.merchantId,
    hashKey: config.hashKey,
    hashIV: config.hashIV,
    inner: {
      MerchantOrderNo: String(input.order.merchant_trade_no),
      TradeType: tradeType,
      UserName: String(input.order.recipient_name || ""),
      UserTel: String(input.order.recipient_phone || ""),
      UserEmail: String(input.order.recipient_email || ""),
      StoreID: String(input.order.pickup_store_id || ""),
      Amt: String(Number(input.order.total_amount)),
      NotifyURL: `${input.env.SUPABASE_URL}/functions/v1/shop-newebpay-logistics-notify`,
      ItemDesc: "Claw Lucky shop",
      LgsType: "C2C",
      ShipType: String(input.order.ship_type || ""),
      TimeStamp: String(input.now || Math.floor(Date.now() / 1000)),
    },
  });
  const fetchImpl = input.fetchImpl || fetch;
  const response = await fetchImpl(`${config.hosts.logistic}/createShipment`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields),
  });
  const httpStatus = Number(response.status ?? 200);
  const contentType = logisticsResponseContentType(response.headers);
  const text = await response.text();
  const parsed = parseLogisticsCreateShipmentJson(text);
  const diag = {
    httpStatus,
    contentType,
    parseFormat: parsed.format,
    newebpayStatus: parsed.newebpayStatus,
    messagePreview: parsed.messagePreview,
  };
  console.error(JSON.stringify({ event: "newebpay_create_shipment", ...diag }));
  const httpFailed = httpStatus < 200 || httpStatus >= 300;
  if (httpFailed && !parsed.ok) {
    return { created: false, reason: parsed.format === "json" ? parsed.reason : "HTTP_ERROR", ...diag };
  }
  if (!parsed.ok || !parsed.payload) return { created: false, reason: parsed.reason || "BAD_RESPONSE", ...diag };
  const plain = await openLogisticsInner(parsed.payload, config.hashKey, config.hashIV);
  const tradeNo = String(plain?.TradeNo || "");
  const lgsNo = String(plain?.LgsNo || "");
  if (!tradeNo) return { created: false, reason: "MISSING_TRADE", ...diag };
  return input.repo.markShopLogisticsCreated({
    merchantTradeNo: String(input.order.merchant_trade_no),
    logisticsTradeNo: tradeNo,
    logisticsNo: lgsNo,
  });
}

function plainRecord(plain: string): Record<string, string> {
  const trimmed = plain.trim();
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      const result = parsed.Result && typeof parsed.Result === "object"
        ? parsed.Result as Record<string, unknown>
        : parsed;
      return Object.fromEntries(Object.entries(result).map(([key, value]) => [key, String(value ?? "")]));
    } catch (_error) {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(trimmed).entries());
}

async function openLogisticsInner(payload: Record<string, unknown>, hashKey: string, hashIV: string) {
  const cipher = String(payload.EncryptData || "");
  const hash = String(payload.HashData || "");
  const { tradeSha, decryptHex } = await import("./shop-physical-newebpay.mts");
  if (!cipher || !hash || await tradeSha(cipher, hashKey, hashIV) !== hash) return null;
  const plain = await decryptHex(cipher, hashKey, hashIV);
  if (!plain) return null;
  return plainRecord(plain);
}

export async function applyLogisticsNotify(input: {
  fields: Record<string, string>;
  env: Record<string, string | undefined>;
  repo: Repo;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  const cipher = input.fields.EncryptData_ || input.fields.EncryptData || "";
  const hash = input.fields.HashData_ || input.fields.HashData || "";
  const { tradeSha, decryptHex } = await import("./shop-physical-newebpay.mts");
  if (!cipher || await tradeSha(cipher, config.hashKey, config.hashIV) !== hash) {
    return fail(400, "BAD_SIGNATURE", "物流通知簽章無法驗證。");
  }
  const plain = await decryptHex(cipher, config.hashKey, config.hashIV);
  if (!plain) return fail(400, "BAD_SIGNATURE", "物流通知無法解密。");
  const data = plainRecord(plain);
  const order = await input.repo.getOrderByTradeNo(data.MerchantOrderNo || "");
  if (!order) return fail(404, "NOT_FOUND", "找不到訂單。");
  const decision = decideLogisticsPayment({
    retId: data.RetId || data.Retld || "",
    tradeType: String(order.logistics_trade_type || data.TradeType || ""),
    cardAlreadyPaid: order.payment_status === "paid" || order.payment_status === "cod_collected",
  });
  const applied = await input.repo.applyShopLogisticsNotify({
    merchantTradeNo: data.MerchantOrderNo,
    chargeKey: `lgs:${data.MerchantOrderNo}:${data.RetId || data.Retld}:${data.EventTime || data.LgsNo || "na"}`,
    retId: data.RetId || data.Retld || "",
    logisticsNo: data.LgsNo || "",
    label: decision.logisticsStatus || logisticsLabel(data.RetId || ""),
    paymentStatus: decision.paymentStatus,
  });
  return { status: 200, body: { ok: true, data: applied } };
}

const RETURN_PAGES = new Set(["shop_pay_return.html", "shop_pay_checkout.html"]);

export function returnRedirect(
  env: Record<string, string | undefined>,
  merchantTradeNo: string,
  page = "shop_pay_return.html",
): string | null {
  const config = readSandboxConfig(env);
  if (!config.ok || !config.origin || !RETURN_PAGES.has(page)) return null;
  if (!/^[A-Za-z0-9_]{1,30}$/.test(merchantTradeNo)) return null;
  return shopPublicPage(config.origin, page, { merchantTradeNo });
}
