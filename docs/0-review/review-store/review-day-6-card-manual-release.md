# Day 6 第一批：信用卡一次付清＋人工郵局寄件

工作目錄：`claw-lucky-day6`，分支 `release/shop-card-manual-batch1`，基底 `origin/main` @ `3ad15d8`。
Sandbox：`aqdjbssfczsmruntinne`。Production：`umtqpstacjdwxcvcirbl`（本輪只讀）。
Sandbox 測試網址：本機 `http://localhost:5588`，預覽 `config.js` 指向 Sandbox。正式 Pages 不能當 Sandbox 驗收。
正式 `config.js` 仍指向 Production。`gift.html` 仍保留「回抽吉祥物」「請羊駝喝杯咖啡」「製作幸運桌布」。商城頁保留蛋頭先生客服。

PR #8 維持 OPEN，目標仍是 Day 1，本輪不合入。超商物流留在 Day 2。未重送 `LUCK-261208-000001`。未補開舊已付款單 `LUCK-261207-000001`、`LUCK-261222-000001`。未使用正式 Giveme 憑證測 Sandbox。

## 發票三段

| 項目 | 結果 | 方式 | 說明 |
| --- | --- | --- | --- |
| Day 3 獨立 Giveme 開票 | 通過 | 實測（沿用） | `OR42390675`，NT$2，載具 `LUCK-261207-900001`。未關聯商城訂單，未回填。 |
| 本輪商城訂單自動開票 | 通過 | 實測 | 新單 `LUCK-261223-000001` 付款成功後開出 `OR42390898`，回寫同一筆訂單。Giveme 查詢 `totalFee=90`。 |
| 正式開票準備 | 未就緒 | 唯讀盤點 | 營運已確認：gateway 主機沿用這台電腦，出口 IPv4 `114.32.172.191`，不更換。正式 Giveme 與測試同一主機 `https://www.giveme.com.tw/invoice.do`，只有登入帳密不同。Production 仍沒有 `INVOICE_GATEWAY_URL`／`INVOICE_GATEWAY_TOKEN`，沒有商城 MPG Function。目前 HTTPS 入口是暫時 Cloudflare quick tunnel，不能當正式 `INVOICE_GATEWAY_URL`。正式開票改讀本機有值的 `claw-lucky/invoice-gateway/.env`，開票主機仍是 `https://www.giveme.com.tw/invoice.do`。 |

## Sandbox 部署

- Function：`shop-physical` v28、`shop-newebpay-mpg-notify` v20、`shop-newebpay-mpg-return` v17。
- Secrets 名稱已設定：`INVOICE_GATEWAY_URL`、`INVOICE_GATEWAY_TOKEN`。值不記錄。
- Gateway：本機 `127.0.0.1:8787`，`GIVEME_API_MODE=test`，經 HTTPS quick tunnel 供 Sandbox 呼叫。出站 IPv4 `114.32.172.191`。
- Migration 已套用 Sandbox：`20261202000100`、`20261203000100`、`20261207000100`、`20261207000200`、`20261222000100`、`20261222000200`、`20261222000300`。

呼叫路徑：藍新 MPG notify → `shop-newebpay-mpg-notify` → `applyMpgNotify` 寫入 paid → `attemptInvoiceAfterPayment` → HTTPS gateway + Bearer token → Giveme `addB2C` → `complete_shop_invoice` 回寫 `invoice_no`。

## 驗收表

