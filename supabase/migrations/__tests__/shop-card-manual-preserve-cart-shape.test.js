"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sql = fs.readFileSync(path.join(__dirname, "..", "20261222000200_shop_card_manual_preserve_cart.sql"), "utf8");

test("unpaid card checkout keeps the cart and paid notify removes only purchased quantities", () => {
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.create_shop_manual_card_checkout/);
  assert.doesNotMatch(sql, /DELETE FROM public\.shop_cart WHERE user_id::text = p_user_id;/);
  assert.match(sql, /consume_shop_cart_for_paid_order/);
  assert.match(sql, /quantity = quantity - v_item\.quantity/);
  assert.match(sql, /payment_status = 'unpaid'/);
  assert.match(sql, /reused', true/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.create_shop_manual_card_checkout/);
  assert.doesNotMatch(sql, /physical_cvs_c2c|storeMap|createShipment/i);
  const guard = fs.readFileSync(path.join(__dirname, "..", "20261222000300_shop_card_manual_idempotency_guard.sql"), "utf8");
  assert.match(guard, /idempotency key is stale/);
  assert.match(guard, /fulfillment_channel IS DISTINCT FROM 'physical_manual'/);
});
