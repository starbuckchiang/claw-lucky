"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const read = (file) => fs.readFileSync(path.join(__dirname, "..", "..", "..", file), "utf8");

function element() {
  return {
    innerHTML: "",
    textContent: "",
    dataset: {},
    style: {},
    handlers: {},
    addEventListener(type, fn) { this.handlers[type] = fn; },
    querySelectorAll() { return this.children || []; }
  };
}

async function run(file, els, window) {
  let ready;
  const document = {
    getElementById: (id) => els[id] || null,
    querySelector: () => null,
    addEventListener: (_type, fn) => { ready = fn; }
  };
  vm.runInNewContext(read(file), { window, document, console: { log() {}, error() {} } });
  await ready();
}

async function openDetails(shippingFee, totalAmount) {
  const button = element();
  button.dataset = { orderId: "o1", shippingFee: String(shippingFee), totalAmount: String(totalAmount) };
  const list = element();
  list.children = [button];
  const details = element();
  const rows = { orders: [{ id: "o1" }], order_items: [{ product_name: "A", price: 280, quantity: 1, subtotal: 280 }] };
  const supabaseClient = {
    from: (table) => ({ select: () => ({ eq: () => ({ order: async () => ({ data: rows[table] }) }) }) })
  };
  await run("js/shop/orders.js", { ordersList: list, "order-items-o1": details }, {
    supabaseClient,
    userReadyPromise: Promise.resolve({ user_id: "u1" })
  });
  await button.handlers.click();
  return details.innerHTML;
}

test("order details list the shipping fee and the order total", async () => {
  const html = await openDetails(60, 340);
  assert.match(html, /運費/);
  assert.match(html, /NT\$ 60/);
  assert.match(html, /結帳總額[\s\S]*NT\$ 340/);
});

test("orders without a shipping fee show items only", async () => {
  const html = await openDetails(0, 280);
  assert.doesNotMatch(html, /運費|結帳總額/);
});

test("cart adds shipping once and clears it when emptied", async () => {
  const els = { cartList: element(), cartSubtotal: element(), cartShipping: element(), cartTotal: element() };
  const summary = () => [els.cartSubtotal, els.cartShipping, els.cartTotal].map((el) => el.textContent);
  const click = (action) => els.cartList.handlers.click({
    target: { closest: () => ({ dataset: { action, cartId: "c1" } }) }
  });
  await run("js/shop/shop_cart.js", els, {
    ShopApi: {
      getCart: async () => [{ id: "c1", quantity: 1, product: { id: "p1", price: 280 } }],
      updateCartItem: async (_id, { quantity }) => ({ quantity }),
      removeCartItem: async () => true
    }
  });
  assert.deepEqual(summary(), ["NT$ 280", "NT$ 60", "NT$ 340"]);
  await click("increment");
  assert.deepEqual(summary(), ["NT$ 560", "NT$ 60", "NT$ 620"]);
  await click("remove");
  assert.deepEqual(summary(), ["NT$ 0", "NT$ 0", "NT$ 0"]);
});

test("cart shipping fee matches the latest checkout migration", () => {
  const dir = "supabase/migrations";
  const fees = fs.readdirSync(path.join(__dirname, "..", "..", "..", dir))
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => read(`${dir}/${file}`))
    .filter((sql) => sql.includes("FUNCTION public.create_shop_manual_card_checkout("))
    .map((sql) => sql.match(/v_shipping_fee NUMERIC := (\d+)/)?.[1])
    .filter(Boolean);
  assert.match(read("js/shop/shop_cart.js"), new RegExp(`SHIPPING_FEE = ${fees.at(-1)};`));
  assert.match(read("shop_cart.html"), /id="cartShipping"/);
});
