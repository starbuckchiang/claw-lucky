import test from "node:test";
import assert from "node:assert/strict";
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
  readSandboxConfig,
  resolveShopHosts,
  tradeSha,
} from "../shop-physical-newebpay.mts";
import { createPhysicalCheckout, returnRedirect } from "../shop-physical-flow.mts";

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

test("convenience-store cash on delivery stays closed until the sandbox flag is set", () => {
  assert.match(codAvailable({ codEnabled: false }).reason, /尚未開放/);
  assert.equal(codAvailable({ codEnabled: true }).ok, true);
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

test("checkout refuses cash on delivery and a return URL is not a payment approval", async () => {
  const refused = await createPhysicalCheckout({
    userId: "user-1",
    body: { paymentPath: "cvs_cod", idempotencyKey: "k1", shipType: "1" },
    env: { NEWEBPAY_ENV: "sandbox", NEWEBPAY_MERCHANT_ID: "MS1", NEWEBPAY_HASH_KEY: key, NEWEBPAY_HASH_IV: iv, SHOP_PUBLIC_ORIGIN: "http://127.0.0.1:8765" },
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

test("encrypt round-trip keeps unicode", async () => {
  const cipher = await encryptHex("門市=信義", key, iv);
  assert.equal(await decryptHex(cipher, key, iv), "門市=信義");
});
