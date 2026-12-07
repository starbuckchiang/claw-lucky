"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const {
  handleCartAddRequest,
  handleCartUpdateRequest,
  handleCartRemoveRequest,
  handleCartClearRequest,
  handleCheckoutRequest,
  validateCartAddRequestShape,
  validateCartUpdateRequestShape,
  validateCartRemoveRequestShape,
  validateCartClearRequestShape,
  validateCheckoutRequestShape,
  classifyCartAddFailureReason,
  classifyCartUpdateFailureReason,
  classifyCheckoutFailureReason,
  toHttpStatus
} = require("../shop-ops-handler");

function authenticatedUser(id = "11111111-1111-1111-1111-111111111111") {
  return { id, is_anonymous: true };
}

function createFakeRepository(overrides = {}) {
  const calls = {};
  const methods = ["addCartItem", "updateCartItemQuantity", "removeCartItem", "clearCart", "checkoutCart"];
  const repo = { calls };

  for (const method of methods) {
    calls[method] = [];
    repo[method] = async (input) => {
      calls[method].push(input);
      const override = overrides[method];
      if (override?.error) throw override.error;
      return override?.data ?? {};
    };
  }

  return repo;
}

function totalCalls(repository) {
  return Object.values(repository.calls).reduce((sum, c) => sum + c.length, 0);
}

// --- Requirement 1/4: owner-id forgery is rejected on EVERY route, never
// reaching the repository (structural: userId/user_id/ownerId/owner_id are
// not in ANY allowlist). ---

const OWNER_ID_ROUTES = [
  { name: "cart-add", handler: handleCartAddRequest, body: { productId: "p-1" } },
  { name: "cart-update", handler: handleCartUpdateRequest, body: { cartId: "c-1", quantity: 2 } },
  { name: "cart-remove", handler: handleCartRemoveRequest, body: { cartId: "c-1" } },
  { name: "cart-clear", handler: handleCartClearRequest, body: {} },
  { name: "checkout", handler: handleCheckoutRequest, body: { idempotencyKey: "k-1" } }
];

for (const route of OWNER_ID_ROUTES) {
  for (const forgedField of ["userId", "user_id", "ownerId", "owner_id"]) {
    test(`${route.name}: rejects an owner-id-forgery attempt (${forgedField} in body) with 400, never reaching the repository`, async () => {
      const repository = createFakeRepository();
      const result = await route.handler({
        body: { ...route.body, [forgedField]: "attacker-controlled-victim-id" },
        user: authenticatedUser(),
        correlationId: "corr-1",
        deps: { repository }
      });

      assert.equal(result.statusCode, 400);
      assert.equal(result.body.error.code, "INVALID_REQUEST");
      assert.equal(totalCalls(repository), 0);
    });
  }

  test(`${route.name}: rejects an unauthenticated caller (401), never reaching the repository — fail closed`, async () => {
    const repository = createFakeRepository();
    const result = await route.handler({ body: route.body, user: null, correlationId: "corr-1", deps: { repository } });

    assert.equal(result.statusCode, 401);
    assert.equal(result.body.error.code, "UNAUTHORIZED");
    assert.equal(totalCalls(repository), 0);
  });

  test(`${route.name}: allowlist rejects a forged price/subtotal/total/stock field outright — there is no such input channel`, async () => {
    const repository = createFakeRepository();
    for (const forgedField of ["price", "unitPrice", "subtotal", "total", "totalAmount", "stock", "productName"]) {
      const result = await route.handler({
        body: { ...route.body, [forgedField]: 0 },
        user: authenticatedUser(),
        correlationId: "corr-1",
        deps: { repository }
      });
      assert.equal(result.statusCode, 400, `expected ${forgedField} to be rejected on ${route.name}`);
      assert.equal(result.body.error.code, "INVALID_REQUEST");
    }
    assert.equal(totalCalls(repository), 0);
  });
}

// --- cart-add ---

