import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptInvoiceNo,
  attemptInvoiceAfterPayment,
  buildB2CPayload,
  claimInvoice,
  completeInvoice,
  createInvoiceGateway,
  credentialFree,
  failInvoice,
  issueShopInvoice,
  paymentAllowsInvoice,
  queryUsesInvoiceCodeOnly,
  readGatewayUrl,
} from "../shop-invoice.mts";
import { encryptHex, encryptLogisticsHex, tradeSha } from "../shop-physical-newebpay.mts";
import { applyLogisticsNotify, applyMpgNotify } from "../shop-physical-flow.mts";

const key = "12345678901234567890123456789012";
const iv = "1234567890123456";
const tradeNo = `SP${"a".repeat(20)}`;

function order(overrides = {}) {
  return {
    id: "order-1",
    payment_status: "paid",
    order_no: "LUCK-261203-000001",
    merchant_trade_no: tradeNo,
    total_amount: "30.00",
    paid_at: "2026-12-03T02:30:00.000Z",
    recipient_email: "buyer@example.test",
    recipient_phone: "0912345678",
    invoice_status: "pending_day3",
    invoice_no: null,
    invoice_error: null,
    invoice_retry_status: "idle",
    invoice_claimed_at: null,
    ...overrides,
  };
}

const items = [{ product_name: "Sandbox item", price: "30.00", quantity: 1 }];

function memory(row) {
  return {
    async claimShopInvoice() {
      return claimInvoice(row);
    },
    async completeShopInvoice(_orderId, invoiceNo) {
      return completeInvoice(row, invoiceNo);
    },
    async failShopInvoice(_orderId, error) {
      failInvoice(row, error);
    },
    async getOrderByTradeNo() {
      return row;
    },
    async listOrderItems() {
      return items;
    },
  };
}

function gateway(results) {
  const calls = [];
  return {
    calls,
    async issueB2C(payload) {
      calls.push(payload);
      const next = results[calls.length - 1] || results[results.length - 1];
      return next;
    },
  };
}

const sandboxEnv = {
  NEWEBPAY_ENV: "sandbox",
  NEWEBPAY_MERCHANT_ID: "TESTMERCHANT01",
  NEWEBPAY_HASH_KEY: key,
  NEWEBPAY_HASH_IV: iv,
  SHOP_PUBLIC_ORIGIN: "https://example.test",
};

test("a verified paid order is invoiced once and the payload has no Giveme credentials", async () => {
  const row = order();
  const mock = gateway([{ ok: true, invoiceNo: "ab12345678" }]);
  const first = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
  const second = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });

  assert.equal(first.outcome, "issued");
  assert.equal(second.outcome, "duplicate");
  assert.equal(mock.calls.length, 1);
  assert.equal(row.invoice_status, "issued");
  assert.equal(row.invoice_no, "AB12345678");
  assert.equal(row.invoice_retry_status, "settled");
  assert.equal(row.invoice_error, null);
  assert.equal(mock.calls[0].totalFee, "30");
  assert.equal(mock.calls[0].orderCode, "LUCK-261203-000001");
  assert.equal(mock.calls[0].state, "0");
  assert.equal(mock.calls[0].datetime, "2026-12-03");
  assert.deepEqual(mock.calls[0].items, [{ name: "Sandbox item", money: 30, number: 1 }]);
  assert.equal("phone" in mock.calls[0], false);
  assert.equal(credentialFree(mock.calls[0]), true);
});

test("cash on delivery is invoiced only after collection", async () => {
  const waiting = order({ payment_status: "cod_awaiting_pickup" });
  const waitingGateway = gateway([{ ok: true, invoiceNo: "AB12345678" }]);
  const skipped = await issueShopInvoice({ order: waiting, items, gateway: waitingGateway, repo: memory(waiting) });
  assert.equal(skipped.outcome, "not_payable");
  assert.equal(waitingGateway.calls.length, 0);
  assert.equal(waiting.invoice_status, "pending_day3");

  const collected = order({ payment_status: "cod_collected" });
  const collectedGateway = gateway([{ ok: true, invoiceNo: "CD12345678" }]);
  const issued = await issueShopInvoice({ order: collected, items, gateway: collectedGateway, repo: memory(collected) });
  assert.equal(issued.outcome, "issued");
  assert.equal(collected.invoice_no, "CD12345678");
});

test("a failed gateway attempt can be retried without a second invoice number", async () => {
  const row = order();
  const mock = gateway([
    { ok: false, retryable: true, error: "gateway_unavailable" },
    { ok: true, invoiceNo: "AB12345678" },
  ]);
  const failed = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
  assert.equal(failed.outcome, "failed");
  assert.equal(row.invoice_status, "failed");
  assert.equal(row.invoice_retry_status, "retryable");
  assert.equal(row.invoice_error, "gateway_unavailable");
  assert.equal(row.invoice_no, null);

  const retried = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
  assert.equal(retried.outcome, "issued");
  assert.equal(mock.calls.length, 2);
  assert.equal(row.invoice_no, "AB12345678");
  assert.equal(row.invoice_retry_status, "settled");
});

