import http from "node:http";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
const require = createRequire(import.meta.url);
const Faq = require("../js/pages/support-demo-faq.js");
const {
  MODEL,
  VOICE,
  INSTRUCTIONS,
  handleSupportTts
} = require("../supabase/functions/_shared/support-tts-handler.js");
const { handleSupportRag } = require("../supabase/functions/_shared/support-rag-handler.js");
const ragCatalog = require("../supabase/functions/support-rag/knowledge-catalog.json");
const catalog = {
  model: MODEL,
  voice: VOICE,
  instructions: INSTRUCTIONS,
  replies: Faq.approvedSpeechMap()
};

const apiKey = process.env.OPENAI_API_KEY;
if (!apiKey) throw new Error("Set OPENAI_API_KEY before starting the demo.");

const host = "127.0.0.1";
const port = Number(process.env.SUPPORT_DEMO_PORT || 8766);
const staticPort = port + 1;
const origin = `http://${host}:${port}`;
const pythonBin = process.env.PYTHON || (process.platform === "win32" ? "python" : "python3");
const assets = spawn(pythonBin, ["-m", "http.server", String(staticPort), "--bind", host], {
  stdio: "inherit"
});

const memoryCache = new Map();
const inflight = new Map();
let missCount = 0;

function hashHex(value) {
  return createHash("sha256").update(value).digest("hex");
}

function hostAllowed(hostHeader) {
  const value = String(hostHeader || "");
  return value === `${host}:${port}` || value === host || value.endsWith(".trycloudflare.com");
}

function originAllowed(requestOrigin) {
  return requestOrigin === origin || /\.trycloudflare\.com$/.test(requestOrigin || "");
}

async function synthesize(request, response) {
  const requestOrigin = request.headers.origin || "";
  if (request.method !== "POST" || !originAllowed(requestOrigin) ||
      request.headers["content-type"]?.split(";")[0] !== "application/json") {
    response.writeHead(403).end();
    return;
  }
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 4000) {
      response.writeHead(413).end();
      return;
    }
  }
  const result = await handleSupportTts(
    { catalog, bodyText: raw },
    {
      hashHex,
      inflight,
      cacheGet: async (key) => memoryCache.get(key) || null,
      cachePut: async (key, bytes) => {
        memoryCache.set(key, { bytes });
      },
      bumpMiss: async () => {
        missCount += 1;
        return missCount;
      },
      openaiSpeech: async ({ model, voice, input, instructions, timeoutMs }) => {
        const controller = new AbortController();
        response.on("close", () => controller.abort());
        const upstream = await fetch("https://api.openai.com/v1/audio/speech", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            voice,
            input,
            instructions,
            response_format: "mp3"
          }),
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeoutMs || 20000)])
        });
        if (!upstream.ok) {
          console.error("OpenAI TTS status:", upstream.status);
          throw new Error("OPENAI_TTS_FAILED");
        }
        return Buffer.from(await upstream.arrayBuffer());
      }
    }
  );

  if (result.status !== 200) {
    response.writeHead(result.status, { "Content-Type": "application/json" }).end(
      JSON.stringify({ ok: false, error: { code: result.error } })
    );
    return;
  }
  response.writeHead(200, {
    "Content-Type": "audio/mpeg",
    "Cache-Control": "no-store",
    "X-TTS-Cache": result.cache || "miss",
    "X-TTS-Id": result.id || "",
    "X-TTS-Version": result.version || ""
  }).end(result.audio);
}

async function retrieve(request, response) {
  const requestOrigin = request.headers.origin || "";
  if (request.method === "OPTIONS") {
    response.writeHead(200, {
      "Access-Control-Allow-Origin": requestOrigin || origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, authorization, apikey"
    }).end("ok");
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(405).end();
    return;
  }
  let raw = "";
  for await (const chunk of request) {
    raw += chunk;
    if (Buffer.byteLength(raw) > 4000) {
      response.writeHead(413).end();
      return;
    }
  }
  const result = handleSupportRag(
    { bodyText: raw },
    { catalog: ragCatalog, faqReplies: Faq.approvedSpeechMap() }
  );
  response.writeHead(result.status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": requestOrigin || origin
  }).end(JSON.stringify(result.body));
}

const server = http.createServer((request, response) => {
  if (!hostAllowed(request.headers.host)) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === "/api/support-tts") {
    synthesize(request, response).catch(() => {
      if (!response.destroyed && !response.headersSent) response.writeHead(502).end();
    });
    return;
  }
  if (request.url === "/api/support-rag") {
    retrieve(request, response).catch(() => {
      if (!response.destroyed && !response.headersSent) response.writeHead(502).end();
    });
    return;
  }
  const upstream = http.request({ hostname: host, port: staticPort, path: request.url,
    method: request.method }, (result) => {
    response.writeHead(result.statusCode, { ...result.headers, "Cache-Control": "no-store" });
    result.pipe(response);
  });
  upstream.on("error", () => response.writeHead(503).end());
  upstream.end();
});

server.listen(port, host, () => console.log(`${origin}/support-demo.html`));
server.on("close", () => assets.kill());
assets.on("exit", () => server.close());
process.on("SIGINT", () => process.exit(0));
process.on("SIGTERM", () => process.exit(0));
process.on("exit", () => assets.kill());
