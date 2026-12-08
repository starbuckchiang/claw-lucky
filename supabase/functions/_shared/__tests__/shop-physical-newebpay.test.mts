import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import {
  assertLogisticsBrowserFields,
  assertMpgBrowserFields,
  buildLogisticsForm,
  buildShopMpgFields,
  codAvailable,
  decideLogisticsPayment,
  decideShopMpg,
  decryptHex,
  encryptHex,
  encryptLogisticsHex,
  logisticsInnerJson,
  normalizeShopPublicOrigin,
  parseLogisticsCreateShipmentJson,
  readSandboxConfig,
  resolveShopHosts,
  shopPublicPage,
  tradeSha,
} from "../shop-physical-newebpay.mts";
import { applyLogisticsNotify, createCodShipment, createPhysicalCheckout, createShipmentOnce, returnRedirect } from "../shop-physical-flow.mts";

const key = "12345678901234567890123456789012";
const iv = "1234567890123456";

test("only an explicit sandbox environment resolves a host", () => {
  assert.equal(resolveShopHosts("sandbox")?.mpg, "https://ccore.newebpay.com/MPG/mpg_gateway");
  assert.equal(resolveShopHosts("production"), null);
  assert.equal(resolveShopHosts("https://core.newebpay.com"), null);
});

test("missing sandbox settings are names only", () => {
  const config = readSandboxConfig({ NEWEBPAY_ENV: "production" });
  assert.equal(config.ok, false);
  assert.deepEqual(config.missing.includes("NEWEBPAY_ENV"), true);
  assert.equal(JSON.stringify(config).includes(key), false);
});

test("sandbox opens convenience-store cash on delivery and production keeps it closed", () => {
  const sandbox = readSandboxConfig({
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
  });
  assert.equal(sandbox.codEnabled, true);
  assert.equal(codAvailable(sandbox).ok, true);
  const production = readSandboxConfig({
    NEWEBPAY_ENV: "production",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
    NEWEBPAY_C2C_COD_ENABLED: "sandbox",
  });
  assert.equal(production.codEnabled, false);
  assert.match(codAvailable({ codEnabled: false }).reason, /尚未開放/);
});

test("credit fields round-trip and never include the hash key", async () => {
  const fields = await buildShopMpgFields({
    merchantId: "MS1234567",
    hashKey: key,
    hashIV: iv,
    merchantOrderNo: "SP1234567890",
    amount: 280,
    itemDesc: "吊飾",
    email: "shop-sim@example.com",
    notifyUrl: "https://example.test/functions/v1/shop-newebpay-mpg-notify",
    returnUrl: "https://example.test/functions/v1/shop-newebpay-mpg-return",
    timeStamp: 1700000000,
  });
  assert.equal(assertMpgBrowserFields(fields), true);
  assert.equal(JSON.stringify(fields).includes(key), false);
  const plain = await decryptHex(fields.TradeInfo, key, iv);
  assert.match(plain || "", /Amt=280/);
  assert.match(plain || "", /CREDIT=1/);
  assert.doesNotMatch(plain || "", /period/i);
  assert.equal(await tradeSha(fields.TradeInfo, key, iv), fields.TradeSha);
});

test("notify decisions cover success, failure, cancel, amount, and a stable duplicate key", () => {
  const success = decideShopMpg({
    Status: "SUCCESS",
    Result: { MerchantID: "MS1", MerchantOrderNo: "SP1", Amt: "280", TradeNo: "T1", PaymentType: "CREDIT", RespondCode: "00", Inst: "0" },
  }, "MS1", 280);
  assert.equal(success?.hint, "success");
  assert.equal(decideShopMpg({
    Status: "SUCCESS",
    Result: { MerchantID: "MS1", MerchantOrderNo: "SP1", Amt: "280", TradeNo: "T1", PaymentType: "CREDIT", RespondCode: "00" },
  }, "MS1", 280)?.chargeKey, success?.chargeKey);
  assert.equal(decideShopMpg({
    Status: "SUCCESS",
    Result: { MerchantID: "MS1", MerchantOrderNo: "SP1", Amt: "1", TradeNo: "T2", PaymentType: "CREDIT", RespondCode: "00" },
  }, "MS1", 280)?.hint, "amount_mismatch");
  assert.equal(decideShopMpg({ Status: "CUSTOMER_CANCEL", Result: { MerchantOrderNo: "SP1" } }, "MS1", 280)?.hint, "cancelled");
  assert.equal(decideShopMpg({ Status: "FAIL", Result: { MerchantOrderNo: "SP1", TradeNo: "T9" } }, "MS1", 280)?.hint, "failed");
});

