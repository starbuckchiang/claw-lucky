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
  logisticsRequestHeaders,
  newebpayLogisticsUserAgent,
  normalizeShopPublicOrigin,
  readSandboxConfig,
  resolveShopHosts,
  shopPublicPage,
  tradeSha,
} from "../shop-physical-newebpay.mts";
import { applyMpgNotify, createCodShipment, createPaidCvsShipment, createPhysicalCheckout, createShipmentOnce, mpgFormForOrder, returnRedirect, storeMapForm } from "../shop-physical-flow.mts";

const key = "12345678901234567890123456789012";
const iv = "1234567890123456";

test("only an explicit sandbox or production environment resolves a host", () => {
  assert.equal(resolveShopHosts("sandbox")?.mpg, "https://ccore.newebpay.com/MPG/mpg_gateway");
  assert.equal(resolveShopHosts("production")?.mpg, "https://core.newebpay.com/MPG/mpg_gateway");
  assert.equal(resolveShopHosts("https://core.newebpay.com"), null);
});

test("logistics requests use newebpay plus the eight-digit company id", () => {
  assert.equal(newebpayLogisticsUserAgent("94015483"), "newebpay_94015483");
  assert.equal(newebpayLogisticsUserAgent("123"), null);
  assert.equal(logisticsRequestHeaders("94015483")?.["User-Agent"], "newebpay_94015483");
});

test("missing shop settings are names only", () => {
  const config = readSandboxConfig({ NEWEBPAY_ENV: "production" });
  assert.equal(config.ok, false);
  assert.equal(config.missing.includes("NEWEBPAY_ENV"), false);
  assert.equal(config.missing.includes("NEWEBPAY_MERCHANT_ID"), true);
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
  assert.equal(production.ok, true);
  assert.equal(production.hosts?.mpg, "https://core.newebpay.com/MPG/mpg_gateway");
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

test("this checkout accepts card payment with an address and refuses cash on delivery", async () => {
  let passed = null;
  const env = { NEWEBPAY_ENV: "sandbox", NEWEBPAY_MERCHANT_ID: "MS1", NEWEBPAY_HASH_KEY: key, NEWEBPAY_HASH_IV: iv, SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765" };
  const missingAddress = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "card_manual", idempotencyKey: "k1", recipientName: "測試人員", recipientPhone: "0912000000", recipientEmail: "shop-sim@example.com" },
    env,
    repo: { createShopManualCardCheckout: () => { throw new Error("should not create"); } },
  });
  assert.equal(missingAddress.status, 400);
  const created = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "card_manual", idempotencyKey: "k1", recipientName: "測試人員", recipientPhone: "0912000000", recipientEmail: "shop-sim@example.com", recipientAddress: "台北市中正區測試路1號" },
    env,
    repo: { createShopManualCardCheckout: async (args) => { passed = args; return { merchant_trade_no: "SP1", total_amount: 30 }; } },
  });
  assert.equal(created.status, 200);
  assert.equal(passed.recipientAddress, "台北市中正區測試路1號");
  assert.equal(created.body.data.total_amount, 30);
  const cvs = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "card_cvs_nopay", idempotencyKey: "k2", shipType: "1", recipientName: "測試人員", recipientPhone: "0912000000", recipientEmail: "shop-sim@example.com" },
    env,
    repo: {
      createShopManualCardCheckout: () => { throw new Error("should not create postal"); },
      createShopPhysicalCheckout: () => { throw new Error("batch 1 does not create CVS orders"); },
    },
  });
  assert.equal(cvs.status, 409);
  const refused = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "cvs_cod", idempotencyKey: "k1", shipType: "1" },
    env: { ...env, NEWEBPAY_C2C_COD_ENABLED: "off" },
    repo: { createShopManualCardCheckout: () => { throw new Error("should not create"); }, createShopPhysicalCheckout: () => { throw new Error("should not create"); } },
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

