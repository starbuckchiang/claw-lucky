"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "support-demo.html"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "css", "pages", "support-demo.css"), "utf8");
const HOME = fs.readFileSync(path.join(ROOT, "claw-lucky-home.html"), "utf8");
const INDEX = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");
const JS = fs.readFileSync(path.join(ROOT, "js", "pages", "support-demo.js"), "utf8");
const Faq = require("../pages/support-demo-faq.js");

test("support-demo is a standalone page and is not linked from the official homepage", () => {
  assert.match(HTML, /蛋頭先生客服/);
  assert.match(HTML, /獨立/);
  assert.doesNotMatch(HOME, /support-demo\.html/);
  assert.doesNotMatch(INDEX, /support-demo\.html/);
});

test("support-demo loads the GLB and preview with relative paths", () => {
  assert.match(HTML, /src="\.\/images\/support\/lucky-egg-preview\.jpg(?:\?[^"]*)?"/);
  assert.match(HTML, /id="eggStage"[\s\S]*class="egg-stage-poster"/);
  assert.match(JS, /const MODEL_SRC = "\.\/assets\/models\/lucky-egg\.glb"/);
  assert.match(JS, /const PREVIEW_SRC = "\.\/images\/support\/lucky-egg-preview\.jpg/);
  assert.doesNotMatch(JS, /src\s*=\s*"\/assets\//);
  assert.match(JS, /點開後才載入|loadCharacter|modelAttempted/);
  assert.match(JS, /egg-stage-poster/);
  assert.match(JS, /is-pending/);
  assert.match(JS, /setAttribute\("loading", "eager"\)/);
  assert.match(JS, /if \(viewer !== mounted\) return;/);
  assert.doesNotMatch(JS, /reveal/);
  assert.doesNotMatch(JS, /dismissPoster/);
  assert.match(CSS, /\.egg-stage-poster/);
  assert.match(CSS, /\.egg-model\.is-pending/);
});

test("support-demo does not embed OpenAI keys or production config.js", () => {
  assert.doesNotMatch(HTML, /openai|anthropic|webkitSpeech|stripe|newebpay|paypal\.com\/sdk/i);
  assert.doesNotMatch(HTML, /src=["']\.\/config\.js["']/);
  assert.doesNotMatch(JS, /OPENAI_API_KEY|sk-/);
  assert.doesNotMatch(JS, /umtqpstacjdwxcvcirbl/);
  assert.match(HTML, /support-demo-tts-config\.js/);
});

test("FAQ replies send approved speech ids to TTS, never raw text", () => {
  const ttsCfg = fs.readFileSync(path.join(ROOT, "js", "pages", "support-demo-tts-config.js"), "utf8");
  assert.match(JS, /JSON\.stringify\(\{ id: speechId \}\)/);
  assert.match(ttsCfg, /umtqpstacjdwxcvcirbl/);
  assert.doesNotMatch(ttsCfg, /aqdjbssfczsmruntinne/);
  assert.match(JS, /SupportDemoTts/);
  assert.match(JS, /朗讀/);
  assert.match(JS, /stopSpeak/);
  assert.match(JS, /closePanel[\s\S]*stopSpeak/s);
  assert.match(JS, /AI 合成語音/);
  assert.match(CSS, /\.egg-speak/);
  assert.doesNotMatch(HTML, /speechSynthesis|webkitSpeech/i);
  assert.equal(typeof Faq.getApprovedSpeech("subscription"), "object");
  assert.equal(Faq.getApprovedSpeech("not-real"), null);
});

test("typed questions call Sandbox RAG; chips stay on local FAQ", () => {
  assert.match(JS, /JSON\.stringify\(\{ query: query \}\)/);
  assert.match(JS, /support-rag|ragUrl/);
  assert.match(JS, /askRag/);
  assert.match(JS, /options && options.forceId/);
  assert.match(JS, /approvedSpeechId/);
  assert.match(HTML, /support-rag/);
  assert.match(CSS, /\.egg-msg-cite/);
  const ttsIndex = fs.readFileSync(
    path.join(ROOT, "supabase", "functions", "support-tts", "index.ts"),
    "utf8"
  );
  const ragIndex = fs.readFileSync(
    path.join(ROOT, "supabase", "functions", "support-rag", "index.ts"),
    "utf8"
  );
  assert.match(ttsIndex, /serveousercontent\.com/);
  assert.match(ragIndex, /serveousercontent\.com/);
  assert.match(ttsIndex, /starbuckchiang\.github\.io/);
  assert.match(ragIndex, /starbuckchiang\.github\.io/);
  assert.match(ttsIndex, /SUPABASE_URL/);
  assert.match(ragIndex, /SUPABASE_URL/);
  assert.doesNotMatch(ttsIndex, /const PROJECT_REF = "aqdjbssfczsmruntinne"/);
  assert.doesNotMatch(ragIndex, /const PROJECT_REF = "aqdjbssfczsmruntinne"/);
  assert.match(JS, /ragFallback/);
  assert.match(JS, /catch[\s\S]*replyLocal[\s\S]*split-shipping[\s\S]*renderLocalResult/s);
});

test("FAQ answers keep gift shipping and shop shipping separate", () => {
  const gift = Faq.match("首購贈品運費");
  const shop = Faq.match("商城運費");
  const both = Faq.match("運費");

  assert.equal(gift.kind, "single");
  assert.equal(gift.topics[0].id, "gift-shipping");
  assert.match(gift.topics[0].answer.paragraphs.join("\n"), /新臺幣 44 元/);
  assert.doesNotMatch(gift.topics[0].answer.paragraphs.join("\n"), /NT\$60/);

  assert.equal(shop.kind, "single");
  assert.equal(shop.topics[0].id, "shop-shipping");
  assert.match(shop.topics[0].answer.paragraphs.join("\n"), /NT\$60/);
  assert.doesNotMatch(shop.topics[0].answer.paragraphs.join("\n"), /新臺幣 44 元/);

  assert.equal(both.kind, "split-shipping");
  assert.deepEqual(both.topics.map((topic) => topic.id), ["gift-shipping", "shop-shipping"]);

  const compare = Faq.match("我買東西跟首購禮 運費相同嗎");
  assert.equal(compare.kind, "split-shipping");
  assert.deepEqual(compare.topics.map((topic) => topic.id), ["gift-shipping", "shop-shipping"]);
  assert.match(Faq.SPLIT_SHIPPING_INTRO.paragraphs[0], /^不一樣/);

  const shopTalk = Faq.match("買東西運費多少？");
  assert.equal(shopTalk.kind, "single");
  assert.equal(shopTalk.topics[0].id, "shop-shipping");
  assert.match(shopTalk.topics[0].answer.paragraphs.join("\n"), /NT\$60/);
  assert.doesNotMatch(shopTalk.topics[0].answer.paragraphs.join("\n"), /新臺幣 44 元/);

  const giftTalk = Faq.match("領首購禮運費多少？");
  assert.equal(giftTalk.kind, "single");
  assert.equal(giftTalk.topics[0].id, "gift-shipping");
  assert.match(giftTalk.topics[0].answer.paragraphs.join("\n"), /新臺幣 44 元/);
  assert.doesNotMatch(giftTalk.topics[0].answer.paragraphs.join("\n"), /NT\$60/);
});

test("FAQ copy matches official subscription and order pages", () => {
  const wallpaper = Faq.findTopic("wallpaper").answer.paragraphs.join("\n");
  assert.match(wallpaper, /每月可製作 10 次/);
  assert.match(wallpaper, /免費製作 3 次/);
  assert.match(wallpaper, /製作失敗不扣次數/);

  const sub = Faq.findTopic("subscription").answer.paragraphs.join("\n");
  assert.match(sub, /NT\$149/);
  assert.match(sub, /NT\$1,399/);
  assert.match(sub, /USD 5/);
  assert.match(sub, /USD 48/);

  const order = Faq.findTopic("order");
  assert.equal(order.answer.links[0].href, "./orders.html");
  assert.match(order.answer.links[0].label, /我的訂單/);
});

test("chat log is the only vertical scroller in a column flex panel", () => {
  assert.match(CSS, /\.egg-panel\s*\{[^}]*flex-direction:\s*column/s);
  assert.match(CSS, /\.egg-log\s*\{[^}]*flex:\s*1 1 auto/s);
  assert.match(CSS, /\.egg-log\s*\{[^}]*min-height:\s*0/s);
  assert.match(CSS, /\.egg-log\s*\{[^}]*overflow-y:\s*auto/s);
  assert.match(CSS, /\.egg-stage\s*\{[^}]*flex:\s*0 0/s);
  assert.match(CSS, /100dvh/);
  assert.match(CSS, /max-height:\s*640px[\s\S]*flex-wrap:\s*nowrap/s);
});

test("close control is an in-flow × beside the title, not under the 3D canvas", () => {
  assert.match(HTML, /aria-label="關閉客服"/);
  assert.match(HTML, />×<\/button>/);
  assert.match(HTML, /id="eggPanelTitle">蛋頭先生客服</);
  assert.match(CSS, /\.egg-panel-head\s*\{[^}]*z-index:\s*2/s);
  assert.match(CSS, /\.egg-close\s*\{[^}]*z-index:\s*3/s);
  assert.match(CSS, /\.egg-model\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(JS, /visualViewport/);
  assert.match(JS, /launcher\.focus/);
});

test("open panel stays inside 100dvh and below the sticky site header", () => {
  assert.match(CSS, /\.egg-panel\s*\{[^}]*top:\s*max\(64px/s);
  assert.match(CSS, /\.egg-panel\s*\{[^}]*max-height:\s*calc\(100dvh/s);
  assert.match(CSS, /body\.egg-support-open \.site-header\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(HTML, /id="eggClose"/);
});

test("FAQ does not invent shop return policy or unknown answers", () => {
  const unknown = Faq.match("今天天氣如何");
  assert.equal(unknown.kind, "unknown");
  assert.match(unknown.answer.paragraphs.join("\n"), /不會猜/);

  const shopReturn = Faq.match("商城退換貨怎麼辦");
  assert.equal(shopReturn.kind, "unknown");
  assert.match(shopReturn.answer.paragraphs.join("\n"), /沒有可核對的商城退換貨正式文案/);
});
