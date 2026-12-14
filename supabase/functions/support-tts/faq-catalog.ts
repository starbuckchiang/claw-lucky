// Generated from js/pages/support-demo-faq.js. Keep in sync via tests.
export default {
  "model": "gpt-4o-mini-tts",
  "voice": "coral",
  "instructions": "以自然的台灣華語、親切俏皮的客服語氣朗讀，清楚念出價錢和單位，維持原文意思。",
  "replies": {
    "greet": {
      "title": "嗨，我是蛋頭先生",
      "paragraphs": [
        "這是獨立客服 Demo。快捷題走本機 FAQ；自己打字會查 Sandbox 知識庫。",
        "朗讀只會播出與已核准 FAQ 文案一致的回覆。首購贈品運費和商城運費會分開說明。"
      ]
    },
    "split-shipping-intro": {
      "title": "運費要分成兩種來看",
      "paragraphs": [
        "不一樣。repo 裡首購贈品運費和商城運費是兩筆不同規則，我分開回答，不互相套用。"
      ]
    },
    "subscription": {
      "title": "訂閱方案",
      "paragraphs": [
        "台灣與海外使用不同付款方式與幣別。選一邊之後，只會看到該地區的月繳與年繳。兩邊都是自動續訂，取消後仍可使用至已付款週期結束。",
        "台灣：信用卡、新台幣。月繳 NT$149，年繳 NT$1,399。",
        "海外：PayPal、美元。月繳 USD 5，年繳 USD 48。",
        "台灣與海外的月繳、年繳，會員權益相同。本站確認付款完成後才啟用，可使用至該期已付款期間結束。",
        "首頁說明：付款流程由藍新金流或 PayPal 處理，並由本站伺服器驗證付款完成後，方案才正式生效。"
      ],
      "links": [
        {
          "href": "./subscription.html",
          "label": "查看訂閱方案"
        },
        {
          "href": "./terms.html",
          "label": "服務條款"
        }
      ],
      "source": "subscription.html、claw-lucky-home.html"
    },
    "wallpaper": {
      "title": "桌布額度",
      "paragraphs": [
        "付費期間每月可製作 10 次個人化幸運桌布，以台北時間的日曆月計算。",
        "月繳與年繳都是每月 10 次。年繳不會一次發給整年的次數。",
        "製作成功才計入次數。製作失敗不扣次數。",
        "未付款時，自第一次使用起 30 天內可免費製作 3 次。這 3 次用完，或 30 天結束後，免費次數不會再補。"
      ],
      "links": [
        {
          "href": "./subscription.html",
          "label": "訂閱方案（含額度說明）"
        },
        {
          "href": "./wallpaper.html",
          "label": "幸運桌布"
        }
      ],
      "source": "subscription.html、member_flow.html"
    },
    "first-gift": {
      "title": "首購實體贈品",
      "paragraphs": [
        "第一次付款成功可領一件實體贈品，同一帳號只領一次。",
        "可以放棄這份贈品。放棄後不會補發，之後重新訂閱也不會再領。",
        "只寄台灣地區，寄送方式是中華郵政普通掛號小包。",
        "贈品運費與商城運費不同，需要另外付款。若要看運費金額，請選「首購贈品運費」。"
      ],
      "links": [
        {
          "href": "./subscription.html",
          "label": "訂閱方案（含贈品說明）"
        }
      ],
      "source": "subscription.html"
    },
    "gift-shipping": {
      "title": "首購贈品運費（不是商城運費）",
      "paragraphs": [
        "這筆是訂閱首購實體贈品的運費，不是 Lucky Shop 商城結帳運費。",
        "運費新臺幣 44 元，需另外付款，並填寫完整收件地址。",
        "只寄台灣地區，寄送方式是中華郵政普通掛號小包。訂閱頁補充：101–200 克，可使用信用卡一次付清，或沿用 PayPal。",
        "訂閱付款、運費付款與收件地址都完成後，3 個工作天內出貨。"
      ],
      "links": [
        {
          "href": "./subscription.html",
          "label": "訂閱方案（含贈品運費）"
        }
      ],
      "source": "subscription.html"
    },
    "shop-shipping": {
      "title": "商城運費（不是首購贈品運費）",
      "paragraphs": [
        "這筆是 Lucky Shop 實體商品結帳的運費，不是訂閱首購贈品運費。",
        "運費 NT$60，與商品金額一起計入結帳總額。程式說明為固定人工寄件運費。",
        "配送方式：將以郵局小包掛號寄送至你填寫的收件地址，確認付款完成後，安排 3 個工作天內寄出。",
        "訂單詳情與出貨進度可到「我的訂單」查看。"
      ],
      "links": [
        {
          "href": "./shop_pay_checkout.html",
          "label": "商城結帳頁"
        },
        {
          "href": "./orders.html",
          "label": "查看我的訂單"
        }
      ],
      "source": "shop_pay_checkout.html、js/shop/shop-pay.js"
    },
    "refund": {
      "title": "取消與退款",
      "paragraphs": [
        "「取消自動續訂」只停止後續扣款，當期權益持續至到期，不會退款。取消後不再扣下一期，已付款期間仍可使用。",
        "「申請退款」會建立一筆待人工審核的退款申請。審核期間權益繼續可用。核准並確認退款成功後，付費權益才結束。",
        "服務條款：未開始提供的服務，依適用法律及實際付款狀態處理。重複扣款、未授權付款、付款成功但權益未開通等問題，經核實後應予更正或依個案退款。",
        "可透過客服信箱 sabrina114114@gmail.com 或客服電話 0968-250-060 提出取消申請或反映付款問題。",
        "商城商品退換貨：目前 repo 沒有可核對的正式文案，這裡不猜測規則。"
      ],
      "links": [
        {
          "href": "./subscription.html",
          "label": "訂閱方案（取消與退款）"
        },
        {
          "href": "./terms.html",
          "label": "服務條款"
        }
      ],
      "source": "subscription.html、terms.html、claw-lucky-home.html"
    },
    "order": {
      "title": "查詢訂單",
      "paragraphs": [
        "商城訂單請到會員的「我的訂單」頁查看付款狀態、運費、出貨與物流單號。",
        "該頁需要先登入會員。這個客服 Demo 不會串接訂單查詢 API，也不會請你在這裡輸入卡號或付款。"
      ],
      "links": [
        {
          "href": "./orders.html",
          "label": "查看我的訂單"
        },
        {
          "href": "./subscription.html?entry=member",
          "label": "會員登入"
        }
      ],
      "source": "orders.html、shop_pay_checkout.html"
    }
  }
};