test("unpaid, failed, and cancelled orders do not call the gateway", async () => {
  for (const payment_status of ["unpaid", "failed", "cancelled", "expired"]) {
    const row = order({ payment_status });
    const mock = gateway([{ ok: true, invoiceNo: "AB12345678" }]);
    const result = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
    assert.equal(result.outcome, "not_payable");
    assert.equal(mock.calls.length, 0);
    assert.equal(row.invoice_status, "pending_day3");
    assert.equal(row.invoice_no, null);
  }
});

test("B2C validation rejects a fee that is not an integer greater than 1 and items without a carrier", async () => {
  const low = order({ total_amount: "1" });
  const lowGateway = gateway([{ ok: true, invoiceNo: "AB12345678" }]);
  const lowResult = await issueShopInvoice({ order: low, items: [{ product_name: "Sandbox item", price: 1, quantity: 1 }], gateway: lowGateway, repo: memory(low) });
  assert.equal(lowResult.error, "invalid_total_fee");
  assert.equal(lowGateway.calls.length, 0);
  assert.equal(low.invoice_retry_status, "retryable");

  const decimal = buildB2CPayload(order({ total_amount: "30.50" }), items);
  assert.equal(decimal.ok, false);

  const blank = order({ order_no: "", merchant_trade_no: "" });
  const built = buildB2CPayload(blank, items);
  assert.equal(built.ok, false);
  assert.equal(built.error, "missing_carrier");

  const badItems = buildB2CPayload(order(), [{ product_name: "", price: 30, quantity: 1 }]);
  assert.equal(badItems.ok, false);
  assert.equal(badItems.error, "invalid_items");

  const withShipping = buildB2CPayload(order({ total_amount: "90.00", shipping_fee: "60.00" }), items);
  assert.equal(withShipping.ok, true);
  if (withShipping.ok) {
    assert.equal(withShipping.payload.totalFee, "90");
    assert.deepEqual(withShipping.payload.items.at(-1), { name: "人工寄件運費", money: 60, number: 1 });
  }
  const cvsShipping = buildB2CPayload(order({ total_amount: "95.00", shipping_fee: "65.00", fulfillment_channel: "physical_cvs" }), items);
  assert.equal(cvsShipping.ok, true);
  if (cvsShipping.ok) {
    assert.deepEqual(cvsShipping.payload.items.at(-1), { name: "超商取貨運費", money: 65, number: 1 });
  }
});

test("the gateway client refuses Giveme and a missing fixed-IP URL", async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return new Response(JSON.stringify({ ok: true, invoiceNo: "AB12345678" }));
  };
  const missing = await createInvoiceGateway({}, fetchImpl).issueB2C(buildB2CPayload(order(), items).payload);
  const direct = await createInvoiceGateway({
    INVOICE_GATEWAY_URL: "https://www.giveme.com.tw/invoice.do?action=addB2C",
    INVOICE_GATEWAY_TOKEN: "token-value",
  }, fetchImpl).issueB2C(buildB2CPayload(order(), items).payload);
  assert.equal(missing.ok, false);
  assert.equal(direct.ok, false);
  assert.equal(called, 0);
  assert.equal(readGatewayUrl("https://www.giveme.com.tw/invoice.do"), "");
  assert.equal(JSON.stringify(direct).includes("token-value"), false);
});

test("a configured gateway receives the B2C body and not the signing secret", async () => {
  let seen = null;
  const fetchImpl = async (_url, init) => {
    seen = init;
    return new Response(JSON.stringify({ ok: true, invoiceNo: "ab12345678" }), { status: 200 });
  };
  const result = await createInvoiceGateway({
    INVOICE_GATEWAY_URL: "https://invoice-gateway.example.test/b2c",
    INVOICE_GATEWAY_TOKEN: "gateway-token",
  }, fetchImpl).issueB2C(buildB2CPayload(order(), items).payload);
  assert.equal(result.ok, true);
  assert.equal(result.invoiceNo, "AB12345678");
  const body = JSON.parse(seen.body);
  assert.equal(body.totalFee, "30");
  assert.equal(credentialFree(body), true);
  assert.equal(seen.headers.authorization, "Bearer gateway-token");
  assert.equal(acceptInvoiceNo("not-a-number"), "");
  assert.equal(paymentAllowsInvoice("paid"), true);
  assert.equal(paymentAllowsInvoice("unpaid"), false);
});

