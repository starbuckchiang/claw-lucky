"use strict";

(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ShopOrderCancel = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function (root) {
  const SUPPORT = '請聯絡客服信箱 <a href="mailto:sabrina114114@gmail.com">sabrina114114@gmail.com</a> 或客服電話 <a href="tel:0968250060">0968-250-060</a>。';
  const ERRORS = {
    LOGIN_REQUIRED: "請先登入會員。",
    NOT_FOUND: "找不到這筆訂單。",
    ALREADY_PAID: "這筆訂單已完成付款，請改用「申請取消」。",
    NOT_PAID: "這筆訂單目前不能申請取消。",
    ALREADY_SHIPPED: "這筆訂單已出貨，無法線上取消，請聯絡客服。",
    ALREADY_REVIEWED: "這筆訂單的取消申請已審核過，如有疑問請聯絡客服。",
    REASON_REQUIRED: "請填寫取消原因（200 字以內）。"
  };
  const INVOICE = { pending: "處理中", voided: "已作廢", allowance: "已開立折讓", not_issued: "未開立" };

  const esc = (value) => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const time = (value) => (value ? new Date(value).toLocaleString("zh-TW") : "");

  function errorMessage(code) {
    return ERRORS[code] || "系統暫時無法處理，請稍後再試。";
  }

  function actionFor(order) {
    // The column is absent until the database supports cancellation.
    if (order?.fulfillment_channel !== "physical_manual" || !("cancel_state" in order)) return "";
    if (order.cancel_state) return "";
    if (order.payment_status === "unpaid") return "cancel";
    if (order.payment_status === "paid" && order.logistics_status !== "已出貨") return "request";
    return "";
  }

  // The recorded handling result replaces the original issuing status.
  function invoiceLabel(invoiceNo, item) {
    const result = INVOICE[item?.invoice_result];
    if (!result) return "";
    return invoiceNo ? `${invoiceNo}（${result}）` : result;
  }

  function statusLines(order, item) {
    const note = item?.review_note ? `客服回覆：${item.review_note}` : "";
    const reason = item?.reason ? `申請原因：${item.reason}` : "";
    switch (order.cancel_state) {
      case "cancel_pending":
        return ["取消處理中", `付款頁可能仍在有效期間，預計 ${time(order.mpg_expires_at)} 後自動完成取消。請勿在原付款頁繼續付款。`];
      case "reconciling":
        return ["款項核對中", "訂單取消或結束後收到這筆款項，客服會核對並處理退款。"];
      case "requested":
        return ["已申請取消", "我們已暫停出貨，正在審核你的申請。", reason];
      case "rejected":
        return ["取消申請未通過", note];
      case "refunding":
        return ["退款處理中", "取消已核准，款項將退回原付款信用卡。", note];
      case "refunded":
        return [
          "已退款",
          item?.refund_amount != null ? `退款金額 NT$ ${Number(item.refund_amount).toLocaleString("zh-TW")}（${time(item.refunded_at)}）。實際入帳時間依發卡銀行作業為準。` : "",
          note
        ];
      default:
        return [];
    }
  }

  function render(order, item) {
    if (order?.fulfillment_channel !== "physical_manual" || !("cancel_state" in order)) return "";
    const id = esc(order.id);
    const [title, ...lines] = statusLines(order, item);
    let body = title
      ? `<strong>${esc(title)}</strong>${lines.filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join("")}`
      : "";
    const action = actionFor(order);
    if (action === "cancel") {
      body += `<button class="orders-toggle" type="button" data-cancel="cancel" data-id="${id}">取消訂單</button>`;
    } else if (action === "request") {
      body += `<button class="orders-toggle" type="button" data-cancel="open">申請取消</button>
        <form class="orders-cancel-form" data-id="${id}" hidden>
          <label>取消原因<textarea name="reason" required maxlength="200" rows="2"></textarea></label>
          <p>送出後會暫停出貨，由客服審核。核准後款項將退回原付款信用卡。</p>
          <div>
            <button class="orders-toggle" type="submit">送出申請</button>
            <button class="orders-toggle" type="button" data-cancel="close">返回</button>
          </div>
        </form>`;
    } else if (order.cancel_state === "rejected") {
      body += `<p>如有疑問，${SUPPORT}</p>`;
    } else if (order.payment_status === "paid" && order.logistics_status === "已出貨") {
      body += `<p>訂單已出貨。如需退換貨，${SUPPORT}</p>`;
    }
    return body ? `<div class="orders-cancel">${body}</div>` : "";
  }

  async function loadCases(client) {
    try {
      const { data, error } = await client.rpc("list_my_shop_cases");
      if (error || !Array.isArray(data)) return {};
      return Object.fromEntries(data.map((item) => [item.order_id, item]));
    } catch (_error) {
      return {};
    }
  }

  async function call(name, args) {
    try {
      const { data, error } = await root.supabaseClient.rpc(name, args);
      return error || !data ? { ok: false } : data;
    } catch (_error) {
      return { ok: false };
    }
  }

  function bind(list, reload, notify) {
    if (list.dataset.cancelBound) return;
    list.dataset.cancelBound = "1";

    async function run(button, name, args, done) {
      if (button.disabled) return;
      button.disabled = true;
      const result = await call(name, args);
      button.disabled = false;
      notify(result.ok ? done(result) : errorMessage(result.code));
      if (result.ok || (result.code && result.code !== "REASON_REQUIRED")) await reload();
    }

    list.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-cancel]");
      if (!button) return;
      const box = button.closest(".orders-cancel");
      const form = box.querySelector("form");
      const kind = button.dataset.cancel;
      if (kind === "cancel") {
        if (!root.confirm("確定要取消這筆訂單嗎？")) return;
        run(button, "cancel_my_unpaid_shop_order", { p_order_id: button.dataset.id },
          (result) => (result.state === "cancel_pending" ? "已收到取消要求，付款頁失效後會自動完成取消。" : "訂單已取消。"));
        return;
      }
      form.hidden = kind === "close";
      box.querySelector('[data-cancel="open"]').hidden = kind === "open";
      if (kind === "open") form.elements.reason.focus();
    });

    list.addEventListener("submit", (event) => {
      const form = event.target.closest(".orders-cancel-form");
      if (!form) return;
      event.preventDefault();
      run(form.querySelector('[type="submit"]'), "request_my_shop_cancellation",
        { p_order_id: form.dataset.id, p_reason: form.elements.reason.value },
        () => "已送出取消申請。");
    });
  }

  return { actionFor, errorMessage, invoiceLabel, render, loadCases, bind };
});
