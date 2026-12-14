// 蛋頭先生 FAQ TTS. Production deploy:
// npx supabase functions deploy support-tts --project-ref umtqpstacjdwxcvcirbl --no-verify-jwt
// Sandbox (optional): --project-ref aqdjbssfczsmruntinne

import catalog from "./faq-catalog.ts";
import { createServiceClient } from "../_shared/supabase-clients.ts";

const MODEL = "gpt-4o-mini-tts";
const VOICE = "coral";
const INSTRUCTIONS =
  "以自然的台灣華語、親切俏皮的客服語氣朗讀，清楚念出價錢和單位，維持原文意思。";
const DAILY_MISS_LIMIT = 40;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/;
const BUCKET = "support-tts-cache";
const PRODUCTION_REF = "umtqpstacjdwxcvcirbl";

function runtimeProjectRef(): string {
  const url = Deno.env.get("SUPABASE_URL") || "";
  try {
    return new URL(url).hostname.split(".")[0] || "unknown";
  } catch (_err) {
    return "unknown";
  }
}

const PROJECT_REF = runtimeProjectRef();

const DEFAULT_ORIGINS = [
  "http://127.0.0.1:8765",
  "http://127.0.0.1:8766",
  "http://localhost:5500",
  "http://localhost:5588",
  "http://localhost:8766",
  "https://starbuckchiang.github.io",
];

const inflight = new Map<string, Promise<SynthResult>>();
let bucketReady: Promise<void> | null = null;

type CatalogReply = {
  title?: string;
  paragraphs?: string[];
  links?: Array<{ label?: string }>;
};

type SynthResult = {
  status: number;
  audio?: Uint8Array;
  cache?: string;
  id?: string;
  version?: string;
  error?: string;
};

function extraOrigins(): string[] {
  return (Deno.env.get("ALLOWED_ORIGIN_EXTRA") || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);
}

function originAllowed(origin: string | null): boolean {
  if (!origin) return true;
  if (DEFAULT_ORIGINS.includes(origin) || extraOrigins().includes(origin)) return true;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:") return false;
    const host = url.hostname;
    return (
      host.endsWith(".trycloudflare.com") ||
      host.endsWith(".loca.lt") ||
      host.endsWith(".app.lhr.life") ||
      host.endsWith(".serveousercontent.com")
    );
  } catch (_err) {
    return false;
  }
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = {
    "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
  if (origin && originAllowed(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  } else if (!origin) {
    headers["Access-Control-Allow-Origin"] = DEFAULT_ORIGINS[0];
  }
  return headers;
}

function json(status: number, body: unknown, origin: string | null): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(origin), "Content-Type": "application/json" },
  });
}

function speechText(payload: CatalogReply | null | undefined): string {
  const parts: string[] = [];
  if (payload?.title) parts.push(String(payload.title));
  (payload?.paragraphs || []).forEach((text) => parts.push(String(text)));
  (payload?.links || []).forEach((link) => {
    if (link?.label) parts.push(String(link.label));
  });
  return parts
    .map((part) => String(part).replace(/[。．.]+$/g, "").trim())
    .filter(Boolean)
    .join("。");
}

function lookupReply(id: unknown): CatalogReply | null {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return null;
  const replies = (catalog as { replies: Record<string, CatalogReply> }).replies;
  return Object.prototype.hasOwnProperty.call(replies, id) ? replies[id] : null;
}

async function hashHex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

function cachePath(id: string, version: string): string {
  return `${id}/${version}/${MODEL}/${VOICE}.mp3`;
}

async function ensureBucket(service: ReturnType<typeof createServiceClient>) {
  if (!bucketReady) {
    bucketReady = (async () => {
      const { data } = await service.storage.listBuckets();
      if ((data || []).some((bucket) => bucket.name === BUCKET)) return;
      const { error } = await service.storage.createBucket(BUCKET, {
        public: false,
        fileSizeLimit: "2MB",
      });
      if (error && !/already exists/i.test(error.message || "")) {
        throw error;
      }
    })();
  }
  await bucketReady;
}

async function cacheGet(
  service: ReturnType<typeof createServiceClient>,
  path: string,
): Promise<Uint8Array | null> {
  const { data, error } = await service.storage.from(BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function cachePut(
  service: ReturnType<typeof createServiceClient>,
  path: string,
  bytes: Uint8Array,
) {
  const { error } = await service.storage.from(BUCKET).upload(path, bytes, {
    contentType: "audio/mpeg",
    upsert: true,
  });
  if (error) throw error;
}

async function bumpMiss(service: ReturnType<typeof createServiceClient>): Promise<number> {
  const day = new Date().toISOString().slice(0, 10);
  const path = `quota/${day}.json`;
  let count = 0;
  const { data } = await service.storage.from(BUCKET).download(path);
  if (data) {
    try {
      const parsed = JSON.parse(await data.text());
      count = Number(parsed.missCount) || 0;
    } catch (_err) {
      count = 0;
    }
  }
  count += 1;
  await service.storage.from(BUCKET).upload(
    path,
    new TextEncoder().encode(JSON.stringify({ missCount: count })),
    { contentType: "application/json", upsert: true },
  );
  return count;
}

async function openaiSpeech(text: string, signal: AbortSignal): Promise<Uint8Array> {
  const apiKey = Deno.env.get("OPENAI_API_KEY");
  if (!apiKey) throw new Error("OPENAI_API_KEY is not configured");
  const upstream = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: MODEL,
      voice: VOICE,
      input: text,
      instructions: INSTRUCTIONS,
      response_format: "mp3",
    }),
    signal,
  });
  if (!upstream.ok) {
    console.error(JSON.stringify({ event: "openai_tts_status", status: upstream.status }));
    throw new Error("OPENAI_TTS_FAILED");
  }
  return new Uint8Array(await upstream.arrayBuffer());
}

