// 蛋頭先生 RAG. Production deploy:
// npx supabase functions deploy support-rag --project-ref umtqpstacjdwxcvcirbl --no-verify-jwt
// Sandbox (optional): --project-ref aqdjbssfczsmruntinne

import catalog from "./knowledge-catalog.ts";
import faqCatalog from "../support-tts/faq-catalog.ts";
import { handleSupportRag } from "../_shared/support-rag-handler.ts";

function runtimeProjectRef(): string {
  const url = Deno.env.get("SUPABASE_URL") || "";
  try {
    return new URL(url).hostname.split(".")[0] || "unknown";
  } catch (_err) {
    return "unknown";
  }
}

const PROJECT_REF = runtimeProjectRef();
const PRODUCTION_REF = "umtqpstacjdwxcvcirbl";

const DEFAULT_ORIGINS = [
  "http://127.0.0.1:8765",
  "http://127.0.0.1:8766",
  "http://localhost:5500",
  "http://localhost:5588",
  "http://localhost:8766",
  "https://starbuckchiang.github.io",
];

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

Deno.serve(async (req) => {
  if (PROJECT_REF !== PRODUCTION_REF && PROJECT_REF !== "aqdjbssfczsmruntinne") {
    console.error(JSON.stringify({ event: "support_rag_unexpected_project", project: PROJECT_REF }));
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

  try {
    const result = handleSupportRag(
      { bodyText: raw },
      {
        catalog,
        faqReplies: (faqCatalog as { replies: Record<string, unknown> }).replies,
      },
    );
    return json(result.status, result.body, origin);
  } catch (_err) {
    console.error(JSON.stringify({ event: "support_rag_error", project: PROJECT_REF }));
    return json(502, { ok: false, error: { code: "RAG_FAILED" } }, origin);
  }
});
