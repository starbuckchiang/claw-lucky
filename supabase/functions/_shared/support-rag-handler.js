"use strict";
// Node/CJS copy of support-rag-handler.ts. Keep the two files in sync.

const CONTACT_EMAIL = "sabrina114114@gmail.com";
const CONTACT_PHONE = "0968-250-060";
const HUMAN =
  "我目前沒有可確認的說明，可以轉人工客服協助。可寫信到 " +
  CONTACT_EMAIL +
  "，或致電 " +
  CONTACT_PHONE +
  "。";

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

function normalize(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");
}

function wantsGift(q) {
  return (
    q.includes("贈品") ||
    q.includes("首購") ||
    q.includes("首购") ||
    q.includes("44") ||
    q.includes("中華郵政") ||
    q.includes("挂号小包") ||
    q.includes("掛號小包")
  );
}

function wantsShop(q) {
  return (
    q.includes("商城") ||
    q.includes("商品") ||
    q.includes("結帳") ||
    q.includes("结帐") ||
    q.includes("買東西") ||
    q.includes("买东西") ||
    q.includes("買商品") ||
    q.includes("买商品") ||
    q.includes("購物") ||
    q.includes("购物") ||
    q.includes("下單") ||
    q.includes("下单") ||
    q.includes("60") ||
    q.includes("lucky shop") ||
    q.includes("luckyshop")
  );
}

function isShippingQuery(q) {
  return q.includes("運費") || q.includes("運费") || q.includes("shipping");
}

function isShopReturnQuery(q) {
  return (
    (q.includes("商城") || q.includes("商品") || q.includes("退貨") || q.includes("退换") || q.includes("退換")) &&
    (q.includes("退") || q.includes("換貨") || q.includes("换货")) &&
    !q.includes("訂閱") &&
    !q.includes("方案")
  );
}

function isPersonalOrderQuery(q) {
  return (
    q.includes("我的訂單") ||
    q.includes("我的订单") ||
    q.includes("我的包裹") ||
    q.includes("物流單號") ||
    q.includes("物流单号") ||
    ((q.includes("包裹") || q.includes("訂單") || q.includes("订单")) &&
      (q.includes("寄了") || q.includes("出貨") || q.includes("出货") || q.includes("查")))
  );
}

function findChunk(catalog, id) {
  return (catalog.chunks || []).find(function (chunk) {
    return chunk.id === id;
  }) || null;
}

function scoreChunk(chunk, q) {
  let score = 0;
  if (q === normalize(chunk.id) || q === normalize(chunk.title)) score += 20;
  (chunk.aliases || []).forEach(function (alias) {
    const needle = normalize(alias);
    if (!needle) return;
    if (q === needle) score += 14;
    else if (q.includes(needle)) score += 8;
    else if (needle.length >= 2 && needle.includes(q) && q.length >= 2) score += 3;
  });
  (chunk.keywords || []).forEach(function (word) {
    const needle = normalize(word);
    if (!needle) return;
    if (q === needle) score += 8;
    else if (q.includes(needle)) score += 4;
  });
  if (chunk.id === "refund" && q.includes("取消") && (q.includes("退") || q.includes("退款"))) {
    score += 10;
  }
  if (chunk.id === "subscription" && q.includes("取消") && (q.includes("退") || q.includes("退款"))) {
    score -= 6;
  }
  return score;
}

