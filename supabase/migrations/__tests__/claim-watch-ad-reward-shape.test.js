"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("path");

const sql = fs.readFileSync(
  path.join(__dirname, "..", "20261214000100_claim_watch_ad_reward.sql"),
  "utf8"
);

test("claim_watch_ad_reward uses fixed amounts and a daily cap, never caller deltas", () => {
  assert.match(sql, /c_coins CONSTANT INTEGER := 20/);
  assert.match(sql, /c_tickets CONSTANT INTEGER := 1/);
  assert.match(sql, /c_daily_limit CONSTANT INTEGER := 3/);
  assert.doesNotMatch(sql, /p_coins|p_tickets|p_delta/);
});

test("claim_watch_ad_reward is service_role only and locks the user row", () => {
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.claim_watch_ad_reward\(TEXT, TEXT\) TO service_role/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.claim_watch_ad_reward\(TEXT, TEXT\) FROM PUBLIC, anon, authenticated/);
});

test("watch_ad_reward_requests are idempotent and deny authenticated writes", () => {
  assert.match(sql, /idempotency_key TEXT PRIMARY KEY/);
  assert.match(sql, /idempotency key does not belong to this user/);
  assert.match(sql, /daily limit reached/);
  assert.match(sql, /p_watch_ad_reward_requests_deny_write_authenticated/);
});
