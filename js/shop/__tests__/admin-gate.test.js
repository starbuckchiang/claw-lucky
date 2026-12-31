"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "..", "..", file), "utf8");

async function runGate({ user, rpc }) {
  const adminOnly = { hidden: true };
  const els = { adminGate: {}, adminGateMessage: {}, adminGateLogin: {} };
  const state = { user, calls: [] };
  let ready;
  let onAuth;
  const document = {
    getElementById: (id) => els[id],
    querySelectorAll: () => [adminOnly],
    addEventListener: (_type, fn) => { ready = fn; },
    dispatchEvent: (event) => { state.access = event.detail; }
  };
  const window = {
    supabaseClient: {
      auth: {
        getSession: async () => ({ data: { session: state.user ? { user: state.user } : null } }),
        onAuthStateChange: (fn) => { onAuth = fn; }
      },
      rpc: async (name) => { state.calls.push(name); return rpc; }
    }
  };
  vm.runInNewContext(read("js/shop/admin-gate.js"), { window, document, setTimeout, CustomEvent });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));
  ready();
  await settle();
  const signOut = async () => { state.user = null; onAuth("SIGNED_OUT"); await settle(); };
  return { adminOnly, els, state, signOut };
}

test("admin content is hidden in the markup before the check runs", () => {
  assert.match(read("orders.html"), /href="\.\/shop_manual_ship\.html" data-admin-only hidden/);
  assert.match(read("shop_manual_ship.html"), /<section class="good-section" data-admin-only hidden>/);
});

test("admins see admin content until they sign out", async () => {
  const gate = await runGate({ user: { id: "a" }, rpc: { data: true } });
  assert.deepEqual(gate.state.calls, ["current_user_is_admin"]);
  assert.equal(gate.adminOnly.hidden, false);
  assert.equal(gate.els.adminGate.hidden, true);
  assert.equal(gate.state.access, "admin");
  await gate.signOut();
  assert.equal(gate.state.access, "signed_out");
  assert.equal(gate.adminOnly.hidden, true);
  assert.equal(gate.els.adminGateLogin.hidden, false);
});

test("everyone else keeps admin content hidden", async () => {
  for (const input of [
    { user: null },
    { user: { id: "g", is_anonymous: true }, rpc: { data: true } },
    { user: { id: "m" }, rpc: { data: false } },
    { user: { id: "m" }, rpc: { data: null, error: { message: "down" } } }
  ]) {
    const gate = await runGate(input);
    assert.equal(gate.adminOnly.hidden, true);
    assert.equal(gate.els.adminGate.hidden, false);
    assert.ok(gate.els.adminGateMessage.textContent);
  }
  const denied = await runGate({ user: { id: "m" }, rpc: { data: false } });
  assert.equal(denied.els.adminGateMessage.textContent, "沒有管理權限。");
});

test("the admin check only answers for the signed-in caller", () => {
  const sql = read("supabase/migrations/20261231000100_shop_current_user_is_admin.sql");
  assert.match(sql, /FUNCTION public\.current_user_is_admin\(\)/);
  assert.match(sql, /auth\.uid\(\)/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.current_user_is_admin\(\) FROM PUBLIC, anon/);
});
