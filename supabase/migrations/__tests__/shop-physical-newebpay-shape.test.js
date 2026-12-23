"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sql = fs.readFileSync(path.join(__dirname, "..", "20261202000100_shop_physical_newebpay.sql"), "utf8");

test("physical checkout is service-role only and keeps cash on delivery closed inside the database", () => {
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.create_shop_physical_checkout\(TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, BOOLEAN\) TO service_role/);
  assert.match(sql, /FROM PUBLIC, anon, authenticated/);
  assert.match(sql, /cod unavailable/);
  assert.match(sql, /payment_status = 'paid'/);
  assert.match(sql, /stock_released_at/);
  assert.doesNotMatch(sql, /\/MPG\/period|newebpay-subscription|paid_through/i);
});

test("duplicate notify is stored once and a paid reservation is not released", () => {
  assert.match(sql, /ON CONFLICT \(charge_key\) DO NOTHING/);
  assert.match(sql, /IF v_order\.payment_status IN \('paid', 'cod_collected'\) THEN/);
  assert.match(sql, /p_amount IS DISTINCT FROM trunc\(v_order\.total_amount\)::integer/);
});

test("logistics creation does not run before card payment, and admin notes cannot mark an order paid", () => {
  assert.match(sql, /card payment is not confirmed/);
  assert.match(sql, /payment status cannot be set here/);
  assert.match(sql, /admin_audit_log/);
  assert.match(sql, /is_admin_user/);
});