test("credit card one-time payment does not require a convenience-store map", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
    SUPABASE_URL: "https://example.test",
  };
  const tradeNo = `SP${"b".repeat(20)}`;
  const ready = await mpgFormForOrder({
    userId: "user-1",
    merchantTradeNo: tradeNo,
    env,
    now: 1700000000,
    repo: {
      getOwnOrder: async () => ({
        payment_method: "CREDIT",
        payment_status: "unpaid",
        merchant_trade_no: tradeNo,
        total_amount: 30,
        recipient_email: "shop-sim@example.com",
        pickup_store_id: "",
        fulfillment_channel: "manual",
      }),
    },
  });
  assert.equal(ready.status, 200);
  assert.equal(ready.body.data.gateway, "https://ccore.newebpay.com/MPG/mpg_gateway");
  assert.equal(ready.body.data.fields.Version, "2.0");
  assert.equal(Object.hasOwn(ready.body.data.fields, "EncryptData_"), false);
  const needStore = await mpgFormForOrder({
    userId: "user-1",
    merchantTradeNo: tradeNo,
    env,
    now: 1700000000,
    repo: {
      getOwnOrder: async () => ({
        payment_method: "CREDIT",
        payment_status: "unpaid",
        merchant_trade_no: tradeNo,
        total_amount: 95,
        recipient_email: "shop-sim@example.com",
        pickup_store_id: "",
        fulfillment_channel: "physical_cvs",
      }),
    },
  });
  assert.equal(needStore.status, 409);
});

test("cash on delivery shipment uses TradeType 1 and does not collect payment by itself", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    NEWEBPAY_UBN: "94015483",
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
      assert.equal(init.headers["User-Agent"], "newebpay_94015483");
      const params = new URLSearchParams(String(init.body));
      const plain = await decryptHex(params.get("EncryptData_") || "", key, iv);
      assert.equal((plain || "").startsWith("{"), true);
      assert.match(plain || "", /"TradeType":"1"/);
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
  const missingUbn = await createShipmentOnce({
    order: { logistics_trade_type: "1", merchant_trade_no: "SP3", pickup_store_id: "123456" },
    env: { ...env, NEWEBPAY_UBN: "" },
    repo: {},
    fetchImpl: async () => { throw new Error("should not send"); },
  });
  assert.equal(missingUbn.reason, "MISSING_UBN");
  let marked = 0;
  const httpErr = await createShipmentOnce({
    order: {
      merchant_trade_no: "SPHTTP",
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
    repo: { markShopLogisticsCreated: async (args) => { marked += 1; return args; } },
    fetchImpl: async () => ({
      status: 403,
      text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash }),
    }),
  });
  assert.equal(httpErr.reason, "HTTP_ERROR");
  assert.equal(httpErr.httpStatus, 403);
  assert.equal(marked, 0);
});

