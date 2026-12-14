(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.SupportDemoFaq = api;
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const CONTACT_EMAIL = "sabrina114114@gmail.com";
  const CONTACT_PHONE = "0968-250-060";

  const TOPICS = [
    {
      id: "subscription",
      label: "訂閱方案",
      keywords: ["訂閱", "方案", "月繳", "年繳", "月訂", "年訂", "多少錢", "價格", "費用", "自動續訂", "paypal", "信用卡", "藍新"],
      answer: {
        title: "訂閱方案",
        paragraphs: [
          "台灣與海外使用不同付款方式與幣別。選一邊之後，只會看到該地區的月繳與年繳。兩邊都是自動續訂，取消後仍可使用至已付款週期結束。",
          "台灣：信用卡、新台幣。月繳 NT$149，年繳 NT$1,399。",
          "海外：PayPal、美元。月繳 USD 5，年繳 USD 48。",
          "台灣與海外的月繳、年繳，會員權益相同。本站確認付款完成後才啟用，可使用至該期已付款期間結束。",
          "首頁說明：付款流程由藍新金流或 PayPal 處理，並由本站伺服器驗證付款完成後，方案才正式生效。"
        ],
        links: [
          { href: "./subscription.html", label: "查看訂閱方案" },
          { href: "./terms.html", label: "服務條款" }
        ],
        source: "subscription.html、claw-lucky-home.html"
      }
    },
    {
      id: "wallpaper",
      label: "桌布額度",
      keywords: ["桌布", "額度", "次數", "每月", "免費", "製作", "wallpaper", "quota"],
      answer: {
        title: "桌布額度",
        paragraphs: [
          "付費期間每月可製作 10 次個人化幸運桌布，以台北時間的日曆月計算。",
          "月繳與年繳都是每月 10 次。年繳不會一次發給整年的次數。",
          "製作成功才計入次數。製作失敗不扣次數。",
          "未付款時，自第一次使用起 30 天內可免費製作 3 次。這 3 次用完，或 30 天結束後，免費次數不會再補。"
        ],
        links: [
          { href: "./subscription.html", label: "訂閱方案（含額度說明）" },
          { href: "./wallpaper.html", label: "幸運桌布" }
        ],
        source: "subscription.html、member_flow.html"
      }
    },
    {
      id: "first-gift",
      label: "首購贈品",
      keywords: ["首購", "贈品", "實體贈品", "第一次付款", "放棄贈品"],
      answer: {
        title: "首購實體贈品",
        paragraphs: [
          "第一次付款成功可領一件實體贈品，同一帳號只領一次。",
          "可以放棄這份贈品。放棄後不會補發，之後重新訂閱也不會再領。",
          "只寄台灣地區，寄送方式是中華郵政普通掛號小包。",
          "贈品運費與商城運費不同，需要另外付款。若要看運費金額，請選「首購贈品運費」。"
        ],
        links: [{ href: "./subscription.html", label: "訂閱方案（含贈品說明）" }],
        source: "subscription.html"
      }
    },
    {
      id: "gift-shipping",
      label: "首購贈品運費",
      keywords: ["贈品運費", "首購運費", "44", "掛號小包", "中華郵政"],
      answer: {
        title: "首購贈品運費（不是商城運費）",
        paragraphs: [
          "這筆是訂閱首購實體贈品的運費，不是 Lucky Shop 商城結帳運費。",
          "運費新臺幣 44 元，需另外付款，並填寫完整收件地址。",
          "只寄台灣地區，寄送方式是中華郵政普通掛號小包。訂閱頁補充：101–200 克，可使用信用卡一次付清，或沿用 PayPal。",
          "訂閱付款、運費付款與收件地址都完成後，3 個工作天內出貨。"
        ],
        links: [{ href: "./subscription.html", label: "訂閱方案（含贈品運費）" }],
        source: "subscription.html"
      }
    },
    {
      id: "shop-shipping",
      label: "商城運費",
      keywords: ["商城運費", "商品運費", "結帳運費", "買東西", "買商品", "購物", "下單", "nt$60", "nt60", "60元"],
      answer: {
        title: "商城運費（不是首購贈品運費）",
        paragraphs: [
          "這筆是 Lucky Shop 實體商品結帳的運費，不是訂閱首購贈品運費。",
          "運費 NT$60，與商品金額一起計入結帳總額。程式說明為固定人工寄件運費。",
          "配送方式：將以郵局小包掛號寄送至你填寫的收件地址，確認付款完成後，安排 3 個工作天內寄出。",
          "訂單詳情與出貨進度可到「我的訂單」查看。"
        ],
        links: [
          { href: "./shop_pay_checkout.html", label: "商城結帳頁" },
          { href: "./orders.html", label: "查看我的訂單" }
        ],
        source: "shop_pay_checkout.html、js/shop/shop-pay.js"
      }
    },
    {
      id: "refund",
      label: "退款",
      keywords: ["退款", "取消", "退費", "解除", "自動續訂"],
      answer: {
        title: "取消與退款",
        paragraphs: [
          "「取消自動續訂」只停止後續扣款，當期權益持續至到期，不會退款。取消後不再扣下一期，已付款期間仍可使用。",
          "「申請退款」會建立一筆待人工審核的退款申請。審核期間權益繼續可用。核准並確認退款成功後，付費權益才結束。",
          "服務條款：未開始提供的服務，依適用法律及實際付款狀態處理。重複扣款、未授權付款、付款成功但權益未開通等問題，經核實後應予更正或依個案退款。",
          "可透過客服信箱 " + CONTACT_EMAIL + " 或客服電話 " + CONTACT_PHONE + " 提出取消申請或反映付款問題。",
          "商城商品退換貨：目前 repo 沒有可核對的正式文案，這裡不猜測規則。"
        ],
        links: [
          { href: "./subscription.html", label: "訂閱方案（取消與退款）" },
          { href: "./terms.html", label: "服務條款" }
        ],
        source: "subscription.html、terms.html、claw-lucky-home.html"
      }
    },
    {
      id: "order",
      label: "查訂單",
      keywords: ["訂單", "查單", "出貨", "物流", "我的訂單"],
      answer: {
        title: "查詢訂單",
        paragraphs: [
          "商城訂單請到會員的「我的訂單」頁查看付款狀態、運費、出貨與物流單號。",
          "該頁需要先登入會員。這個客服 Demo 不會串接訂單查詢 API，也不會請你在這裡輸入卡號或付款。"
        ],
        links: [
          { href: "./orders.html", label: "查看我的訂單" },
          { href: "./subscription.html?entry=member", label: "會員登入" }
        ],
        source: "orders.html、shop_pay_checkout.html"
      }
    }
  ];

  const UNKNOWN = {
    title: "還沒對到正式文案",
    paragraphs: [
      "這題目前沒有可核對的正式說明，我不會猜答案。",
      "可以改點上方快捷問題，或寫信到 " + CONTACT_EMAIL + "、致電 " + CONTACT_PHONE + "。"
    ],
    links: [
      { href: "./subscription.html", label: "訂閱方案" },
      { href: "./orders.html", label: "查看我的訂單" }
    ],
    source: null
  };

  const GREET = {
    title: "嗨，我是蛋頭先生",
    paragraphs: [
      "這是獨立客服 Demo。快捷題走本機 FAQ；自己打字會查 Sandbox 知識庫。",
      "朗讀只會播出與已核准 FAQ 文案一致的回覆。首購贈品運費和商城運費會分開說明。"
    ]
  };

  const SPLIT_SHIPPING_INTRO = {
    title: "運費要分成兩種來看",
    paragraphs: ["不一樣。repo 裡首購贈品運費和商城運費是兩筆不同規則，我分開回答，不互相套用。"]
  };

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

  function approvedSpeechMap() {
    const map = {
      greet: GREET,
      "split-shipping-intro": SPLIT_SHIPPING_INTRO
    };
    TOPICS.forEach(function (topic) {
      map[topic.id] = topic.answer;
    });
    return map;
  }

  function getApprovedSpeech(id) {
    const key = String(id || "");
    const map = approvedSpeechMap();
    return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
  }

  function normalize(text) {
    return String(text || "")
      .trim()
      .toLowerCase()
      .replace(/\s+/g, "");
  }

  function scoreTopic(topic, q) {
    let score = 0;
    if (q === normalize(topic.label)) return 100;
    for (const word of topic.keywords) {
      const needle = normalize(word);
      if (!needle) continue;
      if (q === needle) score += 8;
      else if (q.includes(needle)) score += 4;
      else if (needle.length >= 2 && needle.includes(q) && q.length >= 2) score += 2;
    }
    return score;
  }

  function isShippingQuery(q) {
    return q.includes("運費") || q.includes("運费") || q.includes("shipping");
  }

  function wantsGiftShipping(q) {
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

  function wantsShopShipping(q) {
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

  function isShopReturnQuery(q) {
    return (
      (q.includes("商城") || q.includes("商品") || q.includes("退貨") || q.includes("退换") || q.includes("退換")) &&
      (q.includes("退") || q.includes("換貨") || q.includes("换货")) &&
      !q.includes("訂閱") &&
      !q.includes("方案")
    );
  }

  function findTopic(id) {
    return TOPICS.find((topic) => topic.id === id) || null;
  }

  function match(query) {
    const q = normalize(query);
    if (!q) {
      return { kind: "empty", topics: [] };
    }

    if (isShopReturnQuery(q) && !q.includes("訂閱") && (q.includes("退貨") || q.includes("退換") || q.includes("換貨"))) {
      return {
        kind: "unknown",
        topics: [],
        answer: {
          title: "商城退換貨",
          paragraphs: [
            "目前 repo 沒有可核對的商城退換貨正式文案，這裡不猜測規則。",
            "若是訂閱取消或退款，請改問「退款」。訂單進度請到「我的訂單」。"
          ],
          links: [
            { href: "./orders.html", label: "查看我的訂單" },
            { href: "./terms.html", label: "服務條款" }
          ],
          source: null
        }
      };
    }

    if (isShippingQuery(q)) {
      const gift = wantsGiftShipping(q);
      const shop = wantsShopShipping(q);
      if (gift && !shop) return { kind: "single", topics: [findTopic("gift-shipping")] };
      if (shop && !gift) return { kind: "single", topics: [findTopic("shop-shipping")] };
      return {
        kind: "split-shipping",
        topics: [findTopic("gift-shipping"), findTopic("shop-shipping")]
      };
    }

    const ranked = TOPICS.map((topic) => ({ topic, score: scoreTopic(topic, q) }))
      .filter((row) => row.score > 0)
      .sort((a, b) => b.score - a.score);

    if (!ranked.length) {
      return { kind: "unknown", topics: [], answer: UNKNOWN };
    }

    const best = ranked[0];
    const close = ranked.filter((row) => row.score >= best.score - 1 && row.score >= 4);
    if (best.score < 3) {
      return { kind: "unknown", topics: [], answer: UNKNOWN };
    }
    if (close.length > 1 && close[0].score === close[1].score) {
      return { kind: "unknown", topics: close.map((row) => row.topic), answer: UNKNOWN };
    }
    return { kind: "single", topics: [best.topic] };
  }

  return {
    CONTACT_EMAIL,
    CONTACT_PHONE,
    TOPICS,
    UNKNOWN,
    GREET,
    SPLIT_SHIPPING_INTRO,
    speechText,
    approvedSpeechMap,
    getApprovedSpeech,
    match,
    findTopic
  };
});
