// B2C invoice handoff. Giveme credentials and the MD5 sign stay on the
// fixed-IP gateway. This module never calls giveme.com.tw.

export const INVOICE_GATEWAY_URL = "INVOICE_GATEWAY_URL";
export const INVOICE_GATEWAY_TOKEN = "INVOICE_GATEWAY_TOKEN";

const PAYABLE = new Set(["paid", "cod_collected"]);
const CLAIM_STALE_MS = 120000;
const INVOICE_NO = /^[A-Za-z0-9]{10}$/;
const ORDER_NO = /^LUCK-\d{6}-\d{6}$/;
const TRADE_NO = /^SP[A-Za-z0-9]{20}$/;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export type InvoiceItem = {
  product_name?: unknown;
  price?: unknown;
  quantity?: unknown;
};

export type InvoiceOrder = {
  id: string;
  payment_status?: unknown;
  order_no?: unknown;
  merchant_trade_no?: unknown;
  total_amount?: unknown;
  shipping_fee?: unknown;
  fulfillment_channel?: unknown;
  paid_at?: unknown;
  recipient_email?: unknown;
  invoice_status?: string | null;
  invoice_no?: string | null;
  invoice_error?: string | null;
  invoice_retry_status?: string | null;
  invoice_claimed_at?: string | null;
  invoice_attempted_at?: string | null;
};

export type B2CItem = { name: string; money: number; number: number };

export type B2CPayload = {
  merchantTradeNo: string;
  orderCode: string;
  datetime: string;
  totalFee: string;
  content: string;
  state: "0";
  items: B2CItem[];
  email?: string;
};

export type InvoiceGatewayResult =
  | { ok: true; invoiceNo: string }
  | { ok: false; retryable: boolean; error: string };

export type InvoiceGateway = {
  issueB2C(payload: B2CPayload): Promise<InvoiceGatewayResult>;
};

export type InvoiceRepo = {
  claimShopInvoice(orderId: string): Promise<{ result: string }>;
  completeShopInvoice(orderId: string, invoiceNo: string): Promise<{ result: string }>;
  failShopInvoice(orderId: string, error: string): Promise<void>;
  getOrderByTradeNo?: (merchantTradeNo: string) => Promise<InvoiceOrder | null>;
  listOrderItems?: (orderId: string) => Promise<InvoiceItem[]>;
};

export function paymentAllowsInvoice(status: unknown): boolean {
  return PAYABLE.has(String(status || ""));
}