test("prepaid convenience-store card payment sends logistics and postal orders do not", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    NEWEBPAY_UBN: "94015483",
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765",
    SUPABASE_URL: "https://example.test",
  };
  let shipped = 0;
  const cipher = await encryptHex("TradeNo=LG2&LgsNo=CODE2", key, iv);
  const hash = await tradeSha(cipher, key, iv);
  const cvsOrder = {
    merchant_trade_no: "SPprepaid000000000001",
    fulfillment_channel: "physical_cvs",
    logistics_trade_type: "3",
    payment_method: "CREDIT",
    payment_status: "unpaid",
    pickup_store_id: "236113",
    total_amount: 95,
    recipient_name: "測試人員",
    recipient_phone: "0912000000",
    recipient_email: "shop-sim@example.com",
    ship_type: "1",
  };
  const plain = JSON.stringify({
    Status: "SUCCESS",
    MerchantID: "MS1",
    Result: {
      MerchantID: "MS1",
      MerchantOrderNo: cvsOrder.merchant_trade_no,
      Amt: "95",
      RespondCode: "00",
      TradeNo: "T95",
      PaymentType: "CREDIT",
      Inst: "0",
    },
  });
  const tradeInfo = await encryptHex(plain, key, iv);
  const notified = await applyMpgNotify({
    fields: { MerchantID: "MS1", TradeInfo: tradeInfo, TradeSha: await tradeSha(tradeInfo, key, iv) },
    env,
    repo: {
      getOrderByTradeNo: async () => cvsOrder,
      applyShopMpgNotify: async () => ({ payment_status: "paid", duplicate: false }),
      markShopLogisticsCreated: async (args) => args,
      claimShopInvoice: async () => ({ claimed: false }),
    },
    fetchImpl: async (url) => {
      shipped += 1;
      assert.equal(url, "https://ccore.newebpay.com/API/Logistic/createShipment");
      return { status: 200, text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash }) };
    },
  });
  assert.equal(notified.status, 200);
  assert.equal(shipped, 1);
  const postal = await createPaidCvsShipment({
    userId: "user-1",
    merchantTradeNo: "SPPOST",
    env,
    repo: { getOwnOrder: async () => ({ fulfillment_channel: "physical_manual", payment_method: "CREDIT", payment_status: "paid" }) },
  });
  assert.equal(postal.status, 409);
  const retry = await createPaidCvsShipment({
    userId: "user-1",
    merchantTradeNo: cvsOrder.merchant_trade_no,
    env,
    repo: {
      getOwnOrder: async () => ({ ...cvsOrder, payment_status: "paid" }),
      markShopLogisticsCreated: async (args) => args,
    },
    fetchImpl: async () => ({ status: 200, text: async () => JSON.stringify({ Status: "SUCCESS", EncryptData: cipher, HashData: hash }) }),
  });
  assert.equal(retry.status, 200);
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

test("logistics cipher uses OpenSSL padding and the manual hash string", async () => {
  const sample = await tradeSha("AAAABBBBCCCCDDDD", "12345678901234567890123456789012", "12345678");
  assert.equal(sample, "5C6C504A2F2B2E3EB5CA80998F626307ACD327AC6DCE4FF84F86B021988B2576");
  const padProbe = "MerchantOrderNo=SP1&LgsType=C2C&ShipType=1";
  assert.notEqual(await encryptLogisticsHex(padProbe, key, iv), await encryptHex(padProbe, key, iv));
  const plain = JSON.stringify({ MerchantOrderNo: "SP1", LgsType: "C2C", ShipType: "1" });
  const cipher = crypto.createCipheriv("aes-256-cbc", Buffer.from(key), Buffer.from(iv));
  const expected = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]).toString("hex");
  assert.equal(await encryptLogisticsHex(plain, key, iv), expected);
  assert.equal(await decryptHex(expected, key, iv), plain);
  const fields = await buildLogisticsForm({
    merchantId: "MS1",
    hashKey: key,
    hashIV: iv,
    inner: { MerchantOrderNo: "SP1", LgsType: "C2C", ShipType: "1" },
  });
  assert.equal(fields.Version_, "1.0");
  assert.equal(await decryptHex(fields.EncryptData_, key, iv), plain);
  assert.equal(await tradeSha(fields.EncryptData_, key, iv), fields.HashData_);
  assert.equal(JSON.stringify(fields).includes(key), false);
});

