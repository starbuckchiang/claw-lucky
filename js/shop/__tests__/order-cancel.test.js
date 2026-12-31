"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const cancel = require("../order-cancel.js");
const status = require("../order-card-status.js");

const order = (extra) => ({ id: "o1", fulfillment_channel: "physical_manual", cancel_state: null, ...extra });

test("members get the action that fits the order", () => {
  assert.match(cancel.render(order({ payment_status: "unpaid" })), /取消訂單/);
  assert.match(cancel.render(order({ payment_status: "paid" })), /申請取消/);
  const shipped = cancel.render(order({ payment_status: "paid", logistics_status: "已出貨" }));
  assert.match(shipped, /mailto:/);
  assert.doesNotMatch(shipped, /申請取消/);
  assert.equal(cancel.render(order({ payment_status: "expired" })), "");
  assert.equal(cancel.render(order({ payment_status: "paid", fulfillment_channel: "physical_cvs" })), "");
  assert.equal(cancel.render({ id: "o1", fulfillment_channel: "physical_manual", payment_status: "paid" }), "");
});

test("each cancellation stage has its own label", () => {
  for (const [state, label] of [["cancel_pending", "取消處理中"], ["requested", "已申請取消"], ["refunding", "退款處理中"], ["refunded", "已退款"]]) {
    const row = order({ payment_status: "paid", cancel_state: state });
    assert.equal(status.memberStatus(row), label);
    assert.match(cancel.render(row), new RegExp(label));
    assert.equal(cancel.actionFor(row), "");
  }
});

test("confirming a cancellation calls the backend once and reloads", async () => {
  const handlers = {};
  const calls = [];
  const notices = [];
  let reloads = 0;
  globalThis.confirm = () => true;
  globalThis.supabaseClient = { rpc: async (name, args) => { calls.push([name, args]); return { data: { ok: true, state: "cancelled" } }; } };
  cancel.bind({ dataset: {}, addEventListener: (type, fn) => { handlers[type] = fn; } }, () => { reloads++; }, (m) => notices.push(m));
  const button = { dataset: { cancel: "cancel", id: "o1" }, closest: () => ({ querySelector: () => null }) };
  const event = { target: { closest: () => button } };
  handlers.click(event);
  handlers.click(event);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(calls, [["cancel_my_unpaid_shop_order", { p_order_id: "o1" }]]);
  assert.deepEqual(notices, ["訂單已取消。"]);
  assert.equal(reloads, 1);
});

test("the invoice field shows the recorded handling result", () => {
  assert.equal(cancel.invoiceLabel("", { invoice_result: "not_issued" }), "未開立");
  assert.equal(cancel.invoiceLabel("", { invoice_result: "pending" }), "處理中");
  assert.equal(cancel.invoiceLabel("AB12345678", { invoice_result: "voided" }), "AB12345678（已作廢）");
  assert.equal(cancel.invoiceLabel("AB12345678", { invoice_result: "allowance" }), "AB12345678（已開立折讓）");
  assert.equal(cancel.invoiceLabel("AB12345678", { invoice_result: null }), "");
  assert.equal(cancel.invoiceLabel("AB12345678", undefined), "");
});

test("results show the refund, invoice handling, and escaped notes", () => {
  const refunded = cancel.render(order({ payment_status: "refunded", cancel_state: "refunded" }),
    { refund_amount: 160, refunded_at: "2026-12-31T02:00:00Z", invoice_result: "voided" });
  assert.match(refunded, /NT\$ 160/);
  assert.doesNotMatch(refunded, /作廢/);
  const rejected = cancel.render(order({ payment_status: "paid", cancel_state: "rejected" }), { review_note: "<b>no</b>" });
  assert.match(rejected, /&lt;b&gt;no/);
  assert.doesNotMatch(rejected, /data-cancel/);
});
