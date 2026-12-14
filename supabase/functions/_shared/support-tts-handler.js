"use strict";

const MODEL = "gpt-4o-mini-tts";
const VOICE = "coral";
const INSTRUCTIONS =
  "以自然的台灣華語、親切俏皮的客服語氣朗讀，清楚念出價錢和單位，維持原文意思。";
const DAILY_MISS_LIMIT = 40;
const ID_PATTERN = /^[a-z0-9-]{1,64}$/;

function speechText(payload) {
  const parts = [];
  if (payload && payload.title) parts.push(String(payload.title));
  ((payload && payload.paragraphs) || []).forEach(function (text) {
    parts.push(String(text));
  });
  ((payload && payload.links) || []).forEach(function (link) {
    if (link && link.label) parts.push(String(link.label));
  });
  return parts
    .map(function (part) {
      return String(part).replace(/[。．.]+$/g, "").trim();
    })
    .filter(Boolean)
    .join("。");
}

function lookupReply(catalog, id) {
  if (!ID_PATTERN.test(String(id || ""))) return null;
  const replies = catalog && catalog.replies ? catalog.replies : {};
  if (!Object.prototype.hasOwnProperty.call(replies, id)) return null;
  return replies[id];
}

function cacheKey(id, version) {
  const model = MODEL;
  const voice = VOICE;
  return [id, version, model, voice].join("/");
}

function copyVersion(hashHex, text) {
  return hashHex(MODEL + "\0" + VOICE + "\0" + text).slice(0, 16);
}

function parseBody(raw) {
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (_err) {
    return { error: "INVALID_JSON" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { error: "INVALID_JSON" };
  }
  if (Object.prototype.hasOwnProperty.call(parsed, "text")) {
    return { error: "TEXT_NOT_ALLOWED" };
  }
  const id = parsed.id;
  if (typeof id !== "string") return { error: "UNKNOWN_FAQ_ID" };
  return { id };
}

async function handleSupportTts(input, deps) {
  const parsed = parseBody(input.bodyText || "");
  if (parsed.error === "INVALID_JSON") {
    return { status: 400, error: "INVALID_JSON", openaiCalled: false };
  }
  if (parsed.error === "TEXT_NOT_ALLOWED") {
    return { status: 400, error: "TEXT_NOT_ALLOWED", openaiCalled: false };
  }
  const reply = lookupReply(input.catalog, parsed.id);
  if (!reply) {
    return { status: 400, error: "UNKNOWN_FAQ_ID", openaiCalled: false };
  }
  const text = speechText(reply);
  const version = copyVersion(deps.hashHex, text);
  const key = cacheKey(parsed.id, version);

  const cached = await deps.cacheGet(key);
  if (cached && cached.bytes) {
    return {
      status: 200,
      audio: cached.bytes,
      cache: "hit",
      id: parsed.id,
      version,
      openaiCalled: false
    };
  }

  if (deps.inflight.has(key)) {
    const shared = await deps.inflight.get(key);
    return Object.assign({ cache: "coalesced" }, shared);
  }

  const work = (async function () {
    const missCount = await deps.bumpMiss();
    if (missCount > DAILY_MISS_LIMIT) {
      return { status: 429, error: "TTS_QUOTA", openaiCalled: false };
    }
    try {
      const audio = await deps.openaiSpeech({
        model: MODEL,
        voice: VOICE,
        input: text,
        instructions: INSTRUCTIONS,
        timeoutMs: 20000
      });
      await deps.cachePut(key, audio);
      return {
        status: 200,
        audio,
        cache: "miss",
        id: parsed.id,
        version,
        openaiCalled: true
      };
    } catch (_err) {
      return { status: 502, error: "TTS_FAILED", openaiCalled: true };
    }
  })();

  deps.inflight.set(key, work);
  try {
    return await work;
  } finally {
    deps.inflight.delete(key);
  }
}

module.exports = {
  MODEL,
  VOICE,
  INSTRUCTIONS,
  DAILY_MISS_LIMIT,
  speechText,
  lookupReply,
  cacheKey,
  copyVersion,
  parseBody,
  handleSupportTts
};
