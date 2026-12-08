/**
 * Day 2 physical-goods NewebPay helpers.
 * Sandbox hosts are selected only when NEWEBPAY_ENV is exactly "sandbox".
 * Production hosts are named so they are never inferred from a URL prefix,
 * and this module refuses to return them.
 * HashKey / HashIV are arguments, never constants.
 */

export const MPG_VERSION = "2.0";
export const LOGISTICS_VERSION = "1.0";
export const RESERVATION_MINUTES = 30;

const HOSTS = {
  sandbox: {
    mpg: "https://ccore.newebpay.com/MPG/mpg_gateway",
    logistic: "https://ccore.newebpay.com/API/Logistic",
  },
  production: {
    mpg: "https://core.newebpay.com/MPG/mpg_gateway",
    logistic: "https://core.newebpay.com/API/Logistic",
  },
} as const;

export function resolveShopHosts(environment: unknown): { mpg: string; logistic: string } | null {
  if (String(environment ?? "").trim().toLowerCase() !== "sandbox") return null;
  return HOSTS.sandbox;
}

export function phpUrlEncode(value: string): string {
  return encodeURIComponent(String(value))
    .replace(/[!'()*~]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");
}

export function phpQuery(fields: Record<string, string>): string {
  return Object.keys(fields)
    .map((key) => `${phpUrlEncode(key)}=${phpUrlEncode(fields[key] ?? "")}`)
    .join("&");
}

/**
 * Logistics EncryptData_ plaintext. NewebPay decrypts then JSON.parse;
 * a query-string body is reported as a HashKey/HashIV error.
 * MPG TradeInfo still uses phpQuery, not this helper.
 */
export function logisticsInnerJson(fields: Record<string, string>): string {
  return JSON.stringify(fields);
}

function rawBytes(value: string): Uint8Array {
  return new TextEncoder().encode(value);
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function pkcs7Pad(data: Uint8Array, blockSize: number): Uint8Array {
  const pad = blockSize - (data.length % blockSize);
  const out = new Uint8Array(data.length + pad);
  out.set(data);
  out.fill(pad, data.length);
  return out;
}

async function importAes(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  const raw = rawBytes(secret);
  if (raw.length !== 32) throw new Error("NEWEBPAY_CONFIG");
  return crypto.subtle.importKey("raw", raw, { name: "AES-CBC" }, false, usages);
}

/**
 * AES-256-CBC, lowercase hex.
 * MPG TradeInfo uses a 32-byte PKCS7 pad.
 * Logistics EncryptData uses OpenSSL's default 16-byte PKCS7 pad.
 */
export async function encryptHex(
  plain: string,
  hashKey: string,
  hashIV: string,
  blockSize = 32,
): Promise<string> {
  if (blockSize !== 16 && blockSize !== 32) throw new Error("NEWEBPAY_CONFIG");
  const ivBytes = rawBytes(hashIV);
  if (ivBytes.length !== 16) throw new Error("NEWEBPAY_CONFIG");
  const key = await importAes(hashKey, ["encrypt"]);
  const padded = pkcs7Pad(rawBytes(plain), blockSize);
  const out = new Uint8Array(padded.length);
  let iv = ivBytes;
  for (let offset = 0; offset < padded.length; offset += 16) {
    const block = padded.subarray(offset, offset + 16);
    const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-CBC", iv }, key, block));
    const cipher = encrypted.subarray(0, 16);
    out.set(cipher, offset);
    iv = cipher;
  }
  return bytesToHex(out);
}

export function encryptLogisticsHex(plain: string, hashKey: string, hashIV: string): Promise<string> {
  return encryptHex(plain, hashKey, hashIV, 16);
}

export async function decryptHex(hex: string, hashKey: string, hashIV: string): Promise<string | null> {
  const data = new Uint8Array(hex.length / 2);
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0) return null;
  for (let i = 0; i < data.length; i += 1) data[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  if (!data.length || data.length % 16 !== 0) return null;
  const ivBytes = rawBytes(hashIV);
  if (ivBytes.length !== 16) return null;
  const key = await importAes(hashKey, ["encrypt", "decrypt"]);
  const last = data.slice(data.length - 16);
  const extra = new Uint8Array(await crypto.subtle.encrypt(
    { name: "AES-CBC", iv: last },
    key,
    new Uint8Array(16).fill(16),
  ));
  const combined = new Uint8Array(data.length + 16);
  combined.set(data);
  combined.set(extra.subarray(0, 16), data.length);
  let plain: Uint8Array;
  try {
    plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-CBC", iv: ivBytes }, key, combined));
  } catch (_error) {
    return null;
  }
  const count = plain[plain.length - 1];
  if (count < 1 || count > 32 || count > plain.length) return null;
  for (let i = 1; i <= count; i += 1) {
    if (plain[plain.length - i] !== count) return null;
  }
  return new TextDecoder().decode(plain.subarray(0, plain.length - count));
}

/** Official logistics manual: SHA256("HashKey={key}&{cipher}&HashIV={iv}") uppercase. */
export async function tradeSha(cipher: string, hashKey: string, hashIV: string): Promise<string> {
  const text = `HashKey=${hashKey}&${cipher}&HashIV=${hashIV}`;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", rawBytes(text)));
  return bytesToHex(digest).toUpperCase();
}

/**
 * SHOP_PUBLIC_ORIGIN is the public site base URL. It may include a path,
 * for example https://starbuckchiang.github.io/claw-lucky on GitHub Pages.
 * It is not a CORS origin: Access-Control-Allow-Origin stays scheme, host,
 * and port, and this value is never copied into that header. Return pages
 * are built only from this configured base plus a fixed HTML file name.
 */
export function normalizeShopPublicOrigin(value: string): string | null {
  const raw = String(value ?? "").trim();
  if (!raw || /[\s\\]/.test(raw) || raw.includes("..") || /%2e/i.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch (_error) {
    return null;
  }
  if (url.username || url.password || url.search || url.hash) return null;
  const localHttp = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !localHttp) return null;
  if (!/^[a-z0-9.-]+$/i.test(url.hostname)) return null;
  const segments = url.pathname.split("/").filter((segment) => segment.length > 0);
  if (segments.some((segment) => segment === "." || segment === ".." || !/^[A-Za-z0-9._~-]+$/.test(segment))) return null;
  const port = url.port ? `:${url.port}` : "";
  const path = segments.length ? `/${segments.join("/")}` : "";
  return `${url.protocol}//${url.hostname}${port}${path}`;
}

export function shopPublicPage(base: string, page: string, params: Record<string, string> = {}): string | null {
  const normalized = normalizeShopPublicOrigin(base);
  if (!normalized || !/^[A-Za-z0-9_-]+\.html$/.test(page)) return null;
  const directory = new URL(`${normalized}/`);
  const next = new URL(page, directory);
  const expected = `${directory.pathname}${page}`.replace(/\/{2,}/g, "/");
  if (next.origin !== directory.origin || next.pathname !== expected || next.username || next.password) return null;
  next.search = "";
  next.hash = "";
  for (const [key, param] of Object.entries(params)) {
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) return null;
    next.searchParams.append(key, param);
  }
  return next.toString();
}

export function readSandboxConfig(env: Record<string, string | undefined>) {
  const missing: string[] = [];
  if (String(env.NEWEBPAY_ENV || "").trim().toLowerCase() !== "sandbox") missing.push("NEWEBPAY_ENV");
  for (const name of ["NEWEBPAY_MERCHANT_ID", "NEWEBPAY_HASH_KEY", "NEWEBPAY_HASH_IV", "SHOP_PUBLIC_ORIGIN"]) {
    if (!String(env[name] || "").trim()) missing.push(name);
  }
  const key = String(env.NEWEBPAY_HASH_KEY || "");
  const iv = String(env.NEWEBPAY_HASH_IV || "");
  if (key && key.length !== 32 && !missing.includes("NEWEBPAY_HASH_KEY")) missing.push("NEWEBPAY_HASH_KEY");
  if (iv && iv.length !== 16 && !missing.includes("NEWEBPAY_HASH_IV")) missing.push("NEWEBPAY_HASH_IV");
  const suppliedOrigin = String(env.SHOP_PUBLIC_ORIGIN || "").trim();
  const origin = normalizeShopPublicOrigin(suppliedOrigin) || "";
  if (suppliedOrigin && !origin && !missing.includes("SHOP_PUBLIC_ORIGIN")) missing.push("SHOP_PUBLIC_ORIGIN");
  const hosts = resolveShopHosts(env.NEWEBPAY_ENV);
  if (!hosts && !missing.includes("NEWEBPAY_ENV")) missing.push("NEWEBPAY_ENV");
  const codFlag = String(env.NEWEBPAY_C2C_COD_ENABLED ?? "sandbox").trim().toLowerCase();
  const codEnabled = Boolean(hosts) && codFlag !== "off" && codFlag !== "false" && codFlag !== "0";
  return {
    ok: missing.length === 0 && Boolean(hosts),
    missing,
    merchantId: String(env.NEWEBPAY_MERCHANT_ID || ""),
    hashKey: key,
    hashIV: iv,
    origin,
    hosts,
    codEnabled,
  };
}

export function codAvailable(config: { codEnabled: boolean }): { ok: boolean; reason: string } {
  if (config.codEnabled) {
    return { ok: true, reason: "" };
  }
  return {
    ok: false,
    reason: "超商取貨付款尚未開放。這條路徑只在藍新 Sandbox 送出，正式環境不會建立 TradeType=1。",
  };
}

export async function buildShopMpgFields(input: {
  merchantId: string;
  hashKey: string;
  hashIV: string;
  merchantOrderNo: string;
  amount: number;
  itemDesc: string;
  email: string;
  notifyUrl: string;
  returnUrl: string;
  timeStamp: number;
}): Promise<Record<string, string>> {
  if (!Number.isInteger(input.amount) || input.amount < 1 || input.amount > 20000) throw new Error("NEWEBPAY_AMOUNT");
  if (!/^[A-Za-z0-9_]{1,30}$/.test(input.merchantOrderNo)) throw new Error("NEWEBPAY_ORDER");
  if (input.notifyUrl === input.returnUrl) throw new Error("NEWEBPAY_URL");
  if (!input.notifyUrl.startsWith("https://") || !/^https?:\/\//.test(input.returnUrl)) throw new Error("NEWEBPAY_URL");
  const trade = phpQuery({
    MerchantID: input.merchantId,
    RespondType: "JSON",
    TimeStamp: String(input.timeStamp),
    Version: MPG_VERSION,
    LangType: "zh-tw",
    MerchantOrderNo: input.merchantOrderNo,
    Amt: String(input.amount),
    ItemDesc: input.itemDesc.slice(0, 50),
    Email: input.email,
    NotifyURL: input.notifyUrl,
    ReturnURL: input.returnUrl,
    LoginType: "0",
    CREDIT: "1",
    EmailModify: "0",
  });
  if (/period|\/MPG\/period|InstFlag|WEBATM|VACC|CVSCOM/i.test(trade)) throw new Error("NEWEBPAY_URL");
  const tradeInfo = await encryptHex(trade, input.hashKey, input.hashIV);
  const digest = await tradeSha(tradeInfo, input.hashKey, input.hashIV);
  return {
    MerchantID: input.merchantId,
    TradeInfo: tradeInfo,
    TradeSha: digest,
    Version: MPG_VERSION,
  };
}

export function assertMpgBrowserFields(fields: Record<string, string> | null | undefined): boolean {
  if (!fields) return false;
  const keys = Object.keys(fields).sort();
  if (keys.join(",") !== "MerchantID,TradeInfo,TradeSha,Version") return false;
  if (fields.Version !== MPG_VERSION) return false;
  if (/hashkey|hashiv|secret|period/i.test(JSON.stringify(fields))) return false;
  return /^[0-9a-f]+$/i.test(fields.TradeInfo) && /^[0-9A-F]+$/.test(fields.TradeSha);
}

function resultOf(payload: Record<string, unknown>): Record<string, unknown> {
  const result = payload.Result || payload.result;
  return result && typeof result === "object" ? result as Record<string, unknown> : payload;
}

export type ShopMpgDecision = {
  merchantOrderNo: string;
  chargeKey: string;
  hint: "success" | "failed" | "cancelled" | "amount_mismatch" | "not_credit" | "missing_trade" | "merchant_mismatch";
  amount: number | null;
  tradeNo: string;
};

export function decideShopMpg(
  payload: Record<string, unknown>,
  merchantId: string,
  expectedAmount: number,
): ShopMpgDecision | null {
  const result = resultOf(payload);
  const merchantOrderNo = String(result.MerchantOrderNo || "").trim();
  if (!/^[A-Za-z0-9_]{1,30}$/.test(merchantOrderNo)) return null;
  const echoedMerchant = String(result.MerchantID || payload.MerchantID || "");
  if (echoedMerchant && echoedMerchant !== merchantId) {
    return {
      merchantOrderNo,
      chargeKey: `bad:${merchantOrderNo}:merchant`,
      hint: "merchant_mismatch",
      amount: null,
      tradeNo: "",
    };
  }
  const status = String(payload.Status || "");
  const tradeNo = String(result.TradeNo || "").trim();
  const paymentType = String(result.PaymentType || "").trim();
  const respondCode = String(result.RespondCode || "").trim();
  const inst = String(result.Inst ?? "").trim();
  const amountText = String(result.Amt ?? "").trim();
  const amount = /^\d+$/.test(amountText) ? Number(amountText) : null;
  const paid = status === "SUCCESS" && respondCode === "00";
  if (/CANCEL|CUSTOMER_CANCEL/i.test(status)) {
    return { merchantOrderNo, chargeKey: `cancel:${merchantOrderNo}:${tradeNo || status}`, hint: "cancelled", amount, tradeNo };
  }
  if (paid && paymentType !== "CREDIT") {
    return { merchantOrderNo, chargeKey: `bad:${merchantOrderNo}:type:${tradeNo || "na"}`, hint: "not_credit", amount, tradeNo };
  }
  if (paid && inst && inst !== "0") {
    return { merchantOrderNo, chargeKey: `bad:${merchantOrderNo}:inst:${tradeNo || "na"}`, hint: "not_credit", amount, tradeNo };
  }
  if (paid && amount !== expectedAmount) {
    return { merchantOrderNo, chargeKey: `bad:${merchantOrderNo}:amt:${tradeNo || "na"}`, hint: "amount_mismatch", amount, tradeNo };
  }
  if (paid && !tradeNo) {
    return { merchantOrderNo, chargeKey: `bad:${merchantOrderNo}:trade`, hint: "missing_trade", amount, tradeNo: "" };
  }
  if (paid) {
    return { merchantOrderNo, chargeKey: `shopmpg:${merchantOrderNo}:${tradeNo}`, hint: "success", amount, tradeNo };
  }
  return {
    merchantOrderNo,
    chargeKey: `ng:${merchantOrderNo}:${tradeNo || status || "ERR"}`,
    hint: "failed",
    amount,
    tradeNo,
  };
}

export async function openMpgPayload(fields: Record<string, string>, hashKey: string, hashIV: string, merchantId: string) {
  if (fields.MerchantID && fields.MerchantID !== merchantId) return null;
  const digest = await tradeSha(fields.TradeInfo || "", hashKey, hashIV);
  if (!fields.TradeSha || digest !== fields.TradeSha) return null;
  const plain = await decryptHex(fields.TradeInfo || "", hashKey, hashIV);
  if (!plain) return null;
  if (plain.trim().startsWith("{")) {
    try {
      return JSON.parse(plain) as Record<string, unknown>;
    } catch (_error) {
      return null;
    }
  }
  const params = new URLSearchParams(plain);
  const payload: Record<string, string> = {};
  params.forEach((value, key) => {
    payload[key] = value;
  });
  return payload;
}

const RET_LABELS: Record<string, string> = {
  "0_1": "訂單未處理",
  "0_2": "物流單號已過期，請重新取號",
  "0_3": "取消出貨",
  "1": "訂單處理中",
  "2": "超商已收件",
  "3": "已重選門市，等待物流重新出貨",
  "4": "商品已進物流中心驗收完成",
  "5": "商品送達取貨門市",
  "6": "買家取貨完成",
  "11": "取貨門市關店，請重新選取",
  "-1": "商品已退回廠商",
  "-2": "商品送達原寄件門市",
  "-4": "商品退往物流中心（買家未取）",
  "-5": "商品即將退回（買家未取）",
  "10": "商品即將退回",
};

export function logisticsLabel(retId: string): string {
  return RET_LABELS[retId] || "物流狀態更新";
}

/**
 * Only RetId 6 (買家取貨完成) on TradeType 1 counts as collected COD.
 * Arrival at the store, expiry, and returns never count as payment.
 */
export function decideLogisticsPayment(input: { retId: string; tradeType: string; cardAlreadyPaid: boolean }) {
  const retId = String(input.retId || "");
  const tradeType = String(input.tradeType || "");
  const label = logisticsLabel(retId);
  if (tradeType === "1" && retId === "6") {
    return { paymentStatus: "cod_collected", logisticsStatus: label, collected: true };
  }
  if (tradeType === "1") {
    return { paymentStatus: "cod_awaiting_pickup", logisticsStatus: label, collected: false };
  }
  return {
    paymentStatus: input.cardAlreadyPaid ? "paid" : "unpaid",
    logisticsStatus: label,
    collected: false,
  };
}

export type LogisticsResponseFormat = "json" | "empty" | "html" | "not_json";

export type LogisticsParseResult = {
  ok: boolean;
  reason?: string;
  format: LogisticsResponseFormat;
  payload?: Record<string, unknown>;
  newebpayStatus: string;
  messagePreview: string;
};

function redactLogisticsMessage(value: unknown): string {
  return String(value ?? "")
    .slice(0, 30)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, "[redacted]")
    .replace(/\d{8,}/g, "[redacted]");
}

/**
 * NPA-B52 outer body (NDNSv1.0.0): JSON object with Status, Message,
 * EncryptData, HashData. RespondType_ is JSON. Success Status is SUCCESS;
 * failure Status is an appendix error code. Do not treat other bodies as success.
 */
export function classifyLogisticsBody(text: string): LogisticsResponseFormat {
  const trimmed = String(text ?? "").replace(/^\uFEFF/, "").trim();
  if (!trimmed) return "empty";
  if (trimmed.startsWith("<")) return "html";
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  return "not_json";
}

export function parseLogisticsCreateShipmentJson(text: string): LogisticsParseResult {
  const trimmed = String(text ?? "").replace(/^\uFEFF/, "").trim();
  const format = classifyLogisticsBody(trimmed);
  if (format === "empty") {
    return { ok: false, reason: "EMPTY_RESPONSE", format, newebpayStatus: "", messagePreview: "" };
  }
  if (format !== "json") {
    return { ok: false, reason: "BAD_RESPONSE", format, newebpayStatus: "", messagePreview: "" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (_error) {
    return { ok: false, reason: "BAD_RESPONSE", format: "not_json", newebpayStatus: "", messagePreview: "" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, reason: "BAD_RESPONSE", format: "json", newebpayStatus: "", messagePreview: "" };
  }
  const payload = parsed as Record<string, unknown>;
  const newebpayStatus = String(payload.Status ?? "");
  const messagePreview = redactLogisticsMessage(payload.Message);
  if (newebpayStatus !== "SUCCESS") {
    return {
      ok: false,
      reason: newebpayStatus || "FAILED",
      format: "json",
      payload,
      newebpayStatus: newebpayStatus || "FAILED",
      messagePreview,
    };
  }
  return { ok: true, format: "json", payload, newebpayStatus, messagePreview };
}

export function logisticsResponseContentType(headers: unknown): string {
  if (!headers) return "";
  const typed = headers as { get?: (name: string) => string | null };
  if (typeof typed.get === "function") return String(typed.get("content-type") || "");
  const record = headers as Record<string, string>;
  return String(record["content-type"] || record["Content-Type"] || "");
}

export async function buildLogisticsForm(input: {
  merchantId: string;
  hashKey: string;
  hashIV: string;
  inner: Record<string, string>;
}): Promise<Record<string, string>> {
  const cipher = await encryptLogisticsHex(logisticsInnerJson(input.inner), input.hashKey, input.hashIV);
  const digest = await tradeSha(cipher, input.hashKey, input.hashIV);
  return {
    UID_: input.merchantId,
    EncryptData_: cipher,
    HashData_: digest,
    Version_: LOGISTICS_VERSION,
    RespondType_: "JSON",
  };
}

export function assertLogisticsBrowserFields(fields: Record<string, string> | null | undefined): boolean {
  if (!fields) return false;
  const blob = JSON.stringify(fields);
  if (/hashkey|hashiv|NEWEBPAY_HASH/i.test(blob)) return false;
  return Boolean(fields.UID_ && fields.EncryptData_ && fields.HashData_ && fields.Version_ === "1.0");
}

export function publicOrderView(order: Record<string, unknown>) {
  return {
    orderNo: order.order_no || "",
    merchantTradeNo: order.merchant_trade_no || "",
    amount: order.total_amount,
    paymentStatus: order.payment_status || "unpaid",
    logisticsStatus: order.logistics_status || "尚未建立寄件",
    storeName: order.pickup_store_name || "",
    logisticsNo: order.logistics_no || "",
    invoiceStatus: "發票待處理",
    paid: order.payment_status === "paid" || order.payment_status === "cod_collected",
  };
}
