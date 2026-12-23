(function () {
  const SANDBOX_MPG = "https://ccore.newebpay.com/MPG/mpg_gateway";
  const PRODUCTION_MPG = "https://core.newebpay.com/MPG/mpg_gateway";
  const KEY = "clawLucky.shopPay.key";
  const TRADE = "clawLucky.shopPay.trade";

  function allowedMpgGateway() {
    const supabaseUrl = String(
      window.SUPABASE_URL
      || (typeof SUPABASE_URL !== "undefined" ? SUPABASE_URL : "")
      || ""
    );
    if (supabaseUrl.includes("aqdjbssfczsmruntinne.supabase.co")) return SANDBOX_MPG;
    if (supabaseUrl.includes("umtqpstacjdwxcvcirbl.supabase.co")) return PRODUCTION_MPG;
    return "";
  }

  function alertBox(message) {
    const el = document.getElementById("shopPayAlert");
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || "";
  }

  function safeMessage(error, fallback) {
    const raw = String(error?.message || fallback || "結帳失敗");
    return raw.replace(/[A-Fa-f0-9]{24,}/g, "[已隱藏]").slice(0, 180);
  }

  function showLogin(show) {
    const link = document.getElementById("shopPayLogin");
    if (link) link.hidden = !show;
  }

  async function memberAccessToken() {
    const auth = window.supabaseClient?.auth;
    if (typeof auth?.getSession !== "function") return null;
    const { data } = await auth.getSession();
    return String(data?.session?.access_token || "").trim();
  }

  function clearCheckoutIdentity() {
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem(TRADE);
  }

  function checkoutKey() {
    let idempotencyKey = sessionStorage.getItem(KEY);
    if (!idempotencyKey) {
      idempotencyKey = crypto.randomUUID();
      sessionStorage.setItem(KEY, idempotencyKey);
    }
    return idempotencyKey;
  }

  async function invoke(body) {
    if (!window.supabaseClient?.functions?.invoke) throw new Error("登入元件尚未載入");
    const token = await memberAccessToken();
    if (token === "") {
      showLogin(true);
      throw new Error("請先登入會員再結帳。");
    }
    const options = { body };
    if (token) options.headers = { Authorization: `Bearer ${token}` };
    const { data, error } = await window.supabaseClient.functions.invoke("shop-physical", options);
    if (error) {
      let message = "";
      try {
        const parsed = await error.context?.json?.();
        message = parsed?.error?.message || "";
      } catch (_parseError) {
        message = "";
      }
      throw new Error(safeMessage({ message }, "結帳請求失敗。"));
    }
    if (!data?.ok) throw new Error(safeMessage({ message: data?.error?.message }, "結帳失敗"));
    return data.data;
  }

  function postForm(action, fields) {
    if (!action || action !== allowedMpgGateway()) {
      throw new Error("付款主機與目前環境不符。");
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

  function isCartCheckoutSource(search) {
    return new URLSearchParams(search).get("source") === "cart";
  }

  function productIdForDirectBuy(search, sessionProduct) {
    if (isCartCheckoutSource(search)) return "";
    const params = new URLSearchParams(search);
    return String(params.get("product") || sessionProduct || "").trim();
  }

  function showPayButton(created) {
    const next = document.getElementById("shopPayNext");
    if (!next || !created?.merchant_trade_no) return;
    next.hidden = false;
    next.innerHTML = "";
    const payButton = document.createElement("button");
    payButton.type = "button";
    payButton.className = "good-btn good-btn-primary";
    payButton.textContent = allowedMpgGateway() === PRODUCTION_MPG
      ? "到藍新信用卡一次付清"
      : "到藍新 Sandbox 信用卡一次付清";
    payButton.addEventListener("click", async () => {
      try {
        const mpg = await invoke({ action: "mpg", merchantTradeNo: created.merchant_trade_no });
        postForm(mpg.gateway, mpg.fields);
      } catch (error) {
        alertBox(safeMessage(error, "付款頁沒有開啟。"));
      }
    });
    next.append(payButton);
    alertBox(`待付款訂單 ${created.order_no}，伺服器金額 NT$ ${created.total_amount}，含固定人工寄件運費 NT$ ${created.shipping_fee ?? 60}。付款結果要等藍新通知，這個頁面不會單獨把訂單改成已付款。`);
  }

  async function startCheckout(event) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form).entries());
    alertBox("");
    try {
      const fromCart = isCartCheckoutSource(location.search);
      const productId = productIdForDirectBuy(
        location.search,
        fromCart ? "" : sessionStorage.getItem("clawLucky.shopPay.product")
      );
      if (!fromCart && productId) {
        if (!window.ShopApi?.addToCart) throw new Error("購物車服務尚未載入");
        await window.ShopApi.addToCart(productId, 1);
      }
      let created;
      try {
        created = await invoke({
          action: "create",
          paymentPath: "card_manual",
          idempotencyKey: checkoutKey(),
          ...data,
        });
      } catch (error) {
        if (!/stale|idempotency key/i.test(String(error?.message || ""))) throw error;
        clearCheckoutIdentity();
        created = await invoke({
          action: "create",
          paymentPath: "card_manual",
          idempotencyKey: checkoutKey(),
          ...data,
        });
      }
      if (created?.payment_status && created.payment_status !== "unpaid") {
        clearCheckoutIdentity();
      }
      sessionStorage.setItem(TRADE, created.merchant_trade_no);
      showPayButton(created);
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

  async function restoreUnpaidCheckout() {
    if (!document.getElementById("shopPayForm") || !window.supabaseClient) return;
    const trade = new URLSearchParams(location.search).get("merchantTradeNo")
      || sessionStorage.getItem(TRADE);
    if (!trade) return;
    const { data } = await window.supabaseClient
      .from("orders")
      .select("order_no,payment_status,merchant_trade_no,total_amount,shipping_fee")
      .eq("merchant_trade_no", trade)
      .maybeSingle();
    if (!data) return;
    if (data.payment_status === "paid") {
      clearCheckoutIdentity();
      return;
    }
    if (data.payment_status === "unpaid") showPayButton(data);
    if (["failed", "cancelled", "expired"].includes(data.payment_status)) clearCheckoutIdentity();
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
        .select("order_no,payment_status,logistics_status,shipping_fee,shipping_carrier,logistics_no,invoice_status,invoice_no,total_amount")
        .eq("merchant_trade_no", merchantTradeNo)
        .maybeSingle();
      const paid = data?.payment_status === "paid" || data?.payment_status === "cod_collected";
      const paymentLabels = {
        unpaid: "處理中，尚未收到付款通知",
        paid: "已付款",
        failed: "付款失敗",
        cancelled: "已取消",
        expired: "已逾時未付款",
      };
      const paymentLabel = paymentLabels[data?.payment_status] || data?.payment_status || "";
      const invoiceNo = /^[A-Za-z0-9]{10}$/.test(String(data?.invoice_no || "")) ? String(data.invoice_no).toUpperCase() : "";
      const invoiceLabel = data?.invoice_status === "issued" && invoiceNo
        ? `已開立 ${invoiceNo}`
        : data?.invoice_status === "review"
          ? "開票需人工核對"
          : data?.invoice_status === "issuing"
          ? "開票處理中"
          : data?.invoice_status === "failed"
            ? "開票未完成"
            : "發票待處理";
      const shipLabel = paid
        ? (data?.logistics_status === "已出貨" ? "已出貨" : "已付款／待人工出貨")
        : (data?.logistics_status || "待付款，付款後人工出貨");
      list.innerHTML = data
        ? `<dt>訂單</dt><dd>${escapeHtml(data.order_no || "")}</dd><dt>付款</dt><dd>${escapeHtml(paymentLabel)}</dd><dt>金額</dt><dd>NT$ ${escapeHtml(data.total_amount || "")}</dd><dt>運費</dt><dd>${data.shipping_fee == null ? "—" : `NT$ ${escapeHtml(data.shipping_fee)}`}</dd><dt>出貨</dt><dd>${escapeHtml(shipLabel)}</dd><dt>物流業者</dt><dd>${escapeHtml(data.shipping_carrier || "尚未填寫")}</dd><dt>物流單號</dt><dd>${escapeHtml(data.logistics_no || "尚未填寫")}</dd><dt>發票</dt><dd>${escapeHtml(invoiceLabel)}</dd>`
        : "<dt>狀態</dt><dd>處理中，正在向伺服器查詢。這不代表已付款。</dd>";
      if (paid || ["failed", "cancelled", "expired"].includes(data?.payment_status)) {
        clearCheckoutIdentity();
      }
      const settled = paid || ["failed", "cancelled", "expired", "cod_awaiting_pickup"].includes(data?.payment_status);
      if (!settled && Date.now() - started < 180000) setTimeout(tick, 2000);
    }
    tick();
  }

  window.ShopPaySource = {
    isCartCheckoutSource,
    productIdForDirectBuy,
    startCheckout,
    checkoutKey,
    clearCheckoutIdentity
  };

  document.addEventListener("DOMContentLoaded", () => {
    document.getElementById("shopPayForm")?.addEventListener("submit", startCheckout);
    pollStatus();
    restoreUnpaidCheckout().catch(() => {});
  });
})();