Deno.serve(async (req) => {
  if (PROJECT_REF !== PRODUCTION_REF && PROJECT_REF !== "aqdjbssfczsmruntinne") {
    console.error(JSON.stringify({ event: "support_tts_unexpected_project", project: PROJECT_REF }));
  }
  if (!Deno.env.get("OPENAI_API_KEY")) {
    console.error(JSON.stringify({ event: "support_tts_missing_openai_key", project: PROJECT_REF }));
  }
  const origin = req.headers.get("Origin");
  if (req.method === "OPTIONS") {
    return new Response("ok", { status: 200, headers: corsHeaders(origin) });
  }
  if (origin && !originAllowed(origin)) {
    return json(403, { ok: false, error: { code: "ORIGIN_DENIED" } }, origin);
  }
  if (req.method !== "POST") {
    return json(405, { ok: false, error: { code: "METHOD_NOT_ALLOWED" } }, origin);
  }

  let raw = "";
  try {
    raw = await req.text();
  } catch (_err) {
    return json(400, { ok: false, error: { code: "INVALID_JSON" } }, origin);
  }
  if (raw.length > 4000) {
    return json(413, { ok: false, error: { code: "PAYLOAD_TOO_LARGE" } }, origin);
  }

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw);
  } catch (_err) {
    return json(400, { ok: false, error: { code: "INVALID_JSON" } }, origin);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return json(400, { ok: false, error: { code: "INVALID_JSON" } }, origin);
  }
  if (Object.prototype.hasOwnProperty.call(parsed, "text")) {
    return json(400, { ok: false, error: { code: "TEXT_NOT_ALLOWED" } }, origin);
  }

  const reply = lookupReply(parsed.id);
  if (!reply) {
    return json(400, { ok: false, error: { code: "UNKNOWN_FAQ_ID" } }, origin);
  }

  const text = speechText(reply);
  const version = (await hashHex(`${MODEL}\0${VOICE}\0${text}`)).slice(0, 16);
  const id = String(parsed.id);
  const path = cachePath(id, version);
  const controller = new AbortController();
  req.signal.addEventListener("abort", () => controller.abort());

  try {
    const service = createServiceClient();
    await ensureBucket(service);
    const cached = await cacheGet(service, path);
    if (cached) {
      return new Response(cached, {
        status: 200,
        headers: {
          ...corsHeaders(origin),
          "Content-Type": "audio/mpeg",
          "Cache-Control": "no-store",
          "X-TTS-Cache": "hit",
          "X-TTS-Id": id,
          "X-TTS-Version": version,
        },
      });
    }

    if (!inflight.has(path)) {
      inflight.set(
        path,
        (async () => {
          const missCount = await bumpMiss(service);
          if (missCount > DAILY_MISS_LIMIT) {
            return { status: 429, error: "TTS_QUOTA" };
          }
          const timeout = AbortSignal.timeout(20000);
          const audio = await openaiSpeech(
            text,
            AbortSignal.any([controller.signal, timeout]),
          );
          await cachePut(service, path, audio);
          return { status: 200, audio, cache: "miss", id, version };
        })().finally(() => {
          inflight.delete(path);
        }),
      );
    }
    const result = await inflight.get(path);
    if (!result || result.status !== 200 || !result.audio) {
      const code = result?.error || "TTS_FAILED";
      const status = result?.status || 502;
      return json(status, { ok: false, error: { code } }, origin);
    }
    return new Response(result.audio, {
      status: 200,
      headers: {
        ...corsHeaders(origin),
        "Content-Type": "audio/mpeg",
        "Cache-Control": "no-store",
        "X-TTS-Cache": result.cache || "miss",
        "X-TTS-Id": id,
        "X-TTS-Version": version,
      },
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "AbortError" || name === "TimeoutError") {
      return json(504, { ok: false, error: { code: "TTS_TIMEOUT" } }, origin);
    }
    console.error(JSON.stringify({ event: "support_tts_error", project: PROJECT_REF }));
    return json(502, { ok: false, error: { code: "TTS_FAILED" } }, origin);
  }
});
