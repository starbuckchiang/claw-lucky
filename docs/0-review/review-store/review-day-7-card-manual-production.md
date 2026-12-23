# Day 7 第一批：信用卡一次付清＋人工郵局寄件的正式部署準備

工作目錄：`claw-lucky-day6`，分支 `release/shop-card-manual-batch1`，沿用 PR #16。
Sandbox：`aqdjbssfczsmruntinne`。Production：`umtqpstacjdwxcvcirbl`。
正式 Gateway 主機沿用這台電腦，出口 IPv4 `114.32.172.191`。原本 `claw-lucky` worktree 未改。
PR #8 維持 OPEN，目標仍是 Day 1。超商物流留在 Day 2。未重送 `LUCK-261208-000001`。未補開舊已付款單。未做真實扣款，未開正式發票。

目前狀態：**尚未到達「可部署」**。正式後端未部署，Pages 未發布本分支，正式付款與開票未驗證。

## 盤點

| 項目 | 結果 |
| --- | --- |
| PR #16 | OPEN、MERGEABLE。本輪更新前 HEAD `5e4a47e` |
| `origin/main` | `3ad15d8` |
| GitHub Pages | `built`，來源 `main` `/`，commit `3ad15d8`，時間 2026-12-14。`https://starbuckchiang.github.io/claw-lucky/` |
| Pages `config.js` | 指向 Production `umtqpstacjdwxcvcirbl` |
| Pages `shop_manual_ship.html` | 404，本分支尚未合入 `main` |
| Sandbox Function | `shop-physical` v29、`shop-newebpay-mpg-notify` v21、`shop-newebpay-mpg-return` v18 |
| Production Function | 有 `shop-ops` v28。`shop-physical`、`shop-newebpay-mpg-notify`、`shop-newebpay-mpg-return` 皆 OPTIONS／GET 404 |
| 測試 Gateway | `127.0.0.1:8787`，`mode=test`，帳密與 token 已載入 |
| 正式 Gateway | `127.0.0.1:8788`，`mode=production`，帳密與 token 已載入。未授權 POST 回 401 |
| Sandbox HTTPS | 暫時 quick tunnel `https://course-diagnosis-plains-mono.trycloudflare.com`，健康檢查 `mode=test`。不能寫進正式 `INVOICE_GATEWAY_URL` |
| 正式固定 HTTPS | 尚未建立 |

正式開票程式讀有值的 `claw-lucky/invoice-gateway/.env`。Giveme 主機維持 `https://www.giveme.com.tw/invoice.do`。測試程序繼續用測試帳密。兩邊帳密都有值且不相同。值未記錄。

## 正式 Gateway 固定 HTTPS

已核對：本機沒有 `~/.cloudflared/cert.pem`，`cloudflared tunnel list` 無法列出命名 Tunnel。Cloudflare Dashboard 目前停在登入頁，看不到受管網域。因此還沒有可路由到 `127.0.0.1:8788` 的固定 hostname，也還沒有可從外部驗證的正式 HTTPS 入口。

缺項與設定位置：

1. Cloudflare 帳號登入：`https://dash.cloudflare.com/login`
2. 該帳號下可用的受管網域。目前 GitHub Pages 沒有自訂網域。
3. 這台電腦的 Tunnel 授權憑證：在本機執行 `cloudflared tunnel login`，產生 `~/.cloudflared/cert.pem`
4. 命名 Tunnel，以及把正式 hostname 指到 `http://127.0.0.1:8788`
5. 該 hostname 的 DNS
6. 完成後才可把 Production `INVOICE_GATEWAY_URL` 設成這個固定 HTTPS 網址

營運查看健康狀態：

