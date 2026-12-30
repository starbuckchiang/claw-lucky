import {
  assertLogisticsBrowserFields,
  assertMpgBrowserFields,
  buildLogisticsForm,
  buildShopMpgFields,
  codAvailable,
  decideLogisticsPayment,
  decideShopMpg,
  logisticsLabel,
  logisticsRequestHeaders,
  openMpgPayload,
  publicOrderView,
  readSandboxConfig,
  resolveShopHosts,
  shopPublicPage,
} from "./shop-physical-newebpay.mts";
import { attemptInvoiceAfterPayment, type InvoiceGateway } from "./shop-invoice.mts";

// deno-lint-ignore no-explicit-any
type Repo = any;

function fail(status: number, code: string, message: string, extra: Record<string, unknown> = {}) {
  return { status, body: { ok: false, error: { code, message, ...extra } } };
}

function notConfigured(missing: string[]) {
  return fail(503, "SANDBOX_NOT_CONFIGURED", "付款服務暫時無法使用，請稍後再試。", { missing });
}

function checkoutClosed() {
  return fail(503, "CHECKOUT_CLOSED", "商城結帳暫停開放，請稍後再試。");
}

function cvsClosed() {
  return fail(409, "PAYMENT_UNAVAILABLE", "第一批只開放信用卡一次付清與人工郵局寄件。");
}

export async function createPhysicalCheckout(input: {
  userId: string;
  body: Record<string, unknown>;
  env: Record<string, string | undefined>;
  repo: Repo;
}) {
  const config = readSandboxConfig(input.env);
  const paymentPath = String(input.body.paymentPath || "card_manual");
  if (!config.ok || !config.hosts) return notConfigured(config.missing);
  if (!config.checkoutEnabled) return checkoutClosed();
  if (paymentPath === "card_manual") {
    const address = String(input.body.recipientAddress || "").trim();
    if (address.length < 8 || address.length > 120) return fail(400, "ADDRESS_REQUIRED", "請填寫完整收件地址。");
    const order = await input.repo.createShopManualCardCheckout({
      userId: input.userId,
      idempotencyKey: String(input.body.idempotencyKey || ""),
      recipientName: String(input.body.recipientName || ""),
      recipientPhone: String(input.body.recipientPhone || ""),
      recipientEmail: String(input.body.recipientEmail || ""),
      recipientAddress: address,
    });
    return {
      status: 200,
      body: {
        ok: true,
        data: {
          ...order,
          invoiceStatus: "發票待處理",
        },
      },
    };
  }
  return fail(409, "PAYMENT_UNAVAILABLE", "第一批只開放信用卡一次付清與人工郵局寄件。");
}

export async function mpgFormForOrder(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  now?: number;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return notConfigured(config.missing);
  if (!config.checkoutEnabled) return checkoutClosed();
  const order = await input.repo.getOwnOrder(input.userId, input.merchantTradeNo);
  if (!order) return fail(404, "NOT_FOUND", "找不到這筆訂單。");
  if (order.payment_method !== "CREDIT") return fail(409, "NOT_CARD", "這筆不是信用卡預付訂單。");
  if (order.payment_status !== "unpaid") return fail(409, "NOT_PAYABLE", "這筆訂單不能再付款。");
  if (config.environment === "production" && order.fulfillment_channel !== "physical_manual") return cvsClosed();
  const now = input.now || Math.floor(Date.now() / 1000);
  let tradeLimit: number | undefined;
  if (order.stock_released_at) return fail(409, "RESERVATION_EXPIRED", "這筆訂單已逾時，請重新建立訂單。");
  if (order.reserved_until) {
    const remaining = Math.floor(Date.parse(String(order.reserved_until)) / 1000) - now;
    if (!Number.isFinite(remaining) || remaining < 60) return fail(409, "RESERVATION_EXPIRED", "這筆訂單已逾時，請重新建立訂單。");
    tradeLimit = remaining;
    if (typeof input.repo.openShopMpgWindow === "function") {
      tradeLimit = Number(await input.repo.openShopMpgWindow(input.userId, String(order.merchant_trade_no)));
      if (!(tradeLimit >= 60)) return fail(409, "RESERVATION_EXPIRED", "這筆訂單已逾時，請重新建立訂單。");
    }
  }
  if (order.fulfillment_channel === "physical_cvs" && !order.pickup_store_id) {
    return fail(409, "STORE_REQUIRED", "請先選擇取貨門市。");
  }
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
    timeStamp: now,
    tradeLimit,
  });
  if (!assertMpgBrowserFields(fields)) return fail(500, "NEWEBPAY_CONFIG", "付款欄位不完整。");
  if (resolveShopHosts(config.environment)?.mpg !== config.hosts.mpg) return fail(500, "NEWEBPAY_ENV", "NewebPay gateway mismatch.");
  return { status: 200, body: { ok: true, data: { gateway: config.hosts.mpg, fields, view: publicOrderView(order) } } };
}