test("card notify invoices only after the server records payment", async () => {
  const plain = JSON.stringify({
    Status: "SUCCESS",
    MerchantID: "TESTMERCHANT01",
    Result: {
      MerchantID: "TESTMERCHANT01",
      MerchantOrderNo: tradeNo,
      Amt: "30",
      RespondCode: "00",
      TradeNo: "T123456",
      PaymentType: "CREDIT",
      Inst: "0",
    },
  });
  const tradeInfo = await encryptHex(plain, key, iv);
  const fields = { MerchantID: "TESTMERCHANT01", TradeInfo: tradeInfo, TradeSha: await tradeSha(tradeInfo, key, iv) };
  const row = order({ payment_status: "unpaid", pickup_store_id: "" });
  const mock = gateway([{ ok: true, invoiceNo: "AB12345678" }]);
  const repo = {
    ...memory(row),
    async applyShopMpgNotify(args) {
      assert.equal(args.hint, "success");
      row.payment_status = "paid";
      return { payment_status: "paid", duplicate: false, order_id: row.id };
    },
  };
  const result = await applyMpgNotify({ fields, env: sandboxEnv, repo, invoiceGateway: mock });
  assert.equal(result.body.ok, true);
  assert.equal(mock.calls.length, 1);
  assert.equal(row.invoice_no, "AB12345678");

  const failedRow = order({ payment_status: "unpaid" });
  const failedGateway = gateway([{ ok: true, invoiceNo: "AB12345678" }]);
  const failedPlain = JSON.stringify({
    Status: "TRADE_FAIL",
    MerchantID: "TESTMERCHANT01",
    Result: { MerchantID: "TESTMERCHANT01", MerchantOrderNo: tradeNo, Amt: "30", TradeNo: "T000" },
  });
  const failedInfo = await encryptHex(failedPlain, key, iv);
  const failed = await applyMpgNotify({
    fields: { MerchantID: "TESTMERCHANT01", TradeInfo: failedInfo, TradeSha: await tradeSha(failedInfo, key, iv) },
    env: sandboxEnv,
    repo: {
      ...memory(failedRow),
      async applyShopMpgNotify() {
        failedRow.payment_status = "failed";
        return { payment_status: "failed", duplicate: false, order_id: failedRow.id };
      },
    },
    invoiceGateway: failedGateway,
  });
  assert.equal(failed.body.data.paymentStatus, "failed");
  assert.equal(failedGateway.calls.length, 0);
  assert.equal(failedRow.invoice_status, "pending_day3");
});

test("logistics notify invoices a collected cash order and skips an earlier scan", async () => {
  async function notify(retId, row) {
    const plain = `MerchantOrderNo=${tradeNo}&RetId=${retId}&LgsNo=L123`;
    const cipher = await encryptLogisticsHex(plain, key, iv);
    const mock = gateway([{ ok: true, invoiceNo: "EF12345678" }]);
    const result = await applyLogisticsNotify({
      fields: { EncryptData_: cipher, HashData_: await tradeSha(cipher, key, iv) },
      env: sandboxEnv,
      repo: {
        ...memory(row),
        async applyShopLogisticsNotify() {
          if (retId === "6") row.payment_status = "cod_collected";
          return { payment_status: row.payment_status, duplicate: false };
        },
      },
      invoiceGateway: mock,
    });
    return { result, mock, row };
  }

  const collected = await notify("6", order({ payment_status: "unpaid", logistics_trade_type: "1" }));
  assert.equal(collected.result.body.ok, true);
  assert.equal(collected.mock.calls.length, 1);
  assert.equal(collected.row.invoice_no, "EF12345678");

  const scanned = await notify("2", order({ payment_status: "unpaid", logistics_trade_type: "1" }));
  assert.equal(scanned.mock.calls.length, 0);
  assert.equal(scanned.row.invoice_no, null);
});

test("a repeated paid notify does not issue a second invoice", async () => {
  const row = order();
  row.invoice_status = "issued";
  row.invoice_no = "AB12345678";
  row.invoice_retry_status = "settled";
  const mock = gateway([{ ok: true, invoiceNo: "ZZ99999999" }]);
  const result = await attemptInvoiceAfterPayment({
    merchantTradeNo: tradeNo,
    paymentStatus: "paid",
    env: sandboxEnv,
    repo: memory(row),
    gateway: mock,
  });
  assert.equal(result, undefined);
  assert.equal(mock.calls.length, 0);
  assert.equal(row.invoice_no, "AB12345678");
});

test("a gateway timeout is held for review and is not sent again", async () => {
  const row = order();
  const mock = gateway([{ ok: false, retryable: false, error: "gateway_timeout" }]);
  const first = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
  const second = await issueShopInvoice({ order: row, items, gateway: mock, repo: memory(row) });
  assert.equal(first.outcome, "manual_review");
  assert.equal(second.outcome, "manual_review");
  assert.equal(mock.calls.length, 1);
  assert.equal(row.invoice_status, "review");
  assert.equal(row.invoice_retry_status, "manual_review");
  assert.equal(row.invoice_no, null);
  assert.equal(queryUsesInvoiceCodeOnly(), true);
});
