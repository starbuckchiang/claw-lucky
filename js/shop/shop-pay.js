(function () {
  const SANDBOX_MPG = "https://ccore.newebpay.com/MPG/mpg_gateway";
  const SANDBOX_LOGISTIC = "https://ccore.newebpay.com/API/Logistic/";

  function alertBox(message) {
    const el = document.getElementById("shopPayAlert");
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || "";
  }

  async function invoke(body) {
    if (!window.supabaseClient?.functions?.invoke) throw new Error("登入元件尚未載入");
    const { data, error } = await window.supabaseClient.functions.invoke("shop-physical", { body });
    if (error) throw error;
    if (!data?.ok) throw new Error(data?.error?.message || "結帳失敗");
    return data.data;
  }

  function postForm(action, fields) {
    if (action !== SANDBOX_MPG && !action.startsWith(SANDBOX_LOGISTIC)) {
      throw new Error("只允許送到藍新 Sandbox");
    }
    const form = document.createElement("form");
    form.method = "post";
    form.action = action;
    Object.entries(fields).forEach(([name, value]) => {
      const input = document.createElement("input");
      input.type = "hidden";
      input.name = name;
      input.value = value;
      form.appendChild(input);
    });
    document.body.appendChild(form);
    form.submit();
  }

  async function startCheckout(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    alertBox("");
    try {
      const productId = new URLSearchParams(location.search).get("product")
        || sessionStorage.getItem("clawLucky.shopPay.product");
      if (productId) {
        if (!window.ShopApi?.addToCart) throw new Error("購物車服務尚未載入");
        await window.ShopApi.addToCart(productId, 1);
      }
      let idempotencyKey = sessionStorage.getItem("clawLucky.shopPay.key");
      if (!idempotencyKey) {
        idempotencyKey = crypto.randomUUID();
        sessionStorage.setItem("clawLucky.shopPay.key", idempotencyKey);
      }
      const created = await invoke({
        action: "create",
        idempotencyKey,
        ...data,
      });
      sessionStorage.setItem("clawLucky.shopPay.trade", created.merchant_trade_no);
      const next = document.getElementById("shopPayNext");
      next.hidden = false;
      next.innerHTML = "";
      const storeButton = document.createElement("button");
      storeButton.type = "button";
      storeButton.className = "good-btn good-btn-secondary";
      storeButton.textContent = "到藍新 Sandbox 選門市";
      storeButton.addEventListener("click", async () => {
        const map = await invoke({ action: "store-map", merchantTradeNo: created.merchant_trade_no });
        postForm(map.action, map.fields);
      });
      next.append(storeButton);
      if (data.paymentPath === "cvs_cod") {
        const codButton = document.createElement("button");
        codButton.type = "button";
        codButton.className = "good-btn good-btn-primary";
        codButton.textContent = "建立取貨付款寄件";
        codButton.addEventListener("click", async () => {
          try {
            const shipment = await invoke({ action: "cod-shipment", merchantTradeNo: created.merchant_trade_no });
            alertBox(`寄件已建立。待取貨付款，取貨完成前不算已收款。寄件代碼 ${shipment.logisticsNo || shipment.logistics_no || "尚未回傳"}。請到藍新物流中心列印寄貨單。發票維持待處理。`);
          } catch (error) {
            alertBox(error?.message || "寄件尚未建立。這筆訂單仍未收款。");
          }
        });
        next.append(codButton);
        alertBox(`待取貨付款訂單 ${created.order_no}，伺服器金額 NT$ ${created.total_amount}。先選門市，再建立寄件。取貨完成前不算已收款。`);
      } else {
        const payButton = document.createElement("button");
        payButton.type = "button";
        payButton.className = "good-btn good-btn-primary";
        payButton.textContent = "到藍新 Sandbox 信用卡付款";
        payButton.addEventListener("click", async () => {
          const mpg = await invoke({ action: "mpg", merchantTradeNo: created.merchant_trade_no });
          postForm(mpg.gateway, mpg.fields);
        });
        next.append(payButton);
        alertBox(`待付款訂單 ${created.order_no}，伺服器金額 NT$ ${created.total_amount}。選完門市後才會出現可付款的簽章。發票維持待處理。`);
      }
    } catch (error) {
      alertBox(error?.message || "結帳失敗");
    }
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");
  }

  async function pollStatus() {
    const list = document.getElementById("shopPayStatus");
    if (!list) return;
    const merchantTradeNo = new URLSearchParams(location.search).get("merchantTradeNo");
    if (!merchantTradeNo || !window.supabaseClient) {
      list.innerHTML = "<dt>狀態</dt><dd>請先登入後查看。目前不能視為已付款。</dd>";
      return;
    }
    const started = Date.now();
    async function tick() {
      const { data } = await window.supabaseClient
        .from("orders")
        .select("order_no,payment_status,logistics_status,pickup_store_name,logistics_no,invoice_status,total_amount")
        .eq("merchant_trade_no", merchantTradeNo)
        .maybeSingle();
      const paid = data?.payment_status === "paid" || data?.payment_status === "cod_collected";
      const paymentLabels = {
        unpaid: "付款結果確認中，尚未收到藍新通知",
        paid: "已付款",
        cod_awaiting_pickup: "待取貨付款（尚未取貨，不算已收款）",
        cod_collected: "已取貨收款",
      };
      const paymentLabel = paymentLabels[data?.payment_status] || data?.payment_status || "";
      list.innerHTML = data
        ? `<dt>訂單</dt><dd>${escapeHtml(data.order_no || "")}</dd><dt>付款</dt><dd>${escapeHtml(paymentLabel)}</dd><dt>物流</dt><dd>${escapeHtml(data.logistics_status || "尚未建立寄件")}</dd><dt>門市</dt><dd>${escapeHtml(data.pickup_store_name || "尚未選擇")}</dd><dt>寄件代碼</dt><dd>${escapeHtml(data.logistics_no || "尚未取得")}</dd><dt>發票</dt><dd>發票待處理</dd>`
        : "<dt>狀態</dt><dd>還沒有讀到你的訂單。這不代表付款成功。</dd>";
      const settled = paid || ["failed", "cancelled", "expired", "cod_awaiting_pickup"].includes(data?.payment_status);
      if (!settled && Date.now() - started < 60000) setTimeout(tick, 2000);
    }
    tick();
  }

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("shopPayForm")?.addEventListener("submit", startCheckout);
    pollStatus();
  });
})();