const STORE_MAP_ERRORS: Record<string, string> = {
  "4103": "藍新拒絕了門市地圖的 HashData。請確認 Sandbox 的 NEWEBPAY_MERCHANT_ID、NEWEBPAY_HASH_KEY、NEWEBPAY_HASH_IV 是同一組商店資料。",
  "4104": "藍新無法解開這次門市地圖資料。請確認 Sandbox 的 NEWEBPAY_MERCHANT_ID、NEWEBPAY_HASH_KEY、NEWEBPAY_HASH_IV 是同一組商店資料。",
  "2100": "藍新拒絕了門市地圖的資料格式。",
  "1102": "藍新找不到這間合作商店。請確認 Sandbox 的 NEWEBPAY_MERCHANT_ID。",
  "1104": "這間 Sandbox 商店尚未啟用對應的超商物流。",
};

export async function storeMapForm(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  now?: number;
  fetchImpl?: typeof fetch;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  if (config.environment === "production") return cvsClosed();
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
  const action = `${config.hosts.logistic}/storeMap`;
  const headers = logisticsRequestHeaders(config.ubn) || { "content-type": "application/x-www-form-urlencoded" };
  const probe = await (input.fetchImpl || fetch)(action, {
    method: "POST",
    headers,
    body: new URLSearchParams(fields),
    redirect: "manual",
  });
  const statusCode = storeMapStatus(await probe.text());
  if (statusCode && statusCode !== "SUCCESS") {
    return fail(502, `NEWEBPAY_${statusCode}`, STORE_MAP_ERRORS[statusCode] || `藍新門市地圖沒有開啟（${statusCode}）。`);
  }
  return {
    status: 200,
    body: { ok: true, data: { action, fields } },
  };
}

function storeMapStatus(body: string): string | null {
  const trimmed = body.replace(/^\uFEFF/, "").trimStart();
  const jsonAt = trimmed.indexOf("{");
  if (jsonAt < 0 || jsonAt > 20) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(jsonAt)) as { Status?: unknown };
    const status = String(parsed.Status || "");
    return /^[A-Za-z0-9_]{1,12}$/.test(status) ? status : "FAILED";
  } catch (_error) {
    return null;
  }
}

export async function applyMpgNotify(input: {
  fields: Record<string, string>;
  env: Record<string, string | undefined>;
  repo: Repo;
  invoiceGateway?: InvoiceGateway;
  now?: string;
  fetchImpl?: typeof fetch;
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
  if (
    decision.hint === "success"
    && applied.payment_status === "paid"
    && order.fulfillment_channel === "physical_cvs"
    && String(order.logistics_trade_type) === "3"
    && order.pickup_store_id
    && !order.logistics_trade_no
  ) {
    await createShipmentOnce({
      order: { ...order, payment_status: "paid" },
      env: input.env,
      repo: input.repo,
      fetchImpl: input.fetchImpl,
    });
  }
  await attemptInvoiceAfterPayment({
    merchantTradeNo: decision.merchantOrderNo,
    paymentStatus: applied.payment_status,
    env: input.env,
    repo: input.repo,
    gateway: input.invoiceGateway,
    now: input.now,
  });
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
    return fail(502, String(created.reason || "SHIPMENT_FAILED"), "取貨付款寄件尚未建立。這筆訂單仍未收款。");
  }
  return { status: 200, body: { ok: true, data: { ...created, invoiceStatus: "發票待處理", paymentStatus: "cod_awaiting_pickup" } } };
}