test("logistics EncryptData_ is JSON then AES, not a query string", async () => {
  const vectorKey = "12345678901234567890123456789012";
  const vectorIv = "1234567890123456";
  const inner = {
    MerchantOrderNo: "SPTEST001",
    LgsType: "C2C",
    ShipType: "1",
    ReturnURL: "https://example.test/store",
    TimeStamp: "1700000000",
  };
  const plain = logisticsInnerJson(inner);
  assert.equal(plain, JSON.stringify(inner));
  assert.equal(plain.startsWith("{"), true);
  assert.equal(plain.includes("MerchantOrderNo="), false);
  const encryptData = await encryptLogisticsHex(plain, vectorKey, vectorIv);
  const hashData = await tradeSha(encryptData, vectorKey, vectorIv);
  const fields = await buildLogisticsForm({
    merchantId: "MS_VECTOR",
    hashKey: vectorKey,
    hashIV: vectorIv,
    inner,
  });
  assert.deepEqual(Object.keys(fields), ["UID_", "EncryptData_", "HashData_", "Version_", "RespondType_"]);
  assert.equal(fields.UID_, "MS_VECTOR");
  assert.equal(fields.EncryptData_, encryptData);
  assert.equal(fields.HashData_, hashData);
  assert.equal(fields.Version_, "1.0");
  assert.equal(fields.RespondType_, "JSON");
  assert.equal(await decryptHex(fields.EncryptData_, vectorKey, vectorIv), plain);
  assert.equal(JSON.parse(plain).ReturnURL, "https://example.test/store");
  assert.equal(fields.EncryptData_, fields.EncryptData_.toLowerCase());
  assert.equal(fields.HashData_, fields.HashData_.toUpperCase());
  assert.equal(JSON.stringify(fields).includes(vectorKey), false);
  assert.equal(JSON.stringify(fields).includes(vectorIv), false);
});

test("store map reads only the sandbox credential names", () => {
  const names = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
    NEWEBPAY_ENVIRONMENT: "production",
  };
  const config = readSandboxConfig(names);
  assert.equal(config.ok, true);
  assert.equal(config.merchantId, "MS1");
  assert.equal(config.hosts?.logistic, "https://ccore.newebpay.com/API/Logistic");
  const ignored = readSandboxConfig({
    NEWEBPAY_ENVIRONMENT: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "https://example.test",
  });
  assert.equal(ignored.ok, false);
  assert.equal(ignored.missing.includes("NEWEBPAY_ENV"), true);
});

test("store map shows a status code and does not echo the gateway payload", async () => {
  const env = {
    NEWEBPAY_ENV: "sandbox",
    NEWEBPAY_MERCHANT_ID: "MS1",
    NEWEBPAY_HASH_KEY: key,
    NEWEBPAY_HASH_IV: iv,
    SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:5588",
    SUPABASE_URL: "https://example.test",
  };
  const order = { payment_status: "unpaid", merchant_trade_no: "SP1", ship_type: "1" };
  const rejected = await storeMapForm({
    userId: "user-1",
    merchantTradeNo: "SP1",
    env,
    now: 1700000000,
    repo: { getOwnOrder: async () => order },
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://ccore.newebpay.com/API/Logistic/storeMap");
      assert.equal(init?.method, "POST");
      return {
        status: 200,
        text: async () => `\uFEFF${JSON.stringify({
          Status: "4104",
          Message: "加密資料有誤",
          UID: "SHOULD_NOT_LEAK",
          EncryptData: "aabbcc",
        })}`,
      };
    },
  });
  assert.equal(rejected.status, 502);
  assert.equal(rejected.body.error.code, "NEWEBPAY_4104");
  const packed = JSON.stringify(rejected.body);
  assert.equal(packed.includes("SHOULD_NOT_LEAK"), false);
  assert.equal(packed.includes("aabbcc"), false);
  const opened = await storeMapForm({
    userId: "user-1",
    merchantTradeNo: "SP1",
    env,
    now: 1700000000,
    repo: { getOwnOrder: async () => order },
    fetchImpl: async () => ({ status: 200, text: async () => "<html>store map</html>" }),
  });
  assert.equal(opened.status, 200);
  assert.equal(opened.body.data.action, "https://ccore.newebpay.com/API/Logistic/storeMap");
  assert.equal(assertLogisticsBrowserFields(opened.body.data.fields), true);
});

test("encrypt round-trip keeps unicode", async () => {
  const cipher = await encryptHex("門市=信義", key, iv);
  assert.equal(await decryptHex(cipher, key, iv), "門市=信義");
});
