"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "..", "manual-ship.js"), "utf8");
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function element() {
  return {
    childNodes: [],
    handlers: {},
    value: "",
    set textContent(text) { this.text = text; this.childNodes = []; },
    get textContent() { return this.text || ""; },
    append(child) { this.childNodes.push(child); },
    replaceChildren(...children) { this.text = ""; this.childNodes = children; },
    addEventListener(type, fn) { this.handlers[type] = fn; },
    focus() {}
  };
}

function setup() {
  const els = { manualShipAlert: element(), manualOrders: element(), manualOrdersLoad: element(), manualShipForm: element() };
  const form = els.manualShipForm;
  const save = element();
  form.elements = { orderId: element(), carrier: element(), trackingNo: element(), status: element() };
  form.querySelector = () => save;
  form.reset = () => {
    for (const field of Object.values(form.elements)) field.value = "";
    form.elements.status.value = "已出貨";
  };
  const state = { calls: [], fail: "", orders: [{ order_no: "A", logistics_status: "已付款／待人工出貨" }] };
  let onAccess;
  const document = {
    getElementById: (id) => els[id],
    createElement: element,
    addEventListener: (type, fn) => { if (type === "admin-access") onAccess = fn; }
  };
  const window = {
    supabaseClient: {
      auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) },
      functions: {
        invoke: async (_name, { body }) => {
          state.calls.push(body.action);
          if (state.fail === body.action) return { error: new Error("x") };
          if (body.action === "manual-ship") state.orders[0].logistics_status = body.status;
          return { data: { ok: true, data: state.orders } };
        }
      }
    }
  };
  class FormData {
    constructor(target) { this.entries = () => Object.entries(target.elements).map(([k, v]) => [k, v.value]); }
  }
  window.ShopAdminCases = { load: async () => state.blocked, clear() {} };
  state.blocked = new Set();
  vm.runInNewContext(source, { window, document, FormData });
  const access = async (detail) => { onAccess({ detail }); await settle(); };
  const card = () => els.manualOrders.childNodes[0];
  const pick = () => card().childNodes.at(-1).handlers.click();
  const submit = () => form.handlers.submit({ preventDefault() {} });
  return { els, form, state, access, card, pick, submit };
}

test("orders load once for admins and are cleared on sign-out", async () => {
  const page = setup();
  await page.access("denied");
  assert.deepEqual(page.state.calls, []);
  await page.access("admin");
  await page.access("admin");
  assert.deepEqual(page.state.calls, ["manual-orders"]);
  assert.ok(page.card());
  await page.access("signed_out");
  assert.equal(page.card(), undefined);
});

test("picking an order resets the status and saving refreshes the list", async () => {
  const page = setup();
  await page.access("admin");
  page.form.elements.status.value = "已付款／待人工出貨";
  page.pick();
  assert.equal(page.form.elements.status.value, "已出貨");
  page.form.elements.trackingNo.value = "AB1234";
  await page.submit();
  assert.deepEqual(page.state.calls, ["manual-orders", "manual-ship", "manual-orders"]);
  assert.match(page.card().childNodes[0].textContent, /｜已出貨$/);
  assert.match(page.els.manualShipAlert.textContent, /已儲存 A/);
  assert.equal(page.form.elements.orderId.value, "");
});

test("orders under cancellation are left out of the shipping list", async () => {
  const page = setup();
  page.state.blocked = new Set(["A"]);
  await page.access("admin");
  assert.equal(page.card(), undefined);
  page.state.blocked = null;
  page.els.manualOrdersLoad.handlers.click();
  await settle();
  assert.equal(page.card(), undefined);
  assert.match(page.els.manualOrders.textContent, /暫停顯示出貨清單/);
});

test("failures keep the form and can be retried", async () => {
  const page = setup();
  page.state.fail = "manual-orders";
  await page.access("admin");
  assert.match(page.els.manualOrders.textContent, /無法載入訂單/);
  page.state.fail = "manual-ship";
  page.els.manualOrdersLoad.handlers.click();
  await settle();
  page.pick();
  await page.submit();
  assert.match(page.els.manualShipAlert.textContent, /沒有儲存/);
  assert.equal(page.form.elements.orderId.value, "A");
});