export async function createPaidCvsShipment(input: {
  userId: string;
  merchantTradeNo: string;
  env: Record<string, string | undefined>;
  repo: Repo;
  fetchImpl?: typeof fetch;
  now?: number;
}) {
  const config = readSandboxConfig(input.env);
  if (!config.ok || !config.hosts) return fail(503, "SANDBOX_NOT_CONFIGURED", "Sandbox NewebPay is not configured.", { missing: config.missing });
  if (config.environment === "production") return cvsClosed();
  const order = await input.repo.getOwnOrder(input.userId, input.merchantTradeNo);
  if (!order) return fail(404, "NOT_FOUND", "找不到這筆訂單。");
  if (order.fulfillment_channel === "physical_manual") {
    return fail(409, "MANUAL_SHIP", "郵局寄件不會建立超商物流。");
  }
  if (order.fulfillment_channel !== "physical_cvs" || String(order.logistics_trade_type) !== "3" || order.payment_method === "CVS_COD") {
    return fail(409, "NOT_CVS_PREPAY", "這筆不是超商取貨、線上付款訂單。");
  }
  if (order.payment_status !== "paid") return fail(409, "NOT_PAID", "請先完成線上付款再建立寄件。");
  if (!order.pickup_store_id) return fail(409, "STORE_REQUIRED", "請先選擇取貨門市。");
  if (order.logistics_trade_no) {
    return {
      status: 200,
      body: { ok: true, data: { duplicate: true, logisticsTradeNo: order.logistics_trade_no, logisticsNo: order.logistics_no || "" } },
    };
  }
  const created = await createShipmentOnce({ order, env: input.env, repo: input.repo, fetchImpl: input.fetchImpl, now: input.now });
  if (created && created.created === false) {
    return fail(502, String(created.reason || "SHIPMENT_FAILED"), "超商寄件尚未建立。款項已收到，物流還未送出。");
  }
  return { status: 200, body: { ok: true, data: created } };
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
  if (config.environment === "production") return { created: false, reason: "CVS_UNAVAILABLE" };
  const tradeType = String(input.order.logistics_trade_type || "");
  if (tradeType === "1" && !config.codEnabled) return { created: false, reason: "COD_UNAVAILABLE" };
  if (tradeType === "3" && input.order.payment_status !== "paid") return { created: false, reason: "UNPAID" };
  const headers = logisticsRequestHeaders(config.ubn);
  if (!headers) return { created: false, reason: "MISSING_UBN" };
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
    headers,
    body: new URLSearchParams(fields),
  });
  const httpStatus = Number(response.status ?? 200);
  const text = await response.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = JSON.parse(text) as Record<string, unknown>;
  } catch (_error) {
    parsed = {};
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    return {
      created: false,
      reason: "HTTP_ERROR",
      httpStatus,
      newebpayStatus: parsed.Status ? String(parsed.Status) : "",
    };
  }
  if (!text.trim()) return { created: false, reason: "EMPTY_RESPONSE", httpStatus };
  if (!parsed.Status) return { created: false, reason: "BAD_RESPONSE", httpStatus };
  if (parsed.Status !== "SUCCESS") return { created: false, reason: String(parsed.Status || "FAILED"), httpStatus };
  const plain = await openLogisticsInner(parsed, config.hashKey, config.hashIV);
  const tradeNo = String(plain?.TradeNo || "");
  const lgsNo = String(plain?.LgsNo || "");
  if (!tradeNo) return { created: false, reason: "MISSING_TRADE" };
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
  invoiceGateway?: InvoiceGateway;
  now?: string;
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
  await attemptInvoiceAfterPayment({
    merchantTradeNo: data.MerchantOrderNo,
    paymentStatus: decision.collected ? applied.payment_status : "",
    env: input.env,
    repo: input.repo,
    gateway: input.invoiceGateway,
    now: input.now,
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