- 測試：`GET http://127.0.0.1:8787/health`，應為 `mode=test`
- 正式：`GET http://127.0.0.1:8788/health`，應為 `mode=production`
- 重啟測試程序：在 `claw-lucky-day6` 執行 `node invoice-gateway/start-local.mjs`
- 重啟正式程序：在 `claw-lucky-day6` 執行 `node invoice-gateway/start-production.mjs`
- 未授權請求不得進入開票流程；本輪對 8788 的無 token POST 已回 401
- 驗證正式入口時只用健康檢查或無交易請求，不觸發正式 Giveme 開票

## 藍新端點與後台

程式已改成兩個環境各自使用正確主機：

- Sandbox：`https://ccore.newebpay.com/MPG/mpg_gateway`
- Production：`https://core.newebpay.com/MPG/mpg_gateway`
- 前端依 `SUPABASE_URL` 選擇主機。Production `config.js` 使用全域 `SUPABASE_URL`，不是 `window.SUPABASE_URL`
- Function 只在 `NEWEBPAY_ENV` 為 `sandbox` 或 `production` 時解析主機。Production 超商貨到付款維持關閉

Sandbox 補驗：待付款單 `LUCK-261223-000002` 仍 unpaid。結帳頁按鈕是「到藍新 Sandbox 信用卡一次付清」。`shop-physical` 回傳的 MPG 主機是 `ccore.newebpay.com`。未再進入付款頁，未刷卡。

程式預定的正式回呼與返回網址：

- Notify：`https://umtqpstacjdwxcvcirbl.supabase.co/functions/v1/shop-newebpay-mpg-notify`
- Return Function：`https://umtqpstacjdwxcvcirbl.supabase.co/functions/v1/shop-newebpay-mpg-return`
- 會員返回頁由 `SHOP_PUBLIC_ORIGIN` 組成 `shop_pay_return.html`

這三個正式網址目前因 Function 未部署而不可用。藍新正式後台 `https://www.newebpay.com/website/login/index` 本輪沒有可用的已登入畫面，本機也沒有正式後台登入資料。因此尚未核對：正式商店是否啟用信用卡一次付清、正式 MPG 商店設定、後台 Notify／Return URL。Sandbox 測試平台資料不能拿來當正式後台證據。

## Sandbox 補驗

| 項目 | 結果 | 證據 | 未完成原因 |
| --- | --- | --- | --- |
| 已通過的自動開票 | 沿用 | `LUCK-261223-000001`／`OR42390898`，會員訂單卡仍顯示發票號 | 未重開這張票 |
| 未付款不開票 | 通過 | `LUCK-261223-000002` unpaid，無發票號 | — |
| 一般會員不能出貨 | 通過 | 會員在 `shop_manual_ship.html` 送出後顯示沒有儲存；`LUCK-261223-000001` 仍是郵局／`TESTNOPARCEL2`／已出貨 | — |
| 管理員 UI 登錄寄件 | 未做 | Day 6 只有受控 RPC `TESTNOPARCEL2` | 本機沒有 Sandbox 管理員密碼。已知管理員信箱是營運帳號，測試會員不是管理員 |
| 藍新後台通知重送只開一次 | 未做 | 單元測試已覆蓋重送不開第二張 | 無法登入藍新 Sandbox／正式後台做重送 |
| 舊單不補開 | 沿用 | `LUCK-261207-000001`、`LUCK-261222-000001` 仍顯示開票未完成 | — |

`orders.html` 已加上 `shop_manual_ship.html` 入口。`gift.html` 三顆按鈕與蛋頭先生客服仍在。

## Production secrets 與 migration

Secrets 只報名稱是否存在，值未讀取。

已設定：`NEWEBPAY_ENV`、`NEWEBPAY_ENVIRONMENT`、`NEWEBPAY_MERCHANT_ID`、`NEWEBPAY_HASH_KEY`、`NEWEBPAY_HASH_IV`、`NEWEBPAY_NOTIFY_URL`、`NEWEBPAY_C2C_COD_ENABLED`、`SHOP_PUBLIC_ORIGIN`。

缺少：`INVOICE_GATEWAY_URL`、`INVOICE_GATEWAY_TOKEN`、`NEWEBPAY_RETURN_URL`。

