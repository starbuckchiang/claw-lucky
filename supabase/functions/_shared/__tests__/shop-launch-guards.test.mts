import test from "node:test";
import assert from "node:assert/strict";
import { buildShopMpgFields, decryptHex, readSandboxConfig } from "../shop-physical-newebpay.mts";
import { createPaidCvsShipment, createPhysicalCheckout, mpgFormForOrder, returnRedirect, storeMapForm } from "../shop-physical-flow.mts";
import { claimInvoice, createInvoiceGateway, probeInvoiceGateway } from "../shop-invoice.mts";

const key = "12345678901234567890123456789012";
const iv = "1234567890123456";
const base = "https://umtqpstacjdwxcvcirbl.supabase.co";
const prod = {
  NEWEBPAY_ENV: "production",
  NEWEBPAY_MERCHANT_ID: "MS1",
  NEWEBPAY_HASH_KEY: key,
  NEWEBPAY_HASH_IV: iv,
  SHOP_PUBLIC_ORIGIN: "https://starbuckchiang.github.io/claw-lucky",
  SUPABASE_URL: base,
};
const open = { ...prod, SHOP_CHECKOUT_ENABLED: "on" };
const now = 1800000000;
const order = {
  payment_method: "CREDIT",
  payment_status: "unpaid",
  merchant_trade_no: `SP${"c".repeat(20)}`,
  total_amount: 180,
  recipient_email: "period.vacc@example.com",
  fulfillment_channel: "physical_manual",
  reserved_until: new Date((now + 1800) * 1000).toISOString(),
};
const body = { paymentPath: "card_manual", idempotencyKey: "k", recipientAddress: "台北市中正區測試路1號" };
const never = new Proxy({}, { get: () => () => { throw new Error("must not be called"); } });

test("production checkout stays closed until switched on", async () => {
  for (const env of [prod, { ...prod, SHOP_CHECKOUT_ENABLED: "off" }]) {
    assert.equal((await createPhysicalCheckout({ userId: "u", body, env, repo: never })).body.error.code, "CHECKOUT_CLOSED");
    assert.equal((await mpgFormForOrder({ userId: "u", merchantTradeNo: "x", env, repo: never })).body.error.code, "CHECKOUT_CLOSED");
    assert.match(returnRedirect(env, "SP1") || "", /claw-lucky\/shop_pay_return\.html/);
  }
  const created = await createPhysicalCheckout({ userId: "u", body, env: open, repo: { createShopManualCardCheckout: async () => ({}) } });
  assert.equal(created.status, 200);
});

test("the production project refuses sandbox mode", () => {
  assert.equal(readSandboxConfig({ ...prod, NEWEBPAY_ENV: "sandbox" }).ok, false);
});

test("production MPG uses the live host, shop callbacks, and a trade limit", async () => {
  const ready = await mpgFormForOrder({ userId: "u", merchantTradeNo: "x", env: open, now, repo: { getOwnOrder: async () => order } });
  assert.equal(ready.body.data.gateway, "https://core.newebpay.com/MPG/mpg_gateway");
  const plain = new URLSearchParams(await decryptHex(ready.body.data.fields.TradeInfo, key, iv));
  assert.equal(plain.get("NotifyURL"), `${base}/functions/v1/shop-newebpay-mpg-notify`);
  assert.equal(plain.get("ReturnURL"), `${base}/functions/v1/shop-newebpay-mpg-return`);
  assert.equal(plain.get("TradeLimit"), "900");
  assert.equal(plain.get("Email"), order.recipient_email);
  await assert.rejects(buildShopMpgFields({
    merchantId: "MS1", hashKey: key, hashIV: iv, merchantOrderNo: "SP1", amount: 10, itemDesc: "x", email: "",
    notifyUrl: `${base}/functions/v1/newebpay-period-notify`, returnUrl: `${base}/r`, timeStamp: now,
  }));
});

test("an expired reservation cannot open MPG", async () => {
  const late = await mpgFormForOrder({ userId: "u", merchantTradeNo: "x", env: open, now: now + 1790, repo: { getOwnOrder: async () => order } });
  assert.equal(late.body.error.code, "RESERVATION_EXPIRED");
});

test("production refuses convenience-store actions", async () => {
  for (const action of [storeMapForm, createPaidCvsShipment]) {
    assert.equal((await action({ userId: "u", merchantTradeNo: "x", env: open, repo: never })).status, 409);
  }
});

test("only provably unsent invoice requests are retryable", async () => {
  const env = { INVOICE_GATEWAY_URL: "https://gw.example.test/", INVOICE_GATEWAY_TOKEN: "t" };
  const run = (status, payload) => createInvoiceGateway(env, async () => new Response(JSON.stringify(payload), { status })).issueB2C({});
  assert.equal((await run(401, { error: "unauthorized" })).retryable, true);
  assert.equal((await run(409, { error: "giveme_live_blocked" })).retryable, true);
  assert.equal((await run(502, { error: "giveme_rejected", retryable: false })).retryable, false);
  assert.equal((await run(524, {})).retryable, false);
  assert.equal((await run(200, { ok: true, invoiceNo: "" })).retryable, false);
  const stale = { id: "1", payment_status: "paid", invoice_status: "issuing", invoice_claimed_at: new Date(0).toISOString() };
  assert.equal(claimInvoice(stale).result, "manual_review");
});

test("gateway probe requires the matching mode", async () => {
  const env = { ...prod, INVOICE_GATEWAY_URL: "https://gw.example.test/", INVOICE_GATEWAY_TOKEN: "t" };
  const health = (mode) => async (url, init) => {
    assert.equal(url, "https://gw.example.test/health");
    assert.equal(init.method, "GET");
    return Response.json({ ok: true, mode, token: "set", credentials: { uncode: "set", idno: "set", password: "set" } });
  };
  assert.equal((await probeInvoiceGateway(env, health("production"))).ok, true);
  assert.equal((await probeInvoiceGateway(env, health("test"))).error, "gateway_mode_mismatch");
});