export function wholeNumber(value: unknown): number | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? value : null;
  const text = String(value ?? "").trim();
  if (!/^\d+(\.0+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

export function taipeiDate(value: unknown): string | null {
  const date = new Date(String(value || ""));
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Taipei",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;
  return year && month && day ? `${year}-${month}-${day}` : null;
}

function orderCodeOf(order: InvoiceOrder): string {
  const orderNo = String(order.order_no || "").trim();
  if (ORDER_NO.test(orderNo)) return orderNo;
  const tradeNo = String(order.merchant_trade_no || "").trim();
  return TRADE_NO.test(tradeNo) ? tradeNo : "";
}

export function buildB2CPayload(order: InvoiceOrder, items: InvoiceItem[], now = new Date().toISOString()):
  | { ok: true; payload: B2CPayload }
  | { ok: false; error: "invalid_total_fee" | "invalid_items" | "missing_carrier" | "invalid_datetime" } {
  const total = wholeNumber(order.total_amount);
  if (total === null || total <= 1) return { ok: false, error: "invalid_total_fee" };
  const orderCode = orderCodeOf(order);
  if (!orderCode) return { ok: false, error: "missing_carrier" };
  const datetime = taipeiDate(order.paid_at || now);
  if (!datetime) return { ok: false, error: "invalid_datetime" };
  if (!Array.isArray(items) || items.length === 0) return { ok: false, error: "invalid_items" };

  const built: B2CItem[] = [];
  let sum = 0;
  for (const item of items) {
    const name = String(item.product_name || "").trim();
    const money = wholeNumber(item.price);
    const number = wholeNumber(item.quantity);
    if (!name || money === null || money < 0 || number === null || number < 1) {
      return { ok: false, error: "invalid_items" };
    }
    built.push({ name, money, number });
    sum += money * number;
  }
  const shipping = wholeNumber(order.shipping_fee);
  if (shipping !== null && shipping > 0) {
    const shippingName = order.fulfillment_channel === "physical_cvs" ? "超商取貨運費" : "人工寄件運費";
    built.push({ name: shippingName, money: shipping, number: 1 });
    sum += shipping;
  }
  if (!built.some((item) => item.money >= 1) || sum !== total) return { ok: false, error: "invalid_items" };

  const email = String(order.recipient_email || "").trim();
  const payload: B2CPayload = {
    merchantTradeNo: String(order.merchant_trade_no || ""),
    orderCode,
    datetime,
    totalFee: String(total),
    content: "Claw Lucky shop",
    state: "0",
    items: built,
  };
  if (EMAIL.test(email)) payload.email = email;
  return { ok: true, payload };
}

export function credentialFree(payload: B2CPayload): boolean {
  const encoded = JSON.stringify(payload);
  return !/"(sign|password|idno|uncode|timeStamp)"/.test(encoded);
}

function summary(error: string): string {
  const text = String(error || "").replace(/\s+/g, " ").trim();
  if (/^[a-z0-9_-]{1,80}$/.test(text)) return text;
  return "gateway_rejected";
}

export function acceptInvoiceNo(value: unknown): string {
  const text = String(value || "").trim();
  return INVOICE_NO.test(text) ? text.toUpperCase() : "";
}

/** Giveme query requires the invoice code. It has no orderCode parameter. */
export function queryUsesInvoiceCodeOnly(): boolean {
  return true;
}

export async function issueShopInvoice(input: {
  order: InvoiceOrder;
  items: InvoiceItem[];
  gateway: InvoiceGateway;
  repo: InvoiceRepo;
  now?: string;
}): Promise<{ outcome: string; error?: string }> {
  if (!paymentAllowsInvoice(input.order.payment_status)) return { outcome: "not_payable" };

  const claim = await input.repo.claimShopInvoice(input.order.id);
  if (claim.result === "duplicate") return { outcome: "duplicate" };
  if (claim.result === "in_progress") return { outcome: "in_progress" };
  if (claim.result === "manual_review") return { outcome: "manual_review" };
  if (claim.result !== "claimed") return { outcome: "not_payable" };

  const built = buildB2CPayload(input.order, input.items, input.now);
  if (!built.ok) {
    await input.repo.failShopInvoice(input.order.id, built.error);
    return { outcome: "invalid", error: built.error };
  }
  if (!credentialFree(built.payload)) {
    await input.repo.failShopInvoice(input.order.id, "invalid_items");
    return { outcome: "invalid", error: "invalid_items" };
  }

  try {
    const result = await input.gateway.issueB2C(built.payload);
    if (result.ok) {
      const invoiceNo = acceptInvoiceNo(result.invoiceNo);
      if (!invoiceNo) {
        await input.repo.failShopInvoice(input.order.id, "outcome_unknown");
        return { outcome: "manual_review", error: "outcome_unknown" };
      }
      const saved = await input.repo.completeShopInvoice(input.order.id, invoiceNo);
      if (saved.result !== "issued") return { outcome: "duplicate" };
      return { outcome: "issued" };
    }
    const error = summary(result.retryable === false ? "outcome_unknown" : result.error);
    await input.repo.failShopInvoice(input.order.id, error);
    if (error === "gateway_timeout" || error === "outcome_unknown") return { outcome: "manual_review", error };
    return { outcome: "failed", error };
  } catch (_error) {
    await input.repo.failShopInvoice(input.order.id, "outcome_unknown");
    return { outcome: "manual_review", error: "outcome_unknown" };
  }
}

export function readGatewayUrl(value: string | undefined): string {
  const raw = String(value || "").trim();
  if (!raw) return "";
  let url: URL;
  try {
    url = new URL(raw);
  } catch (_error) {
    return "";
  }
  if (url.protocol !== "https:" || url.username || url.password) return "";
  const host = url.hostname.toLowerCase();
  if (host === "giveme.com.tw" || host === "www.giveme.com.tw" || host.endsWith(".giveme.com.tw")) return "";
  return url.toString();
}

export function createInvoiceGateway(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
): InvoiceGateway {
  return {
    async issueB2C(payload) {
      const url = readGatewayUrl(env[INVOICE_GATEWAY_URL]);
      const token = String(env[INVOICE_GATEWAY_TOKEN] || "");
      if (!url || !token) return { ok: false, retryable: true, error: "gateway_not_configured" };
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: "POST",
          redirect: "manual",
          signal: AbortSignal.timeout(30000),
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify(payload),
        });
      } catch (error) {
        const name = error instanceof Error ? error.name : "";
        if (name === "AbortError" || name === "TimeoutError") {
          return { ok: false, retryable: false, error: "gateway_timeout" };
        }
        return { ok: false, retryable: false, error: "outcome_unknown" };
      }
      let body: { ok?: unknown; invoiceNo?: unknown; error?: unknown } = {};
      try {
        body = (await response.json() as typeof body) || {};
      } catch (_error) {
        body = {};
      }
      if (!response.ok) {
        // Retry only when the request provably never reached Giveme.
        if (response.status === 401 && body.error === "unauthorized") return { ok: false, retryable: true, error: "gateway_unauthorized" };
        if (response.status === 409 && body.error === "giveme_live_blocked") return { ok: false, retryable: true, error: "giveme_live_blocked" };
        if (response.status === 400 && (body.error === "invalid_json" || body.error === "invalid_payload")) return { ok: false, retryable: true, error: "gateway_invalid_payload" };
        if (response.status === 530) return { ok: false, retryable: true, error: "gateway_unavailable" };
        return { ok: false, retryable: false, error: "outcome_unknown" };
      }
      if (body.ok === true && acceptInvoiceNo(body.invoiceNo)) {
        return { ok: true, invoiceNo: acceptInvoiceNo(body.invoiceNo) };
      }
      return { ok: false, retryable: false, error: "outcome_unknown" };
    },
  };
}

