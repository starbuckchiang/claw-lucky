import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  buildAddB2CBody,
  buildQueryBody,
  givemeLiveAllowed,
  handleInvoiceGateway,
} from "./giveme-b2c.mjs";

const credentials = { uncode: "00000000", idno: "api-user", password: "fake-password" };
const payload = {
  datetime: "2026-12-07",
  state: "0",
  totalFee: "30",
  content: "Claw Lucky shop",
  orderCode: "LUCK-261207-000099",
  items: [{ name: "Sandbox item", money: 30, number: 1 }],
};

test("B2C sign is uppercase MD5 and the password is not a request field", () => {
  const body = buildAddB2CBody(payload, credentials, 1700000000000);
  const expected = createHash("md5").update(`1700000000000${credentials.idno}${credentials.password}`).digest("hex").toUpperCase();
  assert.equal(body.sign, expected);
  assert.equal(body.timeStamp, "1700000000000");
  assert.equal(body.totalFee, "30");
  assert.equal(body.orderCode, payload.orderCode);
  assert.equal(Object.hasOwn(body, "password"), false);
  assert.equal(JSON.stringify(body).includes(credentials.password), false);
});

test("query uses the invoice code and cannot search by orderCode", () => {
  const body = buildQueryBody("AB12345678", credentials, 1700000000000);
  assert.equal(body.code, "AB12345678");
  assert.equal(Object.hasOwn(body, "orderCode"), false);
  assert.equal(buildQueryBody("", credentials, 1700000000000), null);
});

test("the fixed-IP gateway does not call Giveme when no test mode exists", async () => {
  let called = 0;
  const fetchImpl = async () => {
    called += 1;
    return new Response("{}");
  };
  const blocked = await handleInvoiceGateway({
    action: "addB2C",
    authorization: "Bearer gateway-token",
    env: { INVOICE_GATEWAY_TOKEN: "gateway-token" },
    fetchImpl,
  });
  const production = givemeLiveAllowed({
    GIVEME_API_MODE: "production",
    GIVEME_API_URL: "https://www.giveme.com.tw/invoice.do?action=addB2C",
  });
  const sandbox = givemeLiveAllowed({
    GIVEME_API_MODE: "test",
    GIVEME_API_URL: "https://www.giveme.com.tw/invoice.do?action=addB2C",
  });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error, "giveme_live_blocked");
  assert.equal(production, true);
  assert.equal(sandbox, true);
  assert.equal(called, 0);
  assert.equal(JSON.stringify(blocked).includes("gateway-token"), false);
});

test("test mode posts addB2C to the confirmed Giveme URL and omits the password", async () => {
  let seen = null;
  const result = await handleInvoiceGateway({
    action: "addB2C",
    authorization: "Bearer gateway-token",
    nowMs: 1700000000000,
    payload,
    env: {
      INVOICE_GATEWAY_TOKEN: "gateway-token",
      GIVEME_API_MODE: "test",
      GIVEME_API_URL: "https://www.giveme.com.tw/invoice.do?action=addB2C",
      GIVEME_UNCODE: credentials.uncode,
      GIVEME_IDNO: credentials.idno,
      GIVEME_PASSWORD: credentials.password,
    },
    fetchImpl: async (url, init) => {
      seen = { url, body: JSON.parse(init.body) };
      return new Response(JSON.stringify({ success: "true", code: "AB12345678" }), { status: 200 });
    },
  });
  assert.equal(result.body.ok, true);
  assert.equal(result.body.invoiceNo, "AB12345678");
  assert.equal(seen.url, "https://www.giveme.com.tw/invoice.do?action=addB2C");
  assert.equal(Object.hasOwn(seen.body, "password"), false);
  assert.equal(seen.body.totalFee, "30");
});