test("pickup payment is collected only by the official picked-up code", () => {
  assert.equal(decideLogisticsPayment({ retId: "6", tradeType: "1", cardAlreadyPaid: false }).paymentStatus, "cod_collected");
  assert.equal(decideLogisticsPayment({ retId: "5", tradeType: "1", cardAlreadyPaid: false }).collected, false);
  assert.equal(decideLogisticsPayment({ retId: "-4", tradeType: "1", cardAlreadyPaid: false }).paymentStatus, "cod_awaiting_pickup");
  assert.equal(decideLogisticsPayment({ retId: "6", tradeType: "3", cardAlreadyPaid: true }).paymentStatus, "paid");
});

test("logistics print fields do not contain the hash key", async () => {
  const fields = await buildLogisticsForm({
    merchantId: "MS1234567",
    hashKey: key,
    hashIV: iv,
    inner: { MerchantOrderNo: "SP1", LgsType: "C2C", ShipType: "1", ReturnURL: "https://example.test/store", TimeStamp: "1700000000" },
  });
  assert.equal(assertLogisticsBrowserFields(fields), true);
  assert.equal(fields.Version_, "1.0");
});

test("sandbox checkout can create a cash-on-delivery order and production cannot", async () => {
  let passed = null;
  const env = { NEWEBPAY_ENV: "sandbox", NEWEBPAY_MERCHANT_ID: "MS1", NEWEBPAY_HASH_KEY: key, NEWEBPAY_HASH_IV: iv, SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765" };
  const created = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "cvs_cod", idempotencyKey: "k1", shipType: "1", recipientName: "測試人員", recipientPhone: "0912000000", recipientEmail: "shop-sim@example.com" },
    env,
    repo: { createShopPhysicalCheckout: async (args) => { passed = args; return { merchant_trade_no: "SP1", total_amount: 280 }; } },
  });
  assert.equal(created.status, 200);
  assert.equal(passed.codEnabled, true);
  assert.equal(passed.paymentPath, "cvs_cod");
  const refused = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "cvs_cod", idempotencyKey: "k1", shipType: "1" },
    env: { ...env, NEWEBPAY_ENV: "production" },
    repo: { createShopPhysicalCheckout: () => { throw new Error("should not create"); } },
  });
  assert.equal(refused.status, 409);
  assert.equal(returnRedirect({}, "SP1"), null);
  assert.match(returnRedirect({
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
  }, "SP1") || "", /shop_pay_return.html/);
});

test("cash on delivery shipment uses TradeType 1 and does not collect payment by itself", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
    SUPABASE_URL: "https://example.test",
  };
  const missingStore = await createCodShipment({
    userId: "user-1",
    merchantTradeNo: "SP1",
    env,
    repo: { getOwnOrder: async () => ({ logistics_trade_type: "1", payment_method: "CVS_COD", payment_status: "unpaid", merchant_trade_no: "SP1" }) },
  });
  assert.equal(missingStore.status, 409);
  const cipher = await encryptHex("TradeNo=LG1&LgsNo=CODE1", key, iv);
  const hash = await tradeSha(cipher, key, iv);
  let called = 0;
  const shipped = await createShipmentOnce({
    order: {
      merchant_trade_no: "SP1",
      logistics_trade_type: "1",
      payment_status: "unpaid",
      recipient_name: "測試人員",
      recipient_phone: "0912000000",
      recipient_email: "shop-sim@example.com",
      pickup_store_id: "123456",
      total_amount: 280,
      ship_type: "1",
    },
    env,
    now: 1700000000,
    repo: { markShopLogisticsCreated: async (args) => args },
    fetchImpl: async (url, init) => {
      called += 1;
      assert.equal(url, "https://ccore.newebpay.com/API/Logistic/createShipment");
      const params = new URLSearchParams(String(init.body));
      const plain = await decryptHex(params.get("EncryptData_") || "", key, iv);
      assert.equal((plain || "").startsWith("{"), true);
      const parsed = JSON.parse(plain || "{}");
      assert.equal(parsed.TradeType, "1");
      assert.equal((plain || "").includes("TradeType=1"), false);
      assert.equal(String(init.body).includes(key), false);
      return { text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash }) };
    },
  });
  assert.equal(called, 1);
  assert.equal(shipped.logisticsTradeNo, "LG1");
  assert.equal(shipped.logisticsNo, "CODE1");
  const again = await createShipmentOnce({
    order: { logistics_trade_no: "LG1", logistics_trade_type: "1" },
    env,
    repo: {},
    fetchImpl: async () => { throw new Error("duplicate shipment"); },
  });
  assert.equal(again.duplicate, true);
  const unpaidCard = await createShipmentOnce({
    order: { logistics_trade_type: "3", payment_status: "unpaid", merchant_trade_no: "SP2" },
    env,
    repo: {},
    fetchImpl: async () => { throw new Error("card unpaid"); },
  });
  assert.equal(unpaidCard.reason, "UNPAID");
});

