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
  assert.match(HTML, /src="\.\/images\/support\/lucky-egg-preview\.jpg"/);
  assert.match(JS, /const MODEL_SRC = "\.\/assets\/models\/lucky-egg\.glb"/);
  assert.match(JS, /const PREVIEW_SRC = "\.\/images\/support\/lucky-egg-preview\.jpg"/);
  assert.doesNotMatch(JS, /src\s*=\s*"\/assets\//);
  assert.match(JS, /點開後才載入|loadCharacter|modelAttempted/);
});

test("support-demo does not add AI, voice, payment, or new Supabase Functions", () => {
  assert.doesNotMatch(HTML, /supabase/i);
  assert.doesNotMatch(HTML, /openai|anthropic|speech|webkitSpeech|stripe|newebpay|paypal\.com\/sdk/i);
  assert.doesNotMatch(JS, /supabase|functions\/v1|openai|anthropic|webkitSpeech/i);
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

test("chat log keeps a readable min-height instead of collapsing to one line", () => {
  assert.match(CSS, /\.egg-log\s*\{[^}]*min-height:\s*220px/s);
  assert.match(CSS, /\.egg-stage\s*\{[^}]*max-height:\s*148px/s);
});

test("close button stays in the header row above the 3D stage", () => {
  assert.match(CSS, /\.egg-panel-head\s*\{[^}]*z-index:\s*5/s);
  assert.match(CSS, /\.egg-close\s*\{[^}]*z-index:\s*6/s);
  assert.match(CSS, /\.egg-model\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(HTML, />關閉<\/button>/);
});

test("open panel is pinned below the sticky site header with top/bottom", () => {
  assert.match(CSS, /\.egg-panel\s*\{[^}]*top:\s*max\(72px/s);
  assert.match(CSS, /\.egg-panel\s*\{[^}]*bottom:\s*max\(12px/s);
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
