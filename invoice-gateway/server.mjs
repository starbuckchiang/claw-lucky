import { createServer } from "node:http";
import { handleInvoiceGateway } from "./giveme-b2c.mjs";
import {
  credentialPresence,
  loadGivemeCredentials,
  resolveGivemeMode,
} from "./load-credentials.mjs";

const port = Number(process.env.INVOICE_GATEWAY_PORT || 8787);
const mode = resolveGivemeMode(process.env);
const credentials = loadGivemeCredentials({ ...process.env, GIVEME_API_MODE: mode });
const env = {
  ...process.env,
  GIVEME_API_MODE: mode,
  GIVEME_API_URL: process.env.GIVEME_API_URL || "https://www.giveme.com.tw/invoice.do?action=addB2C",
  GIVEME_UNCODE: credentials.uncode,
  GIVEME_IDNO: credentials.idno,
  GIVEME_PASSWORD: credentials.password,
};

function send(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(payload);
}

const server = createServer(async (req, res) => {
  if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
    send(res, 200, {
      ok: true,
      mode,
      credentials: credentialPresence(credentials),
      token: env.INVOICE_GATEWAY_TOKEN ? "set" : "missing",
    });
    return;
  }
  if (req.method !== "POST") {
    send(res, 405, { ok: false, retryable: false, error: "method" });
    return;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  let payload = {};
  try {
    payload = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
  } catch (_error) {
    send(res, 400, { ok: false, retryable: false, error: "invalid_json" });
    return;
  }
  const result = await handleInvoiceGateway({
    action: "addB2C",
    authorization: String(req.headers.authorization || ""),
    payload,
    env,
    fetchImpl: fetch,
    nowMs: Date.now(),
  });
  send(res, result.status, result.body);
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`${JSON.stringify({
    listening: true,
    port,
    mode,
    credentials: credentialPresence(credentials),
    token: env.INVOICE_GATEWAY_TOKEN ? "set" : "missing",
  })}\n`);
});