test("public site base keeps a GitHub Pages path and rejects unsafe values", () => {
  const sandboxEnv = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
  };
  const pages = returnRedirect({
    ...sandboxEnv,
    SHOP_PUBLIC_ORIGIN: "https://starbuckchiang.github.io/claw-lucky/",
  }, "SP_1");
  assert.equal(pages, "https://starbuckchiang.github.io/claw-lucky/shop_pay_return.html?merchantTradeNo=SP_1");
  const root = returnRedirect({
    ...sandboxEnv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
  }, "SP1");
  assert.equal(root, "https://example.test/shop_pay_return.html?merchantTradeNo=SP1");
  assert.equal(normalizeShopPublicOrigin("https://example.test/"), "https://example.test");
  assert.equal(returnRedirect({
    ...sandboxEnv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765/",
  }, "SP1"), "http://127.0.0.1:8765/shop_pay_return.html?merchantTradeNo=SP1");
  const encoded = shopPublicPage(
    "https://starbuckchiang.github.io/claw-lucky",
    "shop_pay_return.html",
    { merchantTradeNo: "A B&C" },
  );
  const parsed = new URL(encoded || "http://invalid.test/");
  assert.equal(parsed.searchParams.get("merchantTradeNo"), "A B&C");
  assert.equal((encoded || "").includes("A B&C"), false);
  for (const bad of [
    "https://starbuckchiang.github.io/claw-lucky?next=https://evil.test",
    "https://starbuckchiang.github.io/claw-lucky#hash",
    "https://user:pass@starbuckchiang.github.io/claw-lucky",
    "http://starbuckchiang.github.io/claw-lucky",
    "https://starbuckchiang.github.io/claw-lucky/../secret",
    "https://starbuckchiang.github.io/claw-lucky/%2e%2e/secret",
  ]) {
    const config = readSandboxConfig({ ...sandboxEnv, SHOP_PUBLIC_ORIGIN: bad });
    assert.equal(config.ok, false, bad);
    assert.equal(config.missing.includes("SHOP_PUBLIC_ORIGIN"), true, bad);
    assert.equal(returnRedirect({ ...sandboxEnv, SHOP_PUBLIC_ORIGIN: bad }, "SP1"), null, bad);
  }
  assert.equal(returnRedirect({
    ...sandboxEnv,
    SHOP_PUBLIC_ORIGIN: "https://starbuckchiang.github.io/claw-lucky",
  }, "https://evil.test"), null);
});

test("encrypt round-trip keeps unicode", async () => {
  const cipher = await encryptHex("門市=信義", key, iv);
  assert.equal(await decryptHex(cipher, key, iv), "門市=信義");
});

