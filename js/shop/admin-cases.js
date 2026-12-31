(function () {
  const list = document.getElementById("adminCases");
  const notice = document.getElementById("adminCasesNotice");
  const BLOCKING = ["requested", "refunding", "refunded"];
  const STATUS = { requested: "待審核", rejected: "已駁回", refunding: "退款處理中", refunded: "已退款" };
  const SHIPMENT = { not_shipped: "確認尚未寄出", returned: "已寄出，商品已退回", not_recovered: "已寄出，商品未收回" };
  const REFUND = { pending: "尚未確認", failed: "退款失敗", succeeded: "退款成功" };
  const INVOICE = { pending: "待處理", voided: "已作廢", allowance: "已開立折讓", not_issued: "確認未開立" };
  const INVOICE_STATE = { pending_day3: "尚未開立", issuing: "開立中", issued: "已開立", failed: "開立失敗", review: "結果不明，需到 Giveme 核對", held: "未開立（款項待核對）" };
  const PRIOR = { cancelled: "已取消", expired: "已逾時", failed: "付款失敗" };
  const ERRORS = {
    NOT_ADMIN: "沒有管理權限。",
    NOT_FOUND: "找不到這筆案件。",
    INVALID_STATE: "案件狀態已變更，請重新整理。",
    TEXT_TOO_LONG: "說明最多 300 字，參考資訊最多 100 字。",
    NOTE_REQUIRED: "請填寫原因或說明。",
    SHIPMENT_CHECK_REQUIRED: "請先核對出貨狀況。",
    RESTOCK_NOT_ALLOWED: "這種情況不能回補庫存。",
    INVOICE_IN_PROGRESS: "發票正在開立，請兩分鐘後再試。",
    RESULT_REQUIRED: "請選擇處理結果。",
    VERIFY_REQUIRED: "請勾選已在藍新後台確認退款成功。",
    TRADE_NO_MISMATCH: "藍新交易序號與這筆訂單不符。",
    AMOUNT_MISMATCH: "退款成功的金額必須等於實收金額。",
    REFERENCE_REQUIRED: "請填寫可對帳的參考資訊（退款至少 4 個字）。",
    INVOICE_NO_MISMATCH: "請填寫正確的 10 碼發票號碼。",
    INVOICE_EXISTS: "這筆訂單已有發票號碼，請選擇作廢或折讓。"
  };
  let latest = 0;

  const esc = (value) => String(value ?? "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;").replaceAll("'", "&#39;");
  const time = (value) => (value ? new Date(value).toLocaleString("zh-TW") : "—");
  const money = (value) => (value == null ? "—" : `NT$ ${Number(value).toLocaleString("zh-TW")}`);
  const line = (label, value) => (value ? `<p>${esc(label)}：${esc(value)}</p>` : "");
  const options = (map, keys = Object.keys(map)) =>
    `<option value="">請選擇</option>` + keys.map((key) => `<option value="${key}">${esc(map[key])}</option>`).join("");
  const field = (label, control) => `<label class="shop-sim-field"><span>${esc(label)}</span>${control}</label>`;
  const text = (name, max = 300, placeholder = "") => `<input name="${name}" maxlength="${max}" placeholder="${esc(placeholder)}" />`;
  const form = (item, action, title, body, submit) => `
    <form class="shop-sim-form" data-case="${esc(item.id)}" data-action="${action}" autocomplete="off">
      <fieldset><legend>${esc(title)}</legend><div class="shop-sim-form">${body}
        <p class="shop-sim-alert" role="alert" hidden></p>
        <button class="good-btn good-btn-primary" type="submit">${esc(submit)}</button>
      </div></fieldset>
    </form>`;

  function reviewForms(item) {
    const late = item.kind === "late_payment";
    const approve = form(item, "approve", late ? "核對款項" : "核准取消", `
      ${field("實際出貨狀況", `<select name="shipment_check" required>${options(SHIPMENT)}</select>`)}
      ${item.stock_held
        ? `<label><input type="checkbox" name="restock" style="width:auto;min-height:0" /> 退款成功後回補庫存</label>`
        : "<p>這筆訂單目前沒有可自動回補的庫存。</p>"}
      ${field("給會員的說明（選填）", text("note"))}`, late ? "確認款項，進入退款" : "核准並進入退款");
    return late ? approve : approve + form(item, "reject", "駁回申請",
      field("駁回原因（會員看得到）", `<input name="note" maxlength="300" required />`), "駁回並恢復出貨");
  }

  function refundForm(item) {
    return form(item, "refund", "登記藍新退款結果", `
      <p>請先到藍新後台取消授權或退款，再回來登記。這裡不會向藍新送出退款。</p>
      ${field("退款結果", `<select name="result" required>${options(REFUND)}</select>`)}
      ${field("藍新後台查到的交易序號", text("trade_no", 40))}
      ${field(`退款金額（應退 ${money(item.paid_amount)}）`, `<input name="amount" inputmode="numeric" pattern="[0-9]{1,6}" />`)}
      ${field("對帳參考資訊", text("reference", 100, "退款序號、授權碼或退款日期時間"))}
      ${field("內部說明（未確認或失敗時必填）", text("note"))}
      <label><input type="checkbox" name="verified" style="width:auto;min-height:0" /> 我已在藍新後台確認退款或取消授權成功</label>`, "登記退款結果");
  }

  function invoiceForm(item) {
    const keys = item.order_invoice_no ? ["pending", "voided", "allowance"] : Object.keys(INVOICE);
    return form(item, "invoice", "登記發票處理結果", `
      <p>請先到 Giveme 後台作廢或開立折讓，再回來登記。</p>
      ${field("處理結果", `<select name="result" required>${options(INVOICE, keys)}</select>`)}
      ${item.order_invoice_no ? "" : field("發票號碼（作廢或折讓時填寫）", text("invoice_no", 10))}
      ${field("折讓單號或參考資訊", text("reference", 100))}
      ${field("待處理原因或說明", text("note"))}`, "登記發票結果");
  }

  // Shows the handling result once one exists. The original issuing status
  // stays visible while the admin still has to handle the invoice.
  function invoiceText(item) {
    const issued = item.order_invoice_no || INVOICE_STATE[item.order_invoice_status] || item.order_invoice_status;
    if (!item.invoice_result) return issued;
    const invoiceNo = item.invoice_no || item.order_invoice_no;
    const original = item.invoice_result === "pending" && !invoiceNo && issued ? `原開票狀態：${issued}` : "";
    return [INVOICE[item.invoice_result], invoiceNo, original, item.invoice_reference, item.invoice_note].filter(Boolean).join("｜");
  }

  function card(item) {
    const late = item.kind === "late_payment";
    const items = (item.items || []).map((row) => `${row.name} × ${row.quantity}`).join("、");
    const open = !item.closed_at;
    const title = late && item.status === "requested" ? "待對帳" : STATUS[item.status];
    return `<div class="shop-sim-banner" data-case-card="${esc(item.id)}">
      <p><strong>${esc(item.order_no)}｜${late ? "取消後入帳" : "取消申請"}｜${esc(title)}${open && item.status === "refunded" ? "（發票待處理）" : ""}</strong></p>
      ${line("申請時間", time(item.created_at))}
      ${line("原因", item.reason)}
      ${line("商品", items)}
      ${line("收件人", `${item.recipient_name || ""} ${item.recipient_phone || ""}`)}
      ${line("實收金額", `${money(item.paid_amount)}（${time(item.paid_at)}）`)}
      ${line("商店訂單編號", item.merchant_trade_no)}
      ${line("藍新交易序號", item.paid_trade_no)}
      ${line(late ? "入帳前狀態" : "申請前出貨狀態", late ? PRIOR[item.prior_payment_status] || item.prior_payment_status : item.prior_logistics_status)}
      ${line("已登記物流", item.logistics_no ? `${item.shipping_carrier || ""} ${item.logistics_no}` : "")}
      ${line("發票", invoiceText(item))}
      ${line("審核說明", item.review_note)}
      ${line("出貨核對", item.shipment_check ? `${SHIPMENT[item.shipment_check]}，${item.restocked_at ? "已回補庫存" : item.restock ? "退款後回補庫存" : "不回補庫存"}` : "")}
      ${line("退款紀錄", item.refund_result ? [REFUND[item.refund_result], item.refund_amount != null ? money(item.refund_amount) : "", item.refund_reference, item.refund_note].filter(Boolean).join("｜") : "")}
      <div class="shop-sim-form">
        ${item.status === "requested" ? reviewForms(item) : ""}
        ${item.status === "refunding" ? refundForm(item) : ""}
        ${open && ["refunding", "refunded"].includes(item.status) ? invoiceForm(item) : ""}
      </div>
    </div>`;
  }

  async function rpc(name, args) {
    try {
      const { data, error } = await window.supabaseClient.rpc(name, args);
      return error || !data ? { ok: false } : data;
    } catch (_error) {
      return { ok: false };
    }
  }

  function show(message) {
    notice.textContent = message;
    notice.hidden = !message;
    if (message) notice.scrollIntoView?.({ block: "center" });
  }

  // Returns the order numbers that must stay out of the shipping list.
  async function load() {
    const run = ++latest;
    const result = await rpc("admin_list_shop_cases");
    if (!result.ok) {
      if (run === latest) list.textContent = "無法載入取消與退款案件，請按「重新整理」再試一次。";
      return null;
    }
    const cases = result.cases || [];
    if (run === latest) {
      const open = cases.filter((item) => !item.closed_at);
      const closed = cases.filter((item) => item.closed_at);
      list.innerHTML = (open.length ? open.map(card).join("") : "<p>目前沒有待處理的案件。</p>")
        + (closed.length ? `<details><summary>最近結案（${closed.length}）</summary>${closed.map(card).join("")}</details>` : "");
    }
    return new Set(cases.filter((item) => BLOCKING.includes(item.status)).map((item) => item.order_no));
  }

  function clear() {
    latest++;
    list.replaceChildren();
    show("");
  }

  list.addEventListener("submit", async (event) => {
    const target = event.target;
    event.preventDefault();
    const button = target.querySelector('[type="submit"]');
    const alertBox = target.querySelector('[role="alert"]');
    if (button.disabled) return;
    const data = Object.fromEntries(new FormData(target).entries());
    data.restock = data.restock === "on";
    data.verified = data.verified === "on";
    button.disabled = true;
    alertBox.hidden = true;
    show("");
    const result = await rpc("admin_handle_shop_case", {
      p_case_id: target.dataset.case, p_action: target.dataset.action, p_data: data
    });
    button.disabled = false;
    if (!result.ok) {
      alertBox.textContent = ERRORS[result.code] || "沒有儲存，請稍後再試。";
      alertBox.hidden = false;
      return;
    }
    show(result.closed ? "已儲存，案件已結案。" : `已儲存，目前狀態：${STATUS[result.status]}。`);
    document.dispatchEvent(new CustomEvent("shop-cases-changed"));
  });

  window.ShopAdminCases = { load, clear };
})();
