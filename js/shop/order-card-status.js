"use strict";

(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  root.ShopOrderCardStatus = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function isCvs(order) {
    return order?.fulfillment_channel === "physical_cvs"
      || String(order?.payment_method || "") === "CVS_COD";
  }

  function isPhysical(order) {
    return order?.fulfillment_channel === "physical_manual";
  }

  function isSettledPaid(order) {
    const status = String(order?.payment_status || "");
    return status === "paid" || status === "cod_collected";
  }

  function isClosed(order) {
    const payment = String(order?.payment_status || "");
    const orderStatus = String(order?.status || "");
    return payment === "cancelled" || payment === "expired" || payment === "failed"
      || orderStatus === "cancelled" || orderStatus === "expired" || orderStatus === "failed";
  }

  const CANCEL_LABELS = {
    cancel_pending: "取消處理中",
    reconciling: "款項核對中",
    requested: "已申請取消",
    refunding: "退款處理中",
    refunded: "已退款"
  };

  function cancelLabel(order) {
    return CANCEL_LABELS[order?.cancel_state] || "";
  }

  function paymentLabel(order) {
    const status = String(order?.payment_status || "");
    const orderStatus = String(order?.status || "");
    if (status === "refunded") return "已退款";
    if (status === "paid") return "已付款";
    if (status === "cod_collected") return "已取貨收款";
    if (status === "cod_awaiting_pickup") return "尚未付款";
    if (status === "failed" || orderStatus === "failed") return "付款失敗";
    if (status === "expired" || orderStatus === "expired") return "已逾時未付款";
    if (status === "cancelled" || orderStatus === "cancelled") return "已取消";
    return "尚未付款";
  }

  function paymentMethodLabel(order) {
    if (isPhysical(order)) return "信用卡一次付清（郵局寄件）";
    return "";
  }

  function logisticsLabel(order) {
    if (!isPhysical(order)) return "";
    if (isClosed(order)) return "未出貨";
    if (order.cancel_state === "requested") return "暫停出貨，等待取消審核";
    if (order.cancel_state === "cancel_pending") return "暫停付款";
    if (cancelLabel(order)) return "未出貨";
    const raw = String(order?.logistics_status || "").trim();
    if (raw === "已出貨") return "已出貨";
    if (raw === "已付款／待確認庫存" && isSettledPaid(order)) return raw;
    if (isSettledPaid(order)) return "已付款／待人工出貨";
    return "待付款，付款後人工出貨";
  }

  function memberStatus(order) {
    if (!isPhysical(order)) return "";
    if (cancelLabel(order)) return cancelLabel(order);
    if (isSettledPaid(order) && String(order?.logistics_status || "") !== "已出貨") {
      return logisticsLabel(order);
    }
    if (String(order?.logistics_status || "") === "已出貨") return "已出貨";
    return paymentLabel(order);
  }

  return {
    cancelLabel,
    isCvs,
    isPhysical,
    isSettledPaid,
    isClosed,
    paymentLabel,
    paymentMethodLabel,
    logisticsLabel,
    memberStatus
  };
});
