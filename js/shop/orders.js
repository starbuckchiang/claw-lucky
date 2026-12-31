(function () {
  const refs = {
    ordersListEl: document.getElementById("ordersList")
  };

  function formatPrice(value) {
    return `NT$ ${Number(value || 0).toLocaleString("zh-TW")}`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function formatDate(value) {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString("zh-TW");
  }

  function invoiceNumber(order) {
    const invoiceNo = String(order?.invoice_no || "").trim();
    return /^[A-Za-z0-9]{10}$/.test(invoiceNo) ? invoiceNo.toUpperCase() : "";
  }

  let cases = {};
  let refreshTimer = null;

  function notify(message) {
    const box = document.getElementById("ordersNotice");
    if (!box) return;
    box.textContent = message;
    box.hidden = !message;
    box.scrollIntoView?.({ block: "nearest" });
  }

  function buildOrderCard(order) {
    const orderId = order?.id || "";
    const orderNo = String(order?.order_no || "").trim();
    const legacyCode = String(orderId || "").slice(0, 8);
    const displayOrderNo = orderNo || (legacyCode ? `舊訂單 ${legacyCode}` : "舊訂單");
    const totalAmount = formatPrice(order?.total_amount || 0);
    const totalItems = Number(order?.total_items || 0);
    const status = order?.status || "pending";
    const labels = window.ShopOrderCardStatus || {};
    const createdAt = formatDate(order?.created_at);
    const physical = typeof labels.isPhysical === "function"
      ? labels.isPhysical(order)
      : order?.fulfillment_channel === "physical_manual";
    const cvs = typeof labels.isCvs === "function" ? labels.isCvs(order) : order?.fulfillment_channel === "physical_cvs";
    const invoiceNo = invoiceNumber(order);
    const paymentText = typeof labels.paymentLabel === "function" ? labels.paymentLabel(order) : status;
    const shipText = typeof labels.logisticsLabel === "function" ? labels.logisticsLabel(order) : "";
    const memberText = typeof labels.memberStatus === "function" ? labels.memberStatus(order) : "";
    const payMethodText = typeof labels.paymentMethodLabel === "function" ? labels.paymentMethodLabel(order) : "";
    const fact = (label, value) => value
      ? `<div class="orders-fact"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`
      : "";

    return `
      <article class="orders-card">
        <div class="orders-meta">
          <h3>訂單 ${escapeHtml(displayOrderNo)}</h3>
          <p class="orders-time">${escapeHtml(createdAt)}</p>
          <dl class="orders-facts">
            ${physical
              ? fact("狀態", memberText) + fact("付款", paymentText) + fact("出貨", shipText) + fact("付款方式", payMethodText)
              : cvs
                ? fact("狀態", paymentText || status)
                : fact("狀態", status)}
            ${fact("總額", `${totalAmount}（共 ${totalItems} 件）`)}
            ${physical ? `
              ${fact("配送", "郵局小包掛號")}
              ${fact("運費", order.shipping_fee == null ? "" : formatPrice(order.shipping_fee))}
              ${fact("收件人", order.recipient_name || "尚未填寫")}
              ${fact("手機", order.recipient_phone || "尚未填寫")}
              ${fact("收件地址", order.recipient_address || "尚未填寫")}
              ${fact("商店編號", String(order.merchant_trade_no || "").trim())}
              ${fact("物流業者", order.shipping_carrier || "")}
              ${fact("物流單號", order.logistics_no || "")}
              ${fact("發票", window.ShopOrderCancel?.invoiceLabel?.(invoiceNo, cases[orderId]) || invoiceNo || (order.invoice_status === "failed" ? "開票未完成" : order.invoice_status === "review" ? "開票需人工核對" : ""))}
            ` : ""}
          </dl>
        </div>
        ${physical && order.payment_status === "unpaid" && !order.cancel_state && order.merchant_trade_no && Date.parse(order.reserved_until || "") - Date.now() > 60000
          ? `<p><a href="./shop_pay_checkout.html?source=cart&amp;merchantTradeNo=${encodeURIComponent(order.merchant_trade_no)}">繼續付款</a></p>`
          : ""}
        <div class="orders-items" id="order-items-${escapeHtml(orderId)}"></div>
        <button class="orders-toggle" type="button" data-order-id="${escapeHtml(orderId)}" data-shipping-fee="${Number(order?.shipping_fee || 0)}" data-total-amount="${Number(order?.total_amount || 0)}">查看詳情</button>
        ${window.ShopOrderCancel ? window.ShopOrderCancel.render(order, cases[orderId]) : ""}
      </article>
    `;
  }

  async function loadOrderItems(orderId) {
    if (!window.supabaseClient) return [];

    const { data, error } = await window.supabaseClient
      .from("order_items")
      .select("*")
      .eq("order_id", orderId)
      .order("created_at", { ascending: true });

    if (error) {
      console.error("[orders] load items failed", error);
      return [];
    }

    return Array.isArray(data) ? data : [];
  }

  async function toggleOrderItems(button) {
    const orderId = button?.dataset?.orderId;
    if (!orderId) return;

    const container = document.getElementById(`order-items-${orderId}`);
    if (!container) return;

    if (container.dataset.loaded === "true") {
      container.style.display = container.style.display === "none" ? "grid" : "none";
      return;
    }

    const items = await loadOrderItems(orderId);

    if (!items.length) {
      container.innerHTML = '<div class="good-product-empty">這筆訂單沒有商品。</div>';
      container.dataset.loaded = "true";
      container.style.display = "grid";
      return;
    }

    container.innerHTML = items.map((item) => {
      const image = item.product_image || "";
      const name = item.product_name || "未命名商品";
      const quantity = Number(item.quantity || 0);
      const price = formatPrice(item.price || 0);
      const subtotal = formatPrice(item.subtotal || 0);
      const description = item.description || "把好運帶回生活。";

      return `
        <div class="orders-item">
          ${image ? `<img class="orders-item-image" src="${escapeHtml(image)}" alt="${escapeHtml(name)}" />` : `<div class="orders-item-image"></div>`}
          <div class="orders-item-body">
            <div class="orders-item-name">${escapeHtml(name)}</div>
            <div class="orders-item-desc">${escapeHtml(description)}</div>
            <div class="orders-item-footer">
              <span>數量 ${quantity}</span>
              <span>${escapeHtml(price)}</span>
              <strong>${escapeHtml(subtotal)}</strong>
            </div>
          </div>
        </div>
      `;
    }).join("");

    const shippingFee = Number(button.dataset.shippingFee || 0);
    if (shippingFee > 0) {
      container.innerHTML += `
        <div class="orders-item">
          <div class="orders-item-body">
            <div class="orders-item-name">運費</div>
            <div class="orders-item-desc">與商品金額一起計入結帳總額。</div>
            <div class="orders-item-footer">
              <span>數量 1</span>
              <span>${escapeHtml(formatPrice(shippingFee))}</span>
              <strong>${escapeHtml(formatPrice(shippingFee))}</strong>
            </div>
          </div>
        </div>
        <div class="orders-item-footer">
          <span class="orders-item-name">結帳總額</span>
          <strong>${escapeHtml(formatPrice(button.dataset.totalAmount))}</strong>
        </div>
      `;
    }

    container.dataset.loaded = "true";
    container.style.display = "grid";
  }

  async function loadOrders() {
    if (!refs.ordersListEl) return;

    if (!window.supabaseClient) {
      refs.ordersListEl.innerHTML = '<div class="good-product-empty">載入好運紀錄失敗。</div>';
      return;
    }

    try {
      if (!window.userReadyPromise && window.UserStore?.initUser) {
        window.userReadyPromise = window.UserStore.initUser();
      }

      const user = window.userReadyPromise
        ? await window.userReadyPromise
        : null;

      let userId = String(user?.user_id || "").trim();

      if (!userId && window.ClawUser?.getUserId) {
        userId = String(await window.ClawUser.getUserId() || "").trim();
      }

      if (!userId) {
        refs.ordersListEl.innerHTML = '<div class="good-product-empty">目前沒有可用的使用者資料。</div>';
        return;
      }

      const { data, error } = await window.supabaseClient
        .from("orders")
        .select("*")
        .eq("user_id", userId)
        .order("created_at", { ascending: false });

      if (error) throw error;

      if (!Array.isArray(data) || !data.length) {
        refs.ordersListEl.innerHTML = '<div class="good-product-empty">目前還沒有好運紀錄。</div>';
        return;
      }

      if (window.ShopOrderCancel) {
        cases = data.some((order) => order.cancel_state)
          ? await window.ShopOrderCancel.loadCases(window.supabaseClient)
          : {};
        window.ShopOrderCancel.bind(refs.ordersListEl, loadOrders, notify);
        clearTimeout(refreshTimer);
        if (data.some((order) => order.cancel_state === "cancel_pending")) {
          const refresh = () => {
            if (refs.ordersListEl.querySelector(".orders-cancel-form:not([hidden])")) {
              refreshTimer = setTimeout(refresh, 30000);
            } else {
              loadOrders();
            }
          };
          refreshTimer = setTimeout(refresh, 30000);
        }
      }

      refs.ordersListEl.innerHTML = data.map(buildOrderCard).join("");
      refs.ordersListEl.className = "orders-list";

      refs.ordersListEl.querySelectorAll(".orders-toggle").forEach((button) => {
        button.addEventListener("click", async () => {
          await toggleOrderItems(button);
        });
      });
    } catch (error) {
      console.error("[orders] load failed", error);
      refs.ordersListEl.innerHTML = '<div class="good-product-empty">載入好運紀錄失敗。</div>';
    }
  }

  document.addEventListener("DOMContentLoaded", async () => {
    if (window.UserStore?.initUser) {
      await window.UserStore.initUser();
    }
    await loadOrders();
  });
})();
