"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const cartSource = fs.readFileSync(path.join(__dirname, "..", "shop_cart.js"), "utf8");
const paySource = fs.readFileSync(path.join(__dirname, "..", "shop-pay.js"), "utf8");
const productSource = fs.readFileSync(path.join(__dirname, "..", "..", "..", "product.html"), "utf8");

function loadShopPay({ search = "", sessionProduct = "stale-product-id" } = {}) {
  const addToCartCalls = [];
  const next = { hidden: true, innerHTML: "", append() {} };
  global.FormData = class {
    constructor() {}
    entries() { return []; }
  };
  global.window = {
    ShopApi: {
      addToCart: async (productId, quantity) => {
        addToCartCalls.push({ productId, quantity });
      }
    },
    supabaseClient: {
      functions: {
        invoke: async () => ({
          data: {
            ok: true,
            data: { order_no: "LUCK-TEST", merchant_trade_no: "T1", total_amount: 90, shipping_fee: 60 }
          },
          error: null
        })
      }
    }
  };
  global.location = { search };
  global.sessionStorage = {
    store: { "clawLucky.shopPay.product": sessionProduct },
    getItem(key) { return this.store[key] || null; },
    setItem(key, value) { this.store[key] = String(value); },
    removeItem(key) { delete this.store[key]; }
  };
  global.document = {
    addEventListener() {},
    getElementById(id) {
      if (id === "shopPayNext") return next;
      if (id === "shopPayAlert") return { hidden: true, textContent: "" };
      return null;
    },
    createElement() {
      return { type: "", className: "", textContent: "", addEventListener() {} };
    }
  };
  delete require.cache[require.resolve("../shop-pay.js")];
  require("../shop-pay.js");
  return { addToCartCalls, ShopPaySource: global.window.ShopPaySource };
}

test("shop_cart.js: cart checkout goes to shop_pay_checkout.html?source=cart and never appends product=", () => {
  assert.match(cartSource, /shop_pay_checkout\.html\?source=cart/);
  assert.equal(cartSource.includes("shop_pay_checkout.html?product="), false);
});

test("shop-pay.js: cart mode skips addToCart; product query still adds once", () => {
  assert.match(paySource, /get\("source"\) === "cart"/);
  assert.match(paySource, /if \(!fromCart && productId\)/);
  assert.equal(paySource.includes("clearCart"), false);
});

test("product.html direct add-to-cart is unchanged: still addToCart then shop_cart.html", () => {
  assert.match(productSource, /ShopApi\.addToCart\(id\)/);
  assert.match(productSource, /shop_cart\.html/);
  assert.equal(productSource.includes("shop_pay_checkout.html"), false);
});

test("productIdForDirectBuy: source=cart ignores URL product and session leftover", () => {
  const { ShopPaySource } = loadShopPay();
  assert.equal(ShopPaySource.isCartCheckoutSource("?source=cart"), true);
  assert.equal(ShopPaySource.productIdForDirectBuy("?source=cart&product=p-1", "stale"), "");
  assert.equal(ShopPaySource.productIdForDirectBuy("?source=cart", "stale-product-id"), "");
  assert.equal(ShopPaySource.productIdForDirectBuy("?product=p-buy", "stale"), "p-buy");
  assert.equal(ShopPaySource.productIdForDirectBuy("", "session-only"), "session-only");
});

test("startCheckout from cart with leftover session product never calls addToCart", async () => {
  const { addToCartCalls, ShopPaySource } = loadShopPay({
    search: "?source=cart",
    sessionProduct: "stale-product-id"
  });
  await ShopPaySource.startCheckout({
    preventDefault() {},
    currentTarget: { entries: () => [] }
  });
  assert.deepEqual(addToCartCalls, []);
});

test("shop-pay.js sends sandbox pages to ccore and production pages to core", () => {
  assert.match(paySource, /typeof SUPABASE_URL !== "undefined"/);
  assert.match(paySource, /aqdjbssfczsmruntinne\.supabase\.co/);
  assert.match(paySource, /umtqpstacjdwxcvcirbl\.supabase\.co/);
  assert.match(paySource, /https:\/\/ccore\.newebpay\.com\/MPG\/mpg_gateway/);
  assert.match(paySource, /https:\/\/core\.newebpay\.com\/MPG\/mpg_gateway/);
});

test("checkout retry reuses the same idempotency key until payment settles", () => {
  const { ShopPaySource } = loadShopPay();
  const first = ShopPaySource.checkoutKey();
  const second = ShopPaySource.checkoutKey();
  assert.equal(first, second);
  ShopPaySource.clearCheckoutIdentity();
  const third = ShopPaySource.checkoutKey();
  assert.notEqual(third, first);
});

test("startCheckout from product page calls addToCart once", async () => {
  const { addToCartCalls, ShopPaySource } = loadShopPay({
    search: "?product=p-buy",
    sessionProduct: "stale-product-id"
  });
  await ShopPaySource.startCheckout({
    preventDefault() {},
    currentTarget: { entries: () => [] }
  });
  assert.deepEqual(addToCartCalls, [{ productId: "p-buy", quantity: 1 }]);
});
