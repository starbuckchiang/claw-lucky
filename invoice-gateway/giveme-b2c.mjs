import { createHash } from "node:crypto";

export const GIVEME_PRODUCTION_HOST = "www.giveme.com.tw";

export function givemeSign(timeStamp, idno, password) {
  return createHash("md5").update(`${timeStamp}${idno}${password}`).digest("hex").toUpperCase();
}

export function buildAddB2CBody(payload, credentials, nowMs) {
  const timeStamp = String(nowMs);
  const sign = givemeSign(timeStamp, credentials.idno, credentials.password);
  const body = {
    timeStamp,
    uncode: credentials.uncode,
    idno: credentials.idno,
    sign,
    customerName: "",
    datetime: payload.datetime,
    state: payload.state,
    totalFee: payload.totalFee,
    content: payload.content,
    orderCode: payload.orderCode,
    items: payload.items,
  };
  if (payload.email) body.email = payload.email;
  return body;
}

export function buildQueryBody(invoiceNo, credentials, nowMs) {
  if (!/^[A-Za-z0-9]{10}$/.test(String(invoiceNo || ""))) return null;
  const timeStamp = String(nowMs);
  return {
    timeStamp,
    uncode: credentials.uncode,
    idno: credentials.idno,
    sign: givemeSign(timeStamp, credentials.idno, credentials.password),
    code: String(invoiceNo).toUpperCase(),
  };
}

export const GIVEME_ADD_B2C_URL = "https://www.giveme.com.tw/invoice.do?action=addB2C";

export function givemeLiveAllowed(env) {
  const mode = String(env.GIVEME_API_MODE || "").trim().toLowerCase();
  if (mode !== "test" && mode !== "production") return false;
  const url = String(env.GIVEME_API_URL || GIVEME_ADD_B2C_URL);
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname.toLowerCase() === GIVEME_PRODUCTION_HOST && parsed.pathname === "/invoice.do";
  } catch (_error) {
    return false;
  }
}

export async function handleInvoiceGateway(input) {
  const token = String(input.env.INVOICE_GATEWAY_TOKEN || "");
  const authorization = String(input.authorization || "");
  if (!token || authorization !== `Bearer ${token}`) {
    return { status: 401, body: { ok: false, retryable: false, error: "unauthorized" } };
  }
  if (input.action === "query") {
    return { status: 409, body: { ok: false, retryable: false, error: "query_needs_invoice_code" } };
  }
  if (!givemeLiveAllowed(input.env)) {
    return { status: 409, body: { ok: false, retryable: true, error: "giveme_live_blocked" } };
  }
  const credentials = {
    uncode: String(input.env.GIVEME_UNCODE || ""),
    idno: String(input.env.GIVEME_IDNO || ""),
    password: String(input.env.GIVEME_PASSWORD || ""),
  };
  if (!credentials.uncode || !credentials.idno || !credentials.password || typeof input.fetchImpl !== "function") {
    return { status: 409, body: { ok: false, retryable: true, error: "giveme_live_blocked" } };
  }
  const requestBody = buildAddB2CBody(input.payload, credentials, input.nowMs || Date.now());
  const response = await input.fetchImpl(String(input.env.GIVEME_API_URL || GIVEME_ADD_B2C_URL), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(requestBody),
  });
  let parsed = {};
  try {
    parsed = await response.json();
  } catch (_error) {
    parsed = {};
  }
  const invoiceNo = String(parsed.code || "");
  if (parsed.success === "true" || parsed.success === true) {
    return { status: 200, body: { ok: true, invoiceNo, retryable: false } };
  }
  return { status: 502, body: { ok: false, retryable: false, error: "giveme_rejected" } };
}
