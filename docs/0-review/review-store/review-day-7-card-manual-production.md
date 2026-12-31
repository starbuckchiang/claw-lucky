# Day 7 第一批：信用卡一次付清＋人工郵局寄件正式上線

範圍：信用卡一次付清、人工郵局寄件、固定運費 NT$60。不含超商物流，不補開舊訂單發票。
分支 `release/shop-card-manual-batch1`，PR #16。Production Supabase `umtqpstacjdwxcvcirbl`，Sandbox `aqdjbssfczsmruntinne`。
本文件記錄上線前的核對、部署內容與回退方式。憑證值一律不記錄。

## 正式網址

- 商城：`https://starbuckchiang.github.io/claw-lucky/good.html`
- 結帳：`https://starbuckchiang.github.io/claw-lucky/shop_pay_checkout.html?source=cart`
- 會員訂單：`https://starbuckchiang.github.io/claw-lucky/orders.html`
- 管理員出貨：`https://starbuckchiang.github.io/claw-lucky/shop_manual_ship.html`
- 發票 Gateway 健康檢查：`https://invoice.magic-snail.tw/health`

## 上線前核對

| 項目 | 結果 |
| --- | --- |
| Sandbox 付款與同單自動開票 | 沿用 Day 6 `LUCK-261223-000001`／`OR42390898` |
| 發票 Gateway | 外部 `GET /health` 回 `mode=production`；無 token 與錯誤 token 的 POST 回 401 |
| Giveme 正式帳密 | 唯讀查詢不存在的發票號回「發票信息不存在」，錯誤密碼回「簽名效驗失敗」，確認帳密與出口 IP 有效。未開票 |
| 藍新信用卡一次付清 | 同一組正式商店憑證（2026-11-25 設定）已在 2026-11-26 完成一筆正式 MPG 信用卡一次付清，notify 驗簽通過並入帳。未登入藍新後台 |
| Notify／Return | 每筆交易由 `SUPABASE_URL` 組成並放進加密的 TradeInfo，與既有正式 MPG 做法相同。訂閱用的 `NEWEBPAY_NOTIFY_URL` 不動 |
| 上線前狀態 | `main` 與 Pages 為 `3ad15d8`；三個商城 Function 不存在；`NEWEBPAY_ENV=sandbox`；無發票 secrets |

## 部署內容

Secrets：`NEWEBPAY_ENV=production`、`NEWEBPAY_C2C_COD_ENABLED=off`、`INVOICE_GATEWAY_URL=https://invoice.magic-snail.tw/`、`INVOICE_GATEWAY_TOKEN`、`SHOP_CHECKOUT_ENABLED`。

Migration：`20261202000100`、`20261203000100`、`20261207000100`、`20261207000200`、`20261222000100`、`20261222000200`、`20261222000300`、`20261230000100`、`20261230000200`。
不套用 `20261030000100`、`20261101000100`、`20261214000100`。

Function：`shop-physical`（需登入）、`shop-newebpay-mpg-notify`、`shop-newebpay-mpg-return`（後兩者 `verify_jwt=false`，由程式驗簽）。

上線前補強：

- `SHOP_CHECKOUT_ENABLED`：正式環境只有值為 `on` 才能建單與取得付款表單。關閉時 notify、return 與管理員出貨照常運作。
- 正式環境限已完成 Email 或 Google 驗證的會員結帳，規則與既有正式 MPG 相同。
- 正式環境關閉所有超商物流動作。
- 購物車、價格或收件資料變更時，取消舊的待付款單並重建。舊單的付款頁仍有效時不允許替換，避免重複付款。
- 預留逾時的訂單不能再開付款頁；付款頁限時最多 900 秒。逾時後才入帳會重新扣庫存，不足時標示「已付款／待確認庫存」。
- 開票結果不明或開票中斷超過 2 分鐘，轉人工核對，不自動重送。
- `shop_manual_ship.html` 可讓管理員載入已付款訂單的收件資料。
- `orders.html` 的「人工出貨」入口與 `shop_manual_ship.html` 的內容，只在 `current_user_is_admin()` 確認登入帳號列於 `app_admins` 後顯示。讀取與儲存仍由 `shop-physical` 檢查權限。

無交易自我檢查：以 `Authorization: Bearer <INVOICE_GATEWAY_TOKEN>` 呼叫 `GET https://umtqpstacjdwxcvcirbl.supabase.co/functions/v1/shop-newebpay-mpg-notify/self-check`。

## 回退

1. 立即停止收款：`supabase secrets set SHOP_CHECKOUT_ENABLED=off --project-ref umtqpstacjdwxcvcirbl`。保留 `shop-newebpay-mpg-notify` 與 `shop-newebpay-mpg-return`，讓進行中的付款仍能入帳。
2. 前端：在 `main` 執行 `git revert -m 1 <PR #16 merge commit>` 並推送，等 Pages 重新發布。上線前版本為 `3ad15d8`。
3. Function：這是首次部署，沒有前一版。確認沒有進行中的付款後，才可刪除三個 Function。
4. Secrets：只有在三個 Function 都移除後，才把 `NEWEBPAY_ENV` 改回 `sandbox`，並移除 `INVOICE_GATEWAY_URL`、`INVOICE_GATEWAY_TOKEN`、`SHOP_CHECKOUT_ENABLED`。
5. Migration：只新增欄位、資料表與函式。不做破壞性回滾，需要時另開修正 migration。
6. Gateway：停止排程 `ClawLucky Invoice Gateway Production` 或 `ClawLucky Invoice Tunnel Boot` 前先關閉收款。不得改接測試用 8787。

## 營運注意

- 發票 Gateway 跑在這台電腦，電腦關機或斷網期間付款的訂單會停在開票未完成或待人工核對，需到 Giveme 後台確認後人工處理。
- 正式 Gateway 程式由 `claw-lucky-day6/invoice-gateway` 執行，正式 Giveme 帳密在 `claw-lucky/invoice-gateway/.env`，這兩個位置不可移動。
- 正式與測試 Gateway 目前共用同一組 token。

## 正式首單（需另行同意）

建議用「Lucky 復古明信片」NT$120 + 運費 NT$60 = NT$180，由營運者本人刷卡。確認訂單變為已付款、同單出現發票號、藍新與 Giveme 金額一致，再到 `shop_manual_ship.html` 確認收件資料。
