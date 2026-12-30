import { readFileSync } from "node:fs";
import { buildAddB2CBody, GIVEME_ADD_B2C_URL } from "./giveme-b2c.mjs";

const text = readFileSync(process.argv[2], "utf8");
function pick(label) {
  const matched = text.match(new RegExp(`${label}\\s*(\\S+)`));
  return matched ? matched[1] : "";
}

const datetime = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Taipei",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
const body = buildAddB2CBody({
  datetime,
  state: "0",
  totalFee: "2",
  content: "Claw Lucky API test",
  orderCode: "LUCK-261207-900001",
  items: [{ name: "API test item", money: 2, number: 1 }],
}, {
  uncode: pick("統編"),
  idno: pick("證號"),
  password: pick("密碼"),
}, Date.now());

const response = await fetch(GIVEME_ADD_B2C_URL, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});
const raw = await response.text();
let parsed = {};
try {
  parsed = JSON.parse(raw);
} catch (_error) {
  parsed = {};
}
process.stdout.write(`${JSON.stringify({
  httpStatus: response.status,
  success: parsed.success ?? null,
  code: parsed.code || "",
  msg: parsed.msg || "",
})}\n`);