test("logistics EncryptData_ is JSON then AES and HashData_ hashes the cipher", async () => {
  const inner = {
    MerchantOrderNo: "SPTEST001",
    LgsType: "C2C",
    ShipType: "1",
    ReturnURL: "https://example.test/store",
    TimeStamp: "1700000000",
  };
  const plain = logisticsInnerJson(inner);
  assert.equal(plain, JSON.stringify(inner));
  const parsed = JSON.parse(plain);
  assert.equal(parsed.MerchantOrderNo, "SPTEST001");
  assert.equal(parsed.LgsType, "C2C");
  assert.equal(plain.includes("MerchantOrderNo="), false);
  const padProbe = "MerchantOrderNo=SP1&LgsType=C2C&ShipType=1";
  assert.notEqual(await encryptLogisticsHex(padProbe, key, iv), await encryptHex(padProbe, key, iv));
  const nodeCipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(key), Buffer.from(iv));
  const expected = Buffer.concat([nodeCipher.update(plain, "utf8"), nodeCipher.final()]).toString("hex");
  assert.equal(await encryptLogisticsHex(plain, key, iv), expected);
  const fields = await buildLogisticsForm({
    merchantId: "MS_VECTOR",
    hashKey: key,
    hashIV: iv,
    inner,
  });
  assert.equal(await decryptHex(fields.EncryptData_, key, iv), plain);
  assert.equal(JSON.parse(await decryptHex(fields.EncryptData_, key, iv) || "{}").ReturnURL, inner.ReturnURL);
  assert.equal(await tradeSha(fields.EncryptData_, key, iv), fields.HashData_);
  assert.equal(fields.RespondType_, "JSON");
  assert.equal(JSON.stringify(fields).includes(key), false);
});

test("MPG TradeInfo stays a query string, not JSON", async () => {
  const fields = await buildShopMpgFields({
    merchantId: "MS1234567",
    hashKey: key,
    hashIV: iv,
    merchantOrderNo: "SP1234567890",
    amount: 280,
    itemDesc: "吊飾",
    email: "shop-sim@example.com",
    notifyUrl: "https://example.test/functions/v1/shop-newebpay-mpg-notify",
    returnUrl: "https://example.test/functions/v1/shop-newebpay-mpg-return",
    timeStamp: 1700000000,
  });
  const plain = await decryptHex(fields.TradeInfo, key, iv);
  assert.equal((plain || "").startsWith("{"), false);
  assert.match(plain || "", /Amt=280/);
  assert.match(plain || "", /MerchantOrderNo=SP1234567890/);
});

test("logistics notify still parses the old query-string EncryptData_", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
  };
  const tradeNo = "SPNOTIFY1";
  const queryPlain = `MerchantOrderNo=${tradeNo}&RetId=6&LgsNo=L123&TradeType=1`;
  const cipher = await encryptLogisticsHex(queryPlain, key, iv);
  let seen = null;
  const result = await applyLogisticsNotify({
    fields: { EncryptData_: cipher, HashData_: await tradeSha(cipher, key, iv) },
    env,
    repo: {
      getOrderByTradeNo: async (no) => (no === tradeNo ? { merchant_trade_no: tradeNo, logistics_trade_type: "1", payment_status: "unpaid" } : null),
      applyShopLogisticsNotify: async (args) => {
        seen = args;
        return { payment_status: "cod_collected", duplicate: false };
      },
    },
  });
  assert.equal(result.status, 200);
  assert.equal(seen.merchantTradeNo, tradeNo);
  assert.equal(seen.retId, "6");
  assert.equal(seen.logisticsNo, "L123");
  assert.equal(seen.paymentStatus, "cod_collected");
});

test("logistics notify also parses JSON EncryptData_", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
  };
  const tradeNo = "SPNOTIFY2";
  const jsonPlain = JSON.stringify({ MerchantOrderNo: tradeNo, RetId: "5", LgsNo: "L999", TradeType: "1" });
  const cipher = await encryptLogisticsHex(jsonPlain, key, iv);
  let seen = null;
  const result = await applyLogisticsNotify({
    fields: { EncryptData_: cipher, HashData_: await tradeSha(cipher, key, iv) },
    env,
    repo: {
      getOrderByTradeNo: async (no) => (no === tradeNo ? { merchant_trade_no: tradeNo, logistics_trade_type: "1", payment_status: "unpaid" } : null),
      applyShopLogisticsNotify: async (args) => {
        seen = args;
        return { payment_status: "cod_awaiting_pickup", duplicate: false };
      },
    },
  });
  assert.equal(result.status, 200);
  assert.equal(seen.merchantTradeNo, tradeNo);
  assert.equal(seen.retId, "5");
  assert.equal(seen.logisticsNo, "L999");
});