test("validateCartAddRequestShape: requires productId, quantity optional but must be a safe integer 1-99 when present", () => {
  assert.deepEqual(validateCartAddRequestShape({}), ["productId is required."]);
  assert.deepEqual(validateCartAddRequestShape({ productId: "p-1" }), []);
  assert.deepEqual(validateCartAddRequestShape({ productId: "p-1", quantity: 0 }), ["quantity must be an integer between 1 and 99."]);
  assert.deepEqual(validateCartAddRequestShape({ productId: "p-1", quantity: 100 }), ["quantity must be an integer between 1 and 99."]);
  assert.deepEqual(validateCartAddRequestShape({ productId: "p-1", quantity: 1.5 }), ["quantity must be an integer between 1 and 99."]);
  assert.deepEqual(validateCartAddRequestShape({ productId: "p-1", quantity: 5 }), []);
});

test("handleCartAddRequest: resolves userId SOLELY from the verified user, defaults quantity to 1, returns server-authoritative cart row", async () => {
  const repository = createFakeRepository({ addCartItem: { data: { id: "c-1", quantity: 1 } } });
  const result = await handleCartAddRequest({ body: { productId: "p-1" }, user: authenticatedUser("real-user-id"), correlationId: "corr-1", deps: { repository } });

  assert.equal(result.statusCode, 200);
  assert.deepEqual(repository.calls.addCartItem[0], { userId: "real-user-id", productId: "p-1", quantity: 1 });
});