function citeFor(chunks) {
  const ids = [];
  const pages = [];
  chunks.forEach(function (chunk) {
    if (chunk && chunk.id) ids.push(chunk.id);
    (chunk && chunk.sources ? chunk.sources : []).forEach(function (src) {
      if (src && pages.indexOf(src) === -1) pages.push(src);
    });
  });
  const parts = [];
  if (ids.length) parts.push("區塊 " + ids.join("、"));
  if (pages.length) parts.push(pages.map(function (src) { return "./" + src.replace(/^\.\//, ""); }).join("、"));
  return parts.join(" · ");
}

function payloadFromChunk(chunk) {
  return {
    title: chunk.title,
    paragraphs: chunk.paragraphs.slice(),
    links: (chunk.links || []).slice(),
    source: (chunk.sources || []).join("、"),
    cite: citeFor([chunk])
  };
}

function unknownPayload() {
  return {
    title: "轉人工客服",
    paragraphs: [
      "我目前沒有可確認的說明，可以轉人工客服協助。",
      "可寫信到 " + CONTACT_EMAIL + "，或致電 " + CONTACT_PHONE + "。"
    ],
    links: [
      { href: "./subscription.html", label: "訂閱方案" },
      { href: "./orders.html", label: "查看我的訂單" }
    ],
    source: null,
    cite: null
  };
}

function shopReturnPayload() {
  return {
    title: "商城退換貨",
    paragraphs: [
      "目前沒有可確認的商城退換貨正式文案，這裡不猜測規則。",
      HUMAN
    ],
    links: [
      { href: "./orders.html", label: "查看我的訂單" },
      { href: "./terms.html", label: "服務條款" }
    ],
    source: null,
    cite: null
  };
}

function splitShippingPayload(gift, shop) {
  return {
    title: "運費要分成兩種來看",
    paragraphs: [
      "不一樣。訂閱首購贈品運費是 NT$44，Lucky Shop 商城運費是 NT$60。",
      "訂閱首購贈品運費：NT$44，另外付款，只寄台灣。",
      "Lucky Shop 商城運費：NT$60，與商品一起結帳。",
      gift.paragraphs[1] ? "贈品細節：" + gift.paragraphs[1] : "",
      shop.paragraphs[1] ? "商城細節：" + shop.paragraphs[1] : ""
    ].filter(Boolean),
    links: (gift.links || []).concat(shop.links || []),
    source: [gift.sources.join("、"), shop.sources.join("、")].join("、"),
    cite: citeFor([gift, shop])
  };
}

function speechIdFor(payload, faqReplies) {
  if (!payload || !faqReplies) return null;
  const text = speechText(payload);
  let matched = null;
  Object.keys(faqReplies).forEach(function (id) {
    if (speechText(faqReplies[id]) === text) matched = id;
  });
  return matched;
}

function hitsFrom(chunks, scores) {
  return chunks.map(function (chunk) {
    return {
      id: chunk.id,
      score: scores[chunk.id] || 0,
      sources: chunk.sources || []
    };
  });
}

function handleSupportRag(request, extras) {
  const started = Date.now();
  const catalog = (extras && extras.catalog) || { chunks: [] };
  const faqReplies = (extras && extras.faqReplies) || {};
  let parsed;
  try {
    parsed = JSON.parse(request.bodyText || "");
  } catch (_err) {
    return { status: 400, body: { ok: false, error: { code: "INVALID_JSON" } } };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { status: 400, body: { ok: false, error: { code: "INVALID_JSON" } } };
  }
  if (Object.prototype.hasOwnProperty.call(parsed, "text")) {
    return { status: 400, body: { ok: false, error: { code: "TEXT_NOT_ALLOWED" } } };
  }
  const query = String(parsed.query || "").trim();
  if (!query || query.length > 200) {
    return { status: 400, body: { ok: false, error: { code: "INVALID_QUERY" } } };
  }

  const q = normalize(query);
  const gift = findChunk(catalog, "gift-shipping");
  const shop = findChunk(catalog, "shop-shipping");
  const order = findChunk(catalog, "order");
  const refund = findChunk(catalog, "refund");

  function done(kind, chunks, answer) {
    const unique = [];
    const seen = {};
    (chunks || []).forEach(function (chunk) {
      if (chunk && chunk.id && !seen[chunk.id]) {
        seen[chunk.id] = true;
        unique.push(chunk);
      }
    });
    const scores = {};
    unique.forEach(function (chunk) {
      scores[chunk.id] = scoreChunk(chunk, q);
    });
    const payload = answer;
    const speechId = speechIdFor(payload, faqReplies);
    return {
      status: 200,
      body: {
        ok: true,
        kind: kind,
        query: query,
        hits: hitsFrom(unique, scores),
        answer: payload,
        speechId: speechId,
        latencyMs: Date.now() - started
      }
    };
  }

  if (isShopReturnQuery(q) && (q.includes("退貨") || q.includes("退換") || q.includes("換貨"))) {
    return done("unknown", [], shopReturnPayload());
  }

  if (isPersonalOrderQuery(q) && order) {
    return done("single", [order], payloadFromChunk(order));
  }

  if (isShippingQuery(q) && gift && shop) {
    const giftHit = wantsGift(q);
    const shopHit = wantsShop(q);
    if (giftHit && !shopHit) return done("single", [gift], payloadFromChunk(gift));
    if (shopHit && !giftHit) return done("single", [shop], payloadFromChunk(shop));
    return done("split-shipping", [gift, shop], splitShippingPayload(gift, shop));
  }

  if (q.includes("取消") && (q.includes("退") || q.includes("退款")) && refund) {
    return done("single", [refund], payloadFromChunk(refund));
  }

  const ranked = (catalog.chunks || [])
    .map(function (chunk) {
      return { chunk: chunk, score: scoreChunk(chunk, q) };
    })
    .filter(function (row) {
      return row.score > 0;
    })
    .sort(function (a, b) {
      return b.score - a.score;
    });

  if (!ranked.length || ranked[0].score < 4) {
    return done("unknown", [], unknownPayload());
  }

  const best = ranked[0];
  const tied = ranked.filter(function (row) {
    return row.score === best.score && row.chunk.id !== best.chunk.id;
  });
  if (tied.length) {
    return done("unknown", [best.chunk].concat(tied.map(function (row) { return row.chunk; })), unknownPayload());
  }

  return done("single", [best.chunk], payloadFromChunk(best.chunk));
}

module.exports = {
  CONTACT_EMAIL,
  CONTACT_PHONE,
  HUMAN,
  speechText,
  handleSupportRag
};
