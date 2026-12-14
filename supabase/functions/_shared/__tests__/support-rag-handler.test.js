"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const Faq = require("../../../../js/pages/support-demo-faq.js");
const catalog = JSON.parse(
  fs.readFileSync(path.join(__dirname, "..", "..", "support-rag", "knowledge-catalog.json"), "utf8")
);
const md = fs.readFileSync(path.join(__dirname, "..", "..", "..", "..", "docs", "claw-lucky-rag.md"), "utf8");
const { handleSupportRag, speechText } = require("../support-rag-handler.js");

function ask(query) {
  return handleSupportRag({ bodyText: JSON.stringify({ query }) }, { catalog, faqReplies: Faq.approvedSpeechMap() });
}

test("only the seven Sandbox-marked chunks are indexed", () => {
  assert.equal(catalog.chunks.length, 7);
  assert.deepEqual(
    catalog.chunks.map((chunk) => chunk.id),
    ["subscription", "wallpaper", "first-gift", "gift-shipping", "shop-shipping", "refund", "order"]
  );
  assert.match(md, /可用於 Sandbox/);
  assert.match(md, /維護與驗收/);
  assert.equal((md.match(/^## /gm) || []).length, 8);
  catalog.chunks.forEach((chunk) => {
    assert.match(md, new RegExp("## " + chunk.id + "｜"));
    assert.ok(chunk.aliases.length >= 3, chunk.id);
    assert.ok(chunk.sources.length >= 1, chunk.id);
  });
  assert.doesNotMatch(
    catalog.chunks.map((chunk) => chunk.title + chunk.paragraphs.join("")).join("\n"),
    /維護與驗收/
  );
});

test("RAG fees and policies match Sandbox FAQ amounts", () => {
  const byId = Object.fromEntries(catalog.chunks.map((chunk) => [chunk.id, chunk.paragraphs.join("\n")]));
  const faq = (id) => Faq.findTopic(id).answer.paragraphs.join("\n");

  assert.match(byId.subscription, /NT\$149/);
  assert.match(byId.subscription, /NT\$1,399/);
  assert.match(byId.subscription, /USD 5/);
  assert.match(byId.subscription, /USD 48/);
  assert.match(faq("subscription"), /NT\$149/);
  assert.match(faq("subscription"), /NT\$1,399/);

  assert.match(byId.wallpaper, /免費製作 3 次/);
  assert.match(byId.wallpaper, /每月可製作 10 次/);
  assert.match(byId.wallpaper, /製作成功才計入次數/);
  assert.match(faq("wallpaper"), /免費製作 3 次/);
  assert.match(faq("wallpaper"), /每月可製作 10 次/);

  assert.match(byId["first-gift"], /限領一次/);
  assert.match(faq("first-gift"), /只領一次/);

  assert.match(byId["gift-shipping"], /NT\$44/);
  assert.doesNotMatch(byId["gift-shipping"], /NT\$60/);
  assert.match(faq("gift-shipping"), /新臺幣 44 元/);
  assert.doesNotMatch(faq("gift-shipping"), /NT\$60/);

  assert.match(byId["shop-shipping"], /NT\$60/);
  assert.doesNotMatch(byId["shop-shipping"], /NT\$44/);
  assert.match(faq("shop-shipping"), /NT\$60/);

  assert.match(byId.refund, /取消自動續訂/);
  assert.match(byId.refund, /退款申請/);
  assert.match(faq("refund"), /取消自動續訂/);

  assert.match(byId.order, /我的訂單/);
  assert.match(faq("order"), /我的訂單/);
});

test("colloquial queries hit the expected source ids", () => {
  const monthly = ask("月費多少");
  assert.equal(monthly.status, 200);
  assert.equal(monthly.body.kind, "single");
  assert.deepEqual(monthly.body.hits.map((hit) => hit.id), ["subscription"]);
  assert.match(monthly.body.answer.paragraphs.join("\n"), /NT\$149/);
  assert.equal(monthly.body.speechId, null);

  const gift = ask("贈品運費多少");
  assert.equal(gift.body.kind, "single");
  assert.deepEqual(gift.body.hits.map((hit) => hit.id), ["gift-shipping"]);
  assert.match(gift.body.answer.paragraphs.join("\n"), /NT\$44/);
  assert.doesNotMatch(gift.body.answer.paragraphs.join("\n"), /NT\$60/);
  assert.equal(gift.body.speechId, null);

  const shop = ask("商城結帳運費");
  assert.deepEqual(shop.body.hits.map((hit) => hit.id), ["shop-shipping"]);
  assert.match(shop.body.answer.paragraphs.join("\n"), /NT\$60/);
});

test("bare shipping lists gift NT$44 and shop NT$60 without a speak id", () => {
  const both = ask("運費多少");
  assert.equal(both.body.kind, "split-shipping");
  assert.deepEqual(both.body.hits.map((hit) => hit.id), ["gift-shipping", "shop-shipping"]);
  const text = both.body.answer.paragraphs.join("\n");
  assert.match(both.body.answer.paragraphs[0], /^不一樣/);
  assert.match(text, /NT\$44/);
  assert.match(text, /NT\$60/);
  assert.equal(both.body.speechId, null);
});

test("shop vs first-gift shipping comparison returns both sources", () => {
  const compare = ask("我買東西跟首購禮 運費相同嗎");
  assert.equal(compare.status, 200);
  assert.equal(compare.body.kind, "split-shipping");
  assert.deepEqual(compare.body.hits.map((hit) => hit.id), ["gift-shipping", "shop-shipping"]);
  assert.equal(compare.body.answer.paragraphs[0], "不一樣。訂閱首購贈品運費是 NT$44，Lucky Shop 商城運費是 NT$60。");
  const text = compare.body.answer.paragraphs.join("\n");
  assert.match(text, /NT\$44/);
  assert.match(text, /NT\$60/);
  assert.equal(compare.body.speechId, null);

  const shopOnly = ask("買東西運費多少？");
  assert.equal(shopOnly.body.kind, "single");
  assert.deepEqual(shopOnly.body.hits.map((hit) => hit.id), ["shop-shipping"]);
  assert.match(shopOnly.body.answer.paragraphs.join("\n"), /NT\$60/);
  assert.doesNotMatch(shopOnly.body.answer.paragraphs.join("\n"), /NT\$44/);

  const giftOnly = ask("領首購禮運費多少？");
  assert.equal(giftOnly.body.kind, "single");
  assert.deepEqual(giftOnly.body.hits.map((hit) => hit.id), ["gift-shipping"]);
  assert.match(giftOnly.body.answer.paragraphs.join("\n"), /NT\$44/);
  assert.doesNotMatch(giftOnly.body.answer.paragraphs.join("\n"), /NT\$60/);
});

test("cancel vs refund stays split; shop returns go to human", () => {
  const cancel = ask("取消訂閱可以退嗎");
  assert.equal(cancel.body.kind, "single");
  assert.deepEqual(cancel.body.hits.map((hit) => hit.id), ["refund"]);
  const text = cancel.body.answer.paragraphs.join("\n");
  assert.match(text, /取消自動續訂/);
  assert.match(text, /退款申請/);
  assert.doesNotMatch(text, /立即退款成功/);
  assert.equal(cancel.body.speechId, null);

  const shopReturn = ask("商城退換貨怎麼辦");
  assert.equal(shopReturn.body.kind, "unknown");
  assert.match(shopReturn.body.answer.paragraphs.join("\n"), /轉人工客服/);
  assert.equal(shopReturn.body.speechId, null);
});

test("personal orders point to the login order page and do not ask for secrets", () => {
  const pack = ask("我的包裹寄了嗎");
  assert.equal(pack.body.kind, "single");
  assert.deepEqual(pack.body.hits.map((hit) => hit.id), ["order"]);
  assert.match(pack.body.answer.paragraphs.join("\n"), /我的訂單/);
  assert.match(pack.body.answer.paragraphs.join("\n"), /卡號/);
  assert.ok(pack.body.answer.links.some((link) => link.href === "./orders.html"));
});

test("unknown questions hand off to human support", () => {
  const miss = ask("今天天氣如何");
  assert.equal(miss.body.kind, "unknown");
  assert.match(miss.body.answer.paragraphs.join("\n"), /我目前沒有可確認的說明/);
  assert.match(miss.body.answer.paragraphs.join("\n"), /轉人工客服/);
  assert.equal(miss.body.speechId, null);
});

test("raw text bodies are rejected and query is required", () => {
  const raw = handleSupportRag(
    { bodyText: JSON.stringify({ text: "任意文字" }) },
    { catalog, faqReplies: {} }
  );
  assert.equal(raw.status, 400);
  assert.equal(raw.body.error.code, "TEXT_NOT_ALLOWED");

  const empty = handleSupportRag(
    { bodyText: JSON.stringify({ query: "  " }) },
    { catalog, faqReplies: {} }
  );
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, "INVALID_QUERY");
});

test("speechId is set only when the displayed copy matches an approved FAQ", () => {
  const faqAnswer = Faq.findTopic("subscription").answer;
  const exact = speechText(faqAnswer);
  assert.notEqual(speechText(ask("月費多少").body.answer), exact);

  const synthetic = handleSupportRag(
    { bodyText: JSON.stringify({ query: "月費多少" }) },
    {
      catalog,
      faqReplies: {
        subscription: ask("月費多少").body.answer
      }
    }
  );
  assert.equal(synthetic.body.speechId, "subscription");
});