Sandbox 已有 `INVOICE_GATEWAY_URL`、`INVOICE_GATEWAY_TOKEN`、`NEWEBPAY_RETURN_URL`。

Production 尚未套用、且第一批需要的 migration：

- `20261202000100_shop_physical_newebpay.sql`
- `20261203000100_shop_invoice.sql`
- `20261207000100_shop_invoice_review.sql`
- `20261207000200_shop_manual_card_ship.sql`
- `20261222000100_shop_admin_primitives.sql`
- `20261222000200_shop_card_manual_preserve_cart.sql`
- `20261222000300_shop_card_manual_idempotency_guard.sql`

這些會新增商城結帳、發票回寫、管理員人工出貨與購物車保留所需的資料表／函式。本輪沒有套用。

不要在第一批順便套用：`20261214000100_claim_watch_ad_reward.sql`、`20261030000100_approval_pending_checkout_exit.sql`、`20261101000100_monthly_amount_usd5.sql`。

正式 HTTPS Gateway、正式 MPG 後台與權限核對完成前，不在 Production 寫入發票 secrets，不套用上述 migration，不部署三個 Function。

## 回退

- Pages 維持 `3ad15d8`。若之後合入 `main` 造成公開結帳異常，把 Pages 回到 `3ad15d8`。
- 正式三個 Function 目前不存在，沒有已部署版本可回退。若之後部署，以來源 commit 重新部署前一版；在首次正式部署前，刪除或停用這三個 Function 即可回到現況。
- 正式 migration 一旦套用，不要用破壞性指令回滾。先停用結帳 Function，再另開修正 migration。
- Gateway：停掉 8788 正式程序後，正式開票會失敗，但不得因此改走測試 8787。

## 正式首單測試方案

合併 PR #16 會讓 GitHub Pages 從 `main` 發布本分支前端。屆時公開訪客會看到正式結帳頁。若同時已部署 Production `shop-physical`，就可能開始建立正式待付款單。因此現在不合入，等你確認開放收款時點。

建議首單（取得明確同意後才做）：

- 商品：正式 `good.html` 本輪列出「Lucky 復古明信片」NT$120、「吉祥物徽章」NT$180、「幻彩變色龍吊飾」NT$280。建議首單用未標示收藏解鎖的最低價商品「Lucky 復古明信片」NT$120。開放前再確認該帳號可購買
- 運費：固定人工郵局寄件 NT$60
- 總額：建議首單 NT$120 + NT$60 = NT$180
- 操作人：你本人或你指定的正式會員帳號
- 步驟：建立一筆正式待付款單 → 藍新正式信用卡一次付清 → 等可信 notify 把同一筆改成已付款 → 正式 Gateway 開票 → 會員訂單看得到發票號與待人工出貨
- 對帳：核對藍新交易、訂單金額、Giveme 發票金額與發票號
- 取消或退款：未付款可讓預約逾時；已付款未出貨依藍新正式後台取消／退款流程處理，並人工決定是否作廢發票
- 只有實際完成正式刷卡、可信 notify、同單發票回寫和會員查單，才可回報「正式付款與開票已驗證」

## 還需要你補的項目

1. 登入 Cloudflare，確認受管網域，並在這台電腦完成 `cloudflared tunnel login` 與命名 Tunnel。
2. 登入藍新正式後台，核對信用卡一次付清、正式 MPG、Notify／Return URL。
3. 提供 Sandbox 管理員登入方式，才能走 `shop_manual_ship.html` 畫面出貨。
4. 決定何時合併 PR #16、何時部署正式後端、何時開放正式收款。
5. 真實扣款與正式開票需另行同意。

正式商城：`https://starbuckchiang.github.io/claw-lucky/good.html`
正式結帳：`https://starbuckchiang.github.io/claw-lucky/shop_pay_checkout.html`
目前這兩個公開頁仍是 `main` `3ad15d8`，不是本分支。
