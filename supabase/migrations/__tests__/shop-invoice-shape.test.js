"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const sql = fs.readFileSync(path.join(__dirname, "..", "20261203000100_shop_invoice.sql"), "utf8");

test("invoice writes are service-role only and cannot replace an issued number", () => {
  assert.match(sql, /payment_status NOT IN \('paid', 'cod_collected'\)/);
  assert.match(sql, /invoice_status = 'issued'/);
  assert.match(sql, /invoice_retry_status = 'retryable'/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.claim_shop_invoice\(UUID\) TO service_role/);
  assert.match(sql, /FROM PUBLIC, anon, authenticated/);
  assert.doesNotMatch(sql, /payment_status = 'paid'/);
  assert.doesNotMatch(sql, /giveme\.com/i);
});

test("an uncertain Giveme result is held for manual review", () => {
  const review = fs.readFileSync(path.join(__dirname, "..", "20261207000100_shop_invoice_review.sql"), "utf8");
  assert.match(review, /invoice_retry_status = 'manual_review'/);
  assert.match(review, /invoice_attempted_at = NOW\(\)/);
  assert.doesNotMatch(review, /payment_status = 'paid'/);
  assert.doesNotMatch(review, /giveme\.com/i);
});
