"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const Faq = require("../../../../js/pages/support-demo-faq.js");
const catalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "support-tts", "faq-catalog.json"), "utf8")
);
const {
  MODEL,
  VOICE,
  handleSupportTts,
  lookupReply,
  speechText
} = require("../support-tts-handler.js");

function hashHex(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function deps(overrides) {
  const cache = new Map();
  let missCount = 0;
  let openaiCalls = 0;
  let lastInput = null;
  return Object.assign(
    {
      hashHex,
      inflight: new Map(),
      cacheGet: async (key) => cache.get(key) || null,
      cachePut: async (key, bytes) => {
        cache.set(key, { bytes });
      },
      bumpMiss: async () => {
        missCount += 1;
        return missCount;
      },
      openaiSpeech: async ({ input }) => {
        openaiCalls += 1;
        lastInput = input;
        return Buffer.from("fake-mp3-" + input.slice(0, 12));
      },
      stats: () => ({ openaiCalls, lastInput, missCount, cache })
    },
    overrides
  );
}

test("catalog speech text matches FAQ topics, including prices", () => {
  assert.equal(catalog.model, "gpt-4o-mini-tts");
  assert.equal(catalog.voice, "coral");
  const map = Faq.approvedSpeechMap();
  for (const [id, payload] of Object.entries(map)) {
    assert.equal(speechText(catalog.replies[id]), Faq.speechText(payload), id);
  }
  assert.match(speechText(catalog.replies.subscription), /NT\$149/);
  assert.match(speechText(catalog.replies.subscription), /NT\$1,399/);
  assert.match(speechText(catalog.replies["gift-shipping"]), /新臺幣 44 元/);
  assert.doesNotMatch(speechText(catalog.replies["gift-shipping"]), /NT\$60/);
});

test("unknown FAQ id and raw text are rejected without calling OpenAI", async () => {
  const d = deps();
  const unknown = await handleSupportTts(
    { catalog, bodyText: JSON.stringify({ id: "not-a-real-faq" }) },
    d
  );
  assert.equal(unknown.status, 400);
  assert.equal(unknown.error, "UNKNOWN_FAQ_ID");
  assert.equal(unknown.openaiCalled, false);
  assert.equal(d.stats().openaiCalls, 0);

  const rawText = await handleSupportTts(
    { catalog, bodyText: JSON.stringify({ text: "任意文字去叫 OpenAI" }) },
    d
  );
  assert.equal(rawText.status, 400);
  assert.equal(rawText.error, "TEXT_NOT_ALLOWED");
  assert.equal(d.stats().openaiCalls, 0);
  assert.equal(lookupReply(catalog, "not-a-real-faq"), null);
});

test("approved id synthesizes once then reuses cache", async () => {
  const d = deps();
  const first = await handleSupportTts(
    { catalog, bodyText: JSON.stringify({ id: "subscription" }) },
    d
  );
  assert.equal(first.status, 200);
  assert.equal(first.cache, "miss");
  assert.equal(first.openaiCalled, true);
  assert.match(d.stats().lastInput, /NT\$149/);
  assert.equal(d.stats().openaiCalls, 1);

  const second = await handleSupportTts(
    { catalog, bodyText: JSON.stringify({ id: "subscription" }) },
    d
  );
  assert.equal(second.status, 200);
  assert.equal(second.cache, "hit");
  assert.equal(second.openaiCalled, false);
  assert.equal(d.stats().openaiCalls, 1);
  assert.deepEqual(second.audio, first.audio);
});

test("gift-shipping speech keeps NT$44 separate from shop shipping", async () => {
  const d = deps();
  const result = await handleSupportTts(
    { catalog, bodyText: JSON.stringify({ id: "gift-shipping" }) },
    d
  );
  assert.equal(result.status, 200);
  assert.match(d.stats().lastInput, /新臺幣 44 元/);
  assert.doesNotMatch(d.stats().lastInput, /NT\$60/);
});