| 項目 | 環境 | 方式 | 測試單號 | 結果 | 證據 | 未驗原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 商城自動開票端到端 | Sandbox | 藍新 Sandbox 實測 | `LUCK-261223-000001` / `SP9493e7c3e510492cb9e2` / `OR42390898` | 通過 | 商品 NT$30 + 運費 NT$60 = NT$90；notify 後 paid；發票 issued／settled | — |
| Giveme 查詢開票金額 | Sandbox 測試帳 | 實測 query | `OR42390898` | 通過 | success，金額 90，日期 2026-12-23 | 未登入 Giveme 網頁後台 |
| 未付款不開票 | Sandbox | 實測 | `LUCK-261223-000002` | 通過 | unpaid，`invoice_no` 空，`pending_day3` | — |
| 成功通知重送只開一次 | 單元／受控 | 單元測試 | — | 通過 | `a repeated paid notify does not issue a second invoice` | 未做藍新後台重送實測 |
| 開票失敗仍維持已付款 | 單元 | 受控 | — | 通過 | 失敗可重試且不另開第二張號碼 | 本輪新單未製造 live 開票失敗 |
| timeout 不盲目重送 | 單元 | 受控 | — | 通過 | timeout 進入 review | 本輪 live 未遇到 timeout |
| 舊單不補開 | Sandbox | 查 DB | `LUCK-261207-000001`、`LUCK-261222-000001` | 通過 | 仍 `failed`／`gateway_not_configured`，無發票號 | — |
| unpaid 建立不清空購物車 | Sandbox | 實測 | `LUCK-261223-000002` | 通過 | 建立後購物車仍數量 1 | — |
| 離開 MPG 後購物車仍在 | Sandbox | 實測 | `LUCK-261223-000002` | 通過 | Sandbox MPG 無取消鈕；離開後仍 unpaid，購物車數量 1 | 未收到藍新取消通知 |
| 結帳重試同一 unpaid 單 | Sandbox | 實測 | `LUCK-261223-000002` | 通過 | 重整與再送出仍同一單 | — |
| 付款後再買產生新單 | Sandbox | 實測 | `LUCK-261223-000002` | 通過 | 已付款單之後新結帳得到新訂單號 | — |
| 付款成功只清已買數量 | Sandbox | 實測 | `LUCK-261223-000001` | 通過 | 結帳期間加到 2，付款後剩 1 | — |
| 會員「已付款／待人工出貨」 | Sandbox | 瀏覽器 | `LUCK-261223-000001` | 通過 | 付款當下訂單卡與返回頁顯示該文案與發票號 | 之後受控登錄測試出貨，文案改為已出貨 |
| 返回／重整／手機／桌面 | Sandbox | 瀏覽器 | `LUCK-261223-000001` | 通過 | 返回頁重讀伺服器已付款、運費、發票；390 與桌面訂單卡一致 | — |
| CVS 舊單不標成郵局 | Sandbox | 瀏覽器 | `LUCK-261222-000005` | 通過 | 狀態「已取貨收款」，無郵局寄件欄 | — |
| 一般會員不能出貨 | Sandbox | 瀏覽器 | `LUCK-261223-000001` | 通過 | 會員送出後未儲存；物流號未被改寫 | — |
| 管理員人工寄件登錄 | Sandbox | 受控 admin RPC | `LUCK-261223-000001` | 通過 | 郵局／`TESTNOPARCEL2`／已出貨 | 未用管理員帳號走 UI；未實際交寄 |
| 正式 Function／Pages | Production | 唯讀 | — | 未部署 | `shop-physical`、`shop-newebpay-mpg-notify` OPTIONS 404；Pages 無 `shop_manual_ship.html` | 本輪不切正式端點 |
| 正式收款／真實扣款 | Production | — | — | 未做 | — | 未獲真實扣款同意，且正式條件未齊 |

## Production 唯讀盤點

- Pages `3ad15d8`：`shop_pay_return.html`、`shop_pay_checkout.html` 200；`checkout.html` 404；`config.js` 指向 `umtqpstacjdwxcvcirbl`。
- Function：有 `shop-ops` v28、藍新訂閱／贊助 Function；沒有 `shop-physical`、`shop-newebpay-mpg-notify`、`shop-newebpay-mpg-return`。
- Secrets 名稱：有 `NEWEBPAY_ENV`、`NEWEBPAY_MERCHANT_ID`、`NEWEBPAY_HASH_KEY`、`NEWEBPAY_HASH_IV`、`NEWEBPAY_NOTIFY_URL`、`SHOP_PUBLIC_ORIGIN`。沒有 `INVOICE_GATEWAY_URL`、`INVOICE_GATEWAY_TOKEN`、`NEWEBPAY_RETURN_URL`。值未讀取。
- 正式信用卡一次付清資格與正式 MPG 商店後台：未登入藍新正式後台，未驗。
- 固定 IP gateway 主機：營運確認沿用目前這台電腦，不更換。出口 IPv4 仍是 `114.32.172.191`。本機 gateway 目前在 `127.0.0.1:8787`，且只載入測試帳密、`GIVEME_API_MODE=test`。
- 正式 Giveme 主機：營運確認與測試相同，`https://www.giveme.com.tw/invoice.do`。程式已固定呼叫這個主機。差別只在正式登入帳密。
- 正式帳密來源：營運確認改用有值的 `claw-lucky/invoice-gateway/.env`。三個欄位都有值，且與測試檔不同。值未記錄。Sandbox 繼續只用測試帳密。
- HTTPS 呼叫路徑：Sandbox 目前走 `https://course-diagnosis-plains-mono.trycloudflare.com`。這是暫時 quick tunnel，網址會變，不能寫進正式 `INVOICE_GATEWAY_URL`。正式仍需要這台主機上的固定 HTTPS 位址。
- 回退：維持 Pages `3ad15d8`。正式商城 Function 尚未部署，沒有正式切換可回退。
- 前端 `shop-pay.js` 與 Function `readSandboxConfig` 仍只允許 Sandbox `ccore.newebpay.com`。正式切換需要另一次明確改動。

## 第一批是否可以正式部署

不可以。Sandbox 已走完「信用卡付款 → 自動開票 → 發票號回寫同一筆訂單」，購物車、重試識別碼、會員文案與人工寄件也已補上。營運已確認 gateway 主機不更換、正式 Giveme 與測試同一主機。正式站仍缺商城 Function、正式 migration、這台主機上的固定 HTTPS 入口、正式發票 secrets、正式 MPG／Return 設定，以及把 Sandbox 鎖定改成正式端點的發布決定。正式 Giveme 帳密已指定使用有值的 `invoice-gateway/.env`。這些完成前，不建立正式訂單，也不做真實扣款。