test("handleCartAddRequest: invalid/disabled product -> 404 PRODUCT_NOT_FOUND", async () => {
  const repository = createFakeRepository({ addCartItem: { error: new Error("add_cart_item: product p-9 not found or not enabled") } });
  const result = await handleCartAddRequest({ body: { productId: "p-9" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 404);
  assert.equal(result.body.error.code, "PRODUCT_NOT_FOUND");
});

test("handleCartAddRequest: out of stock -> 409 OUT_OF_STOCK, non-retryable", async () => {
  const repository = createFakeRepository({ addCartItem: { error: new Error("add_cart_item: insufficient stock for product p-1") } });
  const result = await handleCartAddRequest({ body: { productId: "p-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 409);
  assert.equal(result.body.error.code, "OUT_OF_STOCK");
  assert.equal(result.body.error.retryable, false);
});

test("handleCartAddRequest: mascot not unlocked -> 403 MASCOT_NOT_UNLOCKED", async () => {
  const repository = createFakeRepository({ addCartItem: { error: new Error("add_cart_item: required mascot not unlocked for product p-1") } });
  const result = await handleCartAddRequest({ body: { productId: "p-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 403);
  assert.equal(result.body.error.code, "MASCOT_NOT_UNLOCKED");
});

test("handleCartAddRequest: generic RPC failure -> 502, retryable:true, never leaking the raw error", async () => {
  const repository = createFakeRepository({ addCartItem: { error: new Error("relation shop_products does not exist") } });
  const result = await handleCartAddRequest({ body: { productId: "p-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 502);
  assert.equal(result.body.error.retryable, true);
  assert.doesNotMatch(JSON.stringify(result.body), /relation|does not exist/);
});

// --- cart-update ---

test("validateCartUpdateRequestShape: requires cartId AND a safe integer quantity", () => {
  assert.deepEqual(validateCartUpdateRequestShape({}), ["cartId is required.", "quantity must be an integer between 1 and 99."]);
  assert.deepEqual(validateCartUpdateRequestShape({ cartId: "c-1", quantity: 2 }), []);
  assert.deepEqual(validateCartUpdateRequestShape({ cartId: "c-1", quantity: -1 }), ["quantity must be an integer between 1 and 99."]);
});

test("handleCartUpdateRequest: a caller-forged low price cannot affect anything — the field doesn't even parse (extra allowlist violation)", async () => {
  const repository = createFakeRepository();
  const result = await handleCartUpdateRequest({
    body: { cartId: "c-1", quantity: 2, price: 1 },
    user: authenticatedUser(),
    correlationId: "corr-1",
    deps: { repository }
  });
  assert.equal(result.statusCode, 400);
  assert.equal(repository.calls.updateCartItemQuantity.length, 0);
});

test("handleCartUpdateRequest: cannot modify another user's cart item — RPC-level ownership check surfaces as CART_ITEM_NOT_FOUND, indistinguishable from a truly missing id", async () => {
  const repository = createFakeRepository({ updateCartItemQuantity: { error: new Error("update_cart_item_quantity: cart item c-999 not found") } });
  const result = await handleCartUpdateRequest({ body: { cartId: "c-999", quantity: 2 }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 404);
  assert.equal(result.body.error.code, "CART_ITEM_NOT_FOUND");
});

test("handleCartUpdateRequest: quantity 0, negative, non-integer, and over-limit are all rejected", async () => {
  const repository = createFakeRepository();
  for (const badQuantity of [0, -5, 1.5, 1000, "3"]) {
    const result = await handleCartUpdateRequest({ body: { cartId: "c-1", quantity: badQuantity }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
    assert.equal(result.statusCode, 400, `expected quantity=${JSON.stringify(badQuantity)} to be rejected`);
  }
  assert.equal(repository.calls.updateCartItemQuantity.length, 0);
});

test("handleCartUpdateRequest: out of stock -> 409 OUT_OF_STOCK", async () => {
  const repository = createFakeRepository({ updateCartItemQuantity: { error: new Error("update_cart_item_quantity: insufficient stock for product p-1") } });
  const result = await handleCartUpdateRequest({ body: { cartId: "c-1", quantity: 50 }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 409);
  assert.equal(result.body.error.code, "OUT_OF_STOCK");
});

// --- cart-remove ---

test("handleCartRemoveRequest: forwards ONLY cartId + verified userId; backend failure never falls back to a direct write (there is nothing else to fall back to — repository is the only path)", async () => {
  const repository = createFakeRepository({ removeCartItem: { data: true } });
  const result = await handleCartRemoveRequest({ body: { cartId: "c-1" }, user: authenticatedUser("real-user-id"), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data.removed, true);
  assert.deepEqual(repository.calls.removeCartItem[0], { userId: "real-user-id", cartId: "c-1" });
});

test("handleCartRemoveRequest: removing an already-removed / non-owned item returns removed:false, not an error (idempotent-friendly)", async () => {
  const repository = createFakeRepository({ removeCartItem: { data: false } });
  const result = await handleCartRemoveRequest({ body: { cartId: "c-not-mine" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data.removed, false);
});

test("handleCartRemoveRequest: repository failure -> 502 CART_REMOVE_FAILED, retryable:true, never a raw error leak", async () => {
  const repository = createFakeRepository({ removeCartItem: { error: new Error("connection reset") } });
  const result = await handleCartRemoveRequest({ body: { cartId: "c-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 502);
  assert.equal(result.body.error.retryable, true);
  assert.doesNotMatch(JSON.stringify(result.body), /connection reset/);
});

// --- cart-clear ---

test("handleCartClearRequest: accepts an empty body, forwards ONLY the verified userId", async () => {
  const repository = createFakeRepository({ clearCart: { data: 4 } });
  const result = await handleCartClearRequest({ body: {}, user: authenticatedUser("real-user-id"), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.data.removedCount, 4);
  assert.deepEqual(repository.calls.clearCart[0], { userId: "real-user-id" });
});

// --- checkout ---

test("validateCheckoutRequestShape: requires ONLY idempotencyKey", () => {
  assert.deepEqual(validateCheckoutRequestShape({}), ["idempotencyKey is required."]);
  assert.deepEqual(validateCheckoutRequestShape({ idempotencyKey: "k-1" }), []);
});

test("handleCheckoutRequest: rejects physical-goods pending checkout and never calls checkoutCart", async () => {
  const repository = createFakeRepository({
    checkoutCart: { data: { order_id: "o-1", order_no: "20260817-0001", total_amount: 500, total_items: 2, status: "pending", items: [] } }
  });
  const result = await handleCheckoutRequest({ body: { idempotencyKey: "k-1" }, user: authenticatedUser("real-user-id"), correlationId: "corr-1", deps: { repository } });

  assert.equal(result.statusCode, 409);
  assert.equal(result.body.error.code, "PHYSICAL_CHECKOUT_REQUIRED");
  assert.equal(repository.calls.checkoutCart.length, 0);
  assert.equal(totalCalls(repository), 0);
});

test("handleCheckoutRequest: never returns a paid or pending order payload", async () => {
  const repository = createFakeRepository({
    checkoutCart: { data: { order_id: "o-1", status: "pending" } }
  });
  const result = await handleCheckoutRequest({ body: { idempotencyKey: "k-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
  assert.equal(result.statusCode, 409);
  assert.equal(result.body?.data, undefined);
  assert.notEqual(result.body.error.code, "paid");
  assert.equal(repository.calls.checkoutCart.length, 0);
});

test("handleCheckoutRequest: empty cart, missing product, or out of stock still cannot create a pending order", async () => {
  for (const error of [
    new Error("checkout_cart: cart is empty (user=u-1)"),
    new Error("checkout_cart: product p-1 not found or not enabled"),
    new Error("checkout_cart: insufficient stock for product p-1"),
    new Error("fetch failed")
  ]) {
    const repository = createFakeRepository({ checkoutCart: { error } });
    const result = await handleCheckoutRequest({ body: { idempotencyKey: "k-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } });
    assert.equal(result.statusCode, 409);
    assert.equal(result.body.error.code, "PHYSICAL_CHECKOUT_REQUIRED");
    assert.equal(repository.calls.checkoutCart.length, 0);
  }
});

test("classifyCheckoutFailureReason: cross-user idempotency replay and internal data-inconsistency both collapse to UNKNOWN, never distinguished from a random unexpected error", () => {
  assert.equal(classifyCheckoutFailureReason(new Error("checkout_cart: idempotency key does not belong to this user")), "UNKNOWN");
  assert.equal(classifyCheckoutFailureReason(new Error("checkout_cart: cached order o-1 missing for idempotency key")), "UNKNOWN");
  assert.equal(classifyCheckoutFailureReason(new Error("totally different unexpected error")), "UNKNOWN");
});

test("handleCheckoutRequest: concurrent duplicate clicks still never call checkoutCart", async () => {
  const repository = createFakeRepository({
    checkoutCart: { data: { order_id: "o-1", status: "pending" } }
  });
  const results = await Promise.all([
    handleCheckoutRequest({ body: { idempotencyKey: "k-1" }, user: authenticatedUser(), correlationId: "corr-1", deps: { repository } }),
    handleCheckoutRequest({ body: { idempotencyKey: "k-1" }, user: authenticatedUser(), correlationId: "corr-2", deps: { repository } }),
    handleCheckoutRequest({ body: { idempotencyKey: "k-2" }, user: authenticatedUser(), correlationId: "corr-3", deps: { repository } })
  ]);
  for (const result of results) {
    assert.equal(result.statusCode, 409);
    assert.equal(result.body.error.code, "PHYSICAL_CHECKOUT_REQUIRED");
  }
  assert.equal(repository.calls.checkoutCart.length, 0);
});

test("classifyCartAddFailureReason / classifyCartUpdateFailureReason: map known messages to a fixed allowlist", () => {
  assert.equal(classifyCartAddFailureReason(new Error("add_cart_item: product p-1 not found or not enabled")), "PRODUCT_NOT_FOUND");
  assert.equal(classifyCartAddFailureReason(new Error("add_cart_item: required mascot not unlocked for product p-1")), "MASCOT_NOT_UNLOCKED");
  assert.equal(classifyCartAddFailureReason(new Error("add_cart_item: insufficient stock for product p-1")), "OUT_OF_STOCK");
  assert.equal(classifyCartUpdateFailureReason(new Error("update_cart_item_quantity: cart item c-1 not found")), "CART_ITEM_NOT_FOUND");
});

test("toHttpStatus: maps every known code, defaults unknown codes to 500", () => {
  assert.equal(toHttpStatus("PHYSICAL_CHECKOUT_REQUIRED"), 409);
  assert.equal(toHttpStatus("OUT_OF_STOCK"), 409);
  assert.equal(toHttpStatus("PRODUCT_NOT_FOUND"), 404);
  assert.equal(toHttpStatus("UNAUTHORIZED"), 401);
  assert.equal(toHttpStatus("SOMETHING_UNKNOWN"), 500);
});