/** Checks gateway reachability and mode. Never issues an invoice. */
export async function probeInvoiceGateway(
  env: Record<string, string | undefined>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; mode?: string; error?: string }> {
  const url = readGatewayUrl(env[INVOICE_GATEWAY_URL]);
  const token = String(env[INVOICE_GATEWAY_TOKEN] || "");
  if (!url || !token) return { ok: false, error: "gateway_not_configured" };
  const expected = String(env.NEWEBPAY_ENV || "").trim().toLowerCase() === "production" ? "production" : "test";
  try {
    const response = await fetchImpl(new URL("/health", url).toString(), {
      method: "GET",
      redirect: "manual",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return { ok: false, error: `gateway_http_${response.status}` };
    const body = await response.json() as { ok?: unknown; mode?: unknown; token?: unknown; credentials?: Record<string, unknown> };
    const mode = String(body.mode || "");
    const credentials = body.credentials || {};
    const ready = body.token === "set" && ["uncode", "idno", "password"].every((name) => credentials[name] === "set");
    if (body.ok !== true || !ready) return { ok: false, mode, error: "gateway_not_ready" };
    if (mode !== expected) return { ok: false, mode, error: "gateway_mode_mismatch" };
    return { ok: true, mode };
  } catch (_error) {
    return { ok: false, error: "gateway_unreachable" };
  }
}

export function claimInvoice(order: InvoiceOrder, now = Date.now()): { result: string } {
  if (!paymentAllowsInvoice(order.payment_status)) return { result: "not_payable" };
  if (order.invoice_retry_status === "manual_review" || order.invoice_status === "review") {
    return { result: "manual_review" };
  }
  if (order.invoice_no || order.invoice_status === "issued") return { result: "duplicate" };
  if (order.invoice_status === "issuing") {
    const claimedAt = Date.parse(String(order.invoice_claimed_at || ""));
    if (Number.isFinite(claimedAt) && now - claimedAt < CLAIM_STALE_MS) return { result: "in_progress" };
    failInvoice(order, "outcome_unknown");
    return { result: "manual_review" };
  }
  order.invoice_status = "issuing";
  order.invoice_retry_status = "issuing";
  order.invoice_claimed_at = new Date(now).toISOString();
  order.invoice_attempted_at = order.invoice_claimed_at;
  return { result: "claimed" };
}

export function completeInvoice(order: InvoiceOrder, invoiceNo: string): { result: string } {
  const code = acceptInvoiceNo(invoiceNo);
  if (!code || order.invoice_status === "issued") return { result: order.invoice_no === code ? "duplicate" : "rejected" };
  if (order.invoice_status !== "issuing") return { result: "rejected" };
  order.invoice_status = "issued";
  order.invoice_no = code;
  order.invoice_error = null;
  order.invoice_retry_status = "settled";
  return { result: "issued" };
}

export function failInvoice(order: InvoiceOrder, error: string): void {
  if (order.invoice_status === "issued" || order.invoice_status === "review") return;
  const code = summary(error);
  const manual = code === "gateway_timeout" || code === "outcome_unknown";
  order.invoice_status = manual ? "review" : "failed";
  order.invoice_error = code;
  order.invoice_retry_status = manual ? "manual_review" : "retryable";
}

type InvoiceDb = {
  rpc(name: string, args: Record<string, unknown>): Promise<{ data: { result?: string } | null; error: unknown }>;
  from(table: string): {
    select(columns: string): {
      eq(column: string, value: string): Promise<{ data: InvoiceItem[] | null; error: unknown }>;
    };
  };
};

export function invoicePersistence(client: InvoiceDb) {
  return {
    async listOrderItems(orderId: string) {
      const { data, error } = await client.from("order_items").select("product_name,price,quantity").eq("order_id", orderId);
      if (error) throw error;
      return data || [];
    },
    async claimShopInvoice(orderId: string) {
      const { data, error } = await client.rpc("claim_shop_invoice", { p_order_id: orderId });
      if (error) throw error;
      return data || { result: "not_payable" };
    },
    async completeShopInvoice(orderId: string, invoiceNo: string) {
      const { data, error } = await client.rpc("complete_shop_invoice", { p_order_id: orderId, p_invoice_no: invoiceNo });
      if (error) throw error;
      return data || { result: "rejected" };
    },
    async failShopInvoice(orderId: string, errorText: string) {
      const { error } = await client.rpc("fail_shop_invoice", { p_order_id: orderId, p_error: errorText });
      if (error) throw error;
    },
  };
}

export async function attemptInvoiceAfterPayment(input: {
  merchantTradeNo: string;
  paymentStatus: unknown;
  env: Record<string, string | undefined>;
  repo: InvoiceRepo;
  gateway?: InvoiceGateway;
  now?: string;
}): Promise<void> {
  try {
    if (!paymentAllowsInvoice(input.paymentStatus)) return;
    if (typeof input.repo.claimShopInvoice !== "function" || typeof input.repo.getOrderByTradeNo !== "function") return;
    const order = await input.repo.getOrderByTradeNo(input.merchantTradeNo);
    if (!order || !paymentAllowsInvoice(order.payment_status)) return;
    const items = input.repo.listOrderItems ? await input.repo.listOrderItems(order.id) : [];
    const gateway = input.gateway || createInvoiceGateway(input.env);
    await issueShopInvoice({ order, items, gateway, repo: input.repo, now: input.now });
  } catch (_error) {
    return;
  }
}
