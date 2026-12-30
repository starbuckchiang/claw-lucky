"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const status = require("../order-card-status.js");

test("paid manual orders show 已付款／待人工出貨", () => {
  const order = {
    fulfillment_channel: "physical_manual",
    payment_status: "paid",
    logistics_status: "已付款／待人工出貨",
  };
  assert.equal(status.paymentLabel(order), "已付款");
  assert.equal(status.logisticsLabel(order), "已付款／待人工出貨");
  assert.equal(status.memberStatus(order), "已付款／待人工出貨");
});

test("CVS orders are not labeled as postal manual shipping", () => {
  const order = {
    fulfillment_channel: "physical_cvs",
    payment_method: "CVS_COD",
    payment_status: "cod_collected",
  };
  assert.equal(status.isPhysical(order), false);
  assert.equal(status.isCvs(order), true);
  assert.equal(status.memberStatus(order), "");
  assert.equal(status.paymentLabel(order), "已取貨收款");
});