test("createShipment JSON parser only accepts the NDNSv1.0.0 Status/EncryptData object", () => {
  assert.equal(parseLogisticsCreateShipmentJson("").reason, "EMPTY_RESPONSE");
  assert.equal(parseLogisticsCreateShipmentJson("   ").format, "empty");
  assert.equal(parseLogisticsCreateShipmentJson("<html>4104</html>").reason, "BAD_RESPONSE");
  assert.equal(parseLogisticsCreateShipmentJson("<html>4104</html>").format, "html");
  assert.equal(parseLogisticsCreateShipmentJson("Status=SUCCESS").reason, "BAD_RESPONSE");
  assert.equal(parseLogisticsCreateShipmentJson("Status=SUCCESS").format, "not_json");
  const failed = parseLogisticsCreateShipmentJson(JSON.stringify({ Status: "1103", Message: "已存在相同的商店訂單編號" }));
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, "1103");
  assert.equal(failed.newebpayStatus, "1103");
  const bom = parseLogisticsCreateShipmentJson(`\uFEFF${JSON.stringify({ Status: "SUCCESS", EncryptData: "abc", HashData: "def" })}`);
  assert.equal(bom.ok, true);
  assert.equal(bom.format, "json");
});

test("createShipment writes the order only after a SUCCESS JSON body with TradeNo", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
    SUPABASE_URL: "https://example.test",
  };
  const order = {
    merchant_trade_no: "SPPARSE1",
    logistics_trade_type: "1",
    payment_status: "unpaid",
    recipient_name: "測試人員",
    recipient_phone: "0912000000",
    recipient_email: "shop-sim@example.com",
    pickup_store_id: "123456",
    total_amount: 280,
    ship_type: "1",
  };
  const cipher = await encryptHex("TradeNo=LG9&LgsNo=CODE9", key, iv);
  const hash = await tradeSha(cipher, key, iv);
  let marked = 0;
  const repo = {
    markShopLogisticsCreated: async (args) => {
      marked += 1;
      return args;
    },
  };
  const html = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({ status: 200, headers: { get: () => "text/html" }, text: async () => "<html>fail</html>" }),
  });
  assert.equal(html.reason, "BAD_RESPONSE");
  assert.equal(html.parseFormat, "html");
  assert.equal(marked, 0);
  const empty = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({ status: 200, headers: { get: () => "application/json" }, text: async () => "" }),
  });
  assert.equal(empty.reason, "EMPTY_RESPONSE");
  assert.equal(marked, 0);
  const httpErr = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({ status: 502, headers: { get: () => "text/plain" }, text: async () => "bad gateway" }),
  });
  assert.equal(httpErr.reason, "HTTP_ERROR");
  assert.equal(httpErr.httpStatus, 502);
  assert.equal(marked, 0);
  const httpSuccessJson = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({
      status: 500,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash }),
    }),
  });
  assert.equal(httpSuccessJson.reason, "HTTP_ERROR");
  assert.equal(httpSuccessJson.httpStatus, 500);
  assert.equal(httpSuccessJson.newebpayStatus, "SUCCESS");
  assert.equal(marked, 0);
  const failed = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ Status: "1101", Message: "新增物流訂單失敗" }),
    }),
  });
  assert.equal(failed.reason, "1101");
  assert.equal(failed.newebpayStatus, "1101");
  assert.equal(marked, 0);
  const emptyCipher = await encryptHex("Amt=280", key, iv);
  const emptyHash = await tradeSha(emptyCipher, key, iv);
  const missing = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({
      status: 200,
      headers: { get: () => "application/json" },
      text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: emptyCipher, HashData: emptyHash }),
    }),
  });
  assert.equal(missing.reason, "MISSING_TRADE");
  assert.equal(marked, 0);
  const bomOk = await createShipmentOnce({
    order,
    env,
    repo,
    fetchImpl: async () => ({
      status: 200,
      headers: { get: () => "application/json; charset=utf-8" },
      text: async () => `\uFEFF${JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash })}`,
    }),
  });
  assert.equal(bomOk.logisticsTradeNo, "LG9");
  assert.equal(bomOk.logisticsNo, "CODE9");
  assert.equal(marked, 1);
});
