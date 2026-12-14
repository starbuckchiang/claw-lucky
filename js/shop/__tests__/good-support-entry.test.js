"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..", "..", "..");
const HTML = fs.readFileSync(path.join(ROOT, "good.html"), "utf8");
const CSS = fs.readFileSync(path.join(ROOT, "css", "shop", "good.css"), "utf8");
const JS = fs.readFileSync(path.join(ROOT, "js", "shop", "good.js"), "utf8");
const WIDGET = fs.readFileSync(path.join(ROOT, "js", "pages", "support-demo.js"), "utf8");
const HOME = fs.readFileSync(path.join(ROOT, "claw-lucky-home.html"), "utf8");
const INDEX = fs.readFileSync(path.join(ROOT, "index.html"), "utf8");

test("shop page copy uses 蛋頭先生 and drops the robot shopkeeper card", () => {
  assert.match(HTML, />\s*問蛋頭先生\s*</);
  assert.match(HTML, /id="askShopkeeperBtn"[\s\S]*data-open-egg-support/);
  assert.match(HTML, /<h2 class="good-section-title">蛋頭先生客服</);
  assert.match(HTML, /嗨，我是蛋頭先生！可以問我商城運費、首購贈品、訂閱方案或桌布額度。/);
  assert.match(HTML, /請登入後前往<a href="\.\/orders\.html">『我的訂單』<\/a>/);
  assert.doesNotMatch(HTML, /問店長/);
  assert.doesNotMatch(HTML, /Lucky 店長/);
  assert.doesNotMatch(HTML, /Robot 客服規劃/);
  assert.doesNotMatch(HTML, /店長準備中/);
});

test("shop footer stays; unlock step 3 says checkout is available", () => {
  assert.match(HTML, /Lucky Shop 目前為前端展示版。金流、物流、訂單系統將於下一階段串接。/);
  assert.match(HTML, /解鎖後可加入購物車並結帳下單。/);
  assert.doesNotMatch(HTML, /未來可串接金流與物流，完成下單與出貨。/);
});

test("desktop shop hero is capped so the poster does not fill a 100% zoom viewport", () => {
  assert.match(CSS, /\.good-hero-image\s*\{[\s\S]*?max-height:\s*min\(70vh,\s*600px\)/);
  assert.match(CSS, /@media \(min-width: 768px\)[\s\S]*?\.good-hero \{[\s\S]*?max-width:\s*480px/);
  assert.doesNotMatch(CSS, /min-height:\s*680px/);
  assert.doesNotMatch(CSS, /min-height:\s*640px/);
});

test("product thumbnails stay inside the card instead of native image size", () => {
  assert.match(CSS, /\.good-product-image \{[\s\S]*?height:\s*148px/);
  assert.match(CSS, /\.good-product-image img \{[\s\S]*?object-fit:\s*cover/);
});

test("intro card title is not the old 54px desktop billboard", () => {
  assert.match(CSS, /\.good-intro \.good-title\{[\s\S]*?font-size:24px/);
  assert.match(CSS, /@media \(min-width: 768px\)[\s\S]*?\.good-intro \.good-title \{[\s\S]*?font-size:\s*28px/);
  assert.doesNotMatch(CSS, /font-size:\s*54px/);
});

test("shop header keeps the checkout-agent brand and 我的訂單 link", () => {
  assert.match(HTML, /class="good-nav-back"/);
  assert.match(HTML, /href="\.\/claw-lucky-home\.html"/);
  assert.match(HTML, /good-logo-mark/);
  assert.match(HTML, /href="\.\/orders\.html">查看我的訂單</);
});

test("shop floating entry is the egg icon and opens the in-page panel", () => {
  assert.match(HTML, /id="eggLauncher"/);
  assert.match(HTML, /aria-label="開啟蛋頭先生客服"/);
  assert.match(HTML, /src="\.\/images\/support\/lucky-egg-preview\.jpg\?v=eggposter3"/);
  assert.match(HTML, /id="eggPanel"/);
  assert.match(HTML, /support-demo-faq\.js/);
  assert.match(HTML, /support-demo-tts-config\.js/);
  assert.match(HTML, /support-demo\.js/);
  assert.match(HTML, /css\/pages\/support-demo\.css/);
  assert.doesNotMatch(HTML, /good-floating-robot/);
  assert.doesNotMatch(HTML, />\s*🦎\s*</);
});

test("shop JS no longer alerts 店長準備中 and binds products without waiting on support", () => {
  assert.doesNotMatch(JS, /alert\(/);
  assert.doesNotMatch(JS, /Lucky 店長準備中/);
  assert.doesNotMatch(JS, /askShopkeeperBtn/);
  assert.doesNotMatch(JS, /good-floating-robot/);
  assert.match(JS, /bindEvents\(\);/);
  assert.match(WIDGET, /data-open-egg-support/);
  assert.match(WIDGET, /window\.SupportEgg/);
  assert.match(WIDGET, /open: openPanel/);
});

test("official homepage still does not link the standalone support demo", () => {
  assert.doesNotMatch(HOME, /support-demo\.html/);
  assert.doesNotMatch(INDEX, /support-demo\.html/);
});
