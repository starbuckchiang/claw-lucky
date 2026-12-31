(function () {
  const SHIPPED = "已出貨";
  const alertBox = document.getElementById("manualShipAlert");
  const list = document.getElementById("manualOrders");
  const loadButton = document.getElementById("manualOrdersLoad");
  const form = document.getElementById("manualShipForm");
  const saveButton = form.querySelector("button[type='submit']");
  let active = false;
  let latestLoad = 0;

  function showAlert(message) {
    alertBox.textContent = message;
    alertBox.hidden = !message;
  }

  async function invoke(body) {
    try {
      const session = await window.supabaseClient.auth.getSession();
      const token = String(session?.data?.session?.access_token || "").trim();
      if (!token) return { ok: false, signedOut: true };
      const { data, error } = await window.supabaseClient.functions.invoke("shop-physical", {
        body,
        headers: { Authorization: `Bearer ${token}` }
      });
      return !error && data?.ok ? data : { ok: false, message: data?.error?.message };
    } catch (_error) {
      return { ok: false };
    }
  }

  function fillForm(order) {
    form.elements.orderId.value = order.order_no;
    form.elements.carrier.value = order.shipping_carrier || "郵局";
    form.elements.trackingNo.value = order.logistics_no || "";
    form.elements.status.value = SHIPPED;
    showAlert("");
    form.elements.trackingNo.focus();
  }

  function buildCard(order) {
    const card = document.createElement("div");
    card.className = "shop-sim-banner";
    const items = (order.order_items || []).map((item) => `${item.product_name} × ${item.quantity}`).join("、");
    const lines = [
      `${order.order_no}｜NT$ ${order.total_amount}｜${order.logistics_status || ""}`,
      `付款時間：${order.paid_at ? new Date(order.paid_at).toLocaleString("zh-TW") : "—"}`,
      `商品：${items}`,
      `收件人：${order.recipient_name}　${order.recipient_phone}`,
      `地址：${order.recipient_address}`,
      `物流：${order.shipping_carrier || "—"} ${order.logistics_no || ""}`,
      `發票：${order.invoice_no || order.invoice_status}${order.invoice_error ? `（${order.invoice_error}）` : ""}`
    ];
    for (const line of lines) {
      const p = document.createElement("p");
      p.textContent = line;
      card.append(p);
    }
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "good-btn good-btn-primary";
    pick.textContent = "填入此訂單";
    pick.addEventListener("click", () => fillForm(order));
    card.append(pick);
    return card;
  }

  async function loadManualOrders() {
    const run = ++latestLoad;
    loadButton.disabled = true;
    loadButton.textContent = "載入中...";
    if (!list.childNodes.length) list.textContent = "正在載入訂單...";
    const cases = window.ShopAdminCases;
    const [result, blocked] = await Promise.all([
      invoke({ action: "manual-orders" }),
      cases ? cases.load() : new Set()
    ]);
    if (run !== latestLoad) return;
    loadButton.disabled = false;
    loadButton.textContent = "重新整理";
    if (result.ok && !blocked) {
      list.textContent = "無法確認取消申請狀態，暫停顯示出貨清單。請按「重新整理」再試一次。";
      return;
    }
    if (!result.ok) {
      list.textContent = result.signedOut
        ? "請先以管理員帳號登入。"
        : "無法載入訂單。請按「重新整理」再試一次，或確認目前帳號有管理權限。";
      return;
    }
    const orders = result.data.filter((order) => !blocked.has(order.order_no));
    if (!orders.length) {
      list.textContent = "目前沒有可出貨的已付款訂單。";
      return;
    }
    list.replaceChildren(...orders.map(buildCard));
  }

  document.addEventListener("shop-cases-changed", () => {
    if (active) loadManualOrders();
  });

  loadButton.addEventListener("click", () => {
    showAlert("");
    loadManualOrders();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (saveButton.disabled) return;
    const data = Object.fromEntries(new FormData(form).entries());
    showAlert("");
    saveButton.disabled = true;
    const result = await invoke({ action: "manual-ship", ...data });
    saveButton.disabled = false;
    if (!active) return;
    if (!result.ok) {
      showAlert(result.signedOut
        ? "請先以管理員帳號登入。"
        : "沒有儲存。這筆訂單可能已申請取消或退款，請先不要寄出，並確認最新狀態。");
      if (!result.signedOut) await loadManualOrders();
      return;
    }
    form.reset();
    showAlert(`已儲存 ${data.orderId} 的出貨資料。付款狀態沒有被改動。`);
    await loadManualOrders();
  });

  // Supabase repeats SIGNED_IN when the tab regains focus, so load only on entry.
  document.addEventListener("admin-access", (event) => {
    if (event.detail === "error") return;
    const admin = event.detail === "admin";
    if (admin === active) return;
    active = admin;
    if (admin) {
      loadManualOrders();
      return;
    }
    latestLoad++;
    window.ShopAdminCases?.clear();
    list.replaceChildren();
    form.reset();
    showAlert("");
  });
})();
