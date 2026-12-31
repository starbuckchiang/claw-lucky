# Day 8 會員取消訂單、退款與逾時自動釋庫

範圍：信用卡一次付清＋郵局寄件。分支 `feat/shop-day8-cancel-refund`。
只在 Sandbox `aqdjbssfczsmruntinne` 實作與驗收，Production `umtqpstacjdwxcvcirbl` 本輪未變更。

## 功能

所有狀態檢查都在 `supabase/migrations/20261231000200_shop_cancel_refund.sql`，不需要重新部署 Edge Function 或新增 secrets。

### 未付款訂單

- 會員在「我的訂單」按「取消訂單」。後端確認登入、訂單歸屬與當下狀態。
- 從未開過藍新付款頁，或付款頁已失效：立即取消並釋放庫存。
- 付款頁仍有效：顯示「取消處理中」，隱藏「繼續付款」，並暫停該會員建立新的付款單。藍新已發出的付款頁無法撤回，所以要等付款頁失效（最長約 18 分鐘）後由排程結案。
- 排程：pg_cron 工作 `shop-release-unpaid-orders`，**每 1 分鐘**執行 `sweep_shop_unpaid_orders()`。未付款訂單預留 30 分鐘。
- 取消、排程、結帳與付款通知都鎖同一筆訂單，並以 `stock_released_at` 確保只釋庫一次。
- 已取消、取消處理中或已結案的訂單收到付款成功通知：保留金流紀錄、釋放庫存、不開票、不出貨，轉入管理員的待對帳清單。這取代 Day 7「逾時入帳後重新扣庫存」的做法。

### 已付款訂單

1. 會員對未出貨訂單填寫原因並「申請取消」，出貨隨即暫停。同一筆訂單只會建立一件申請。
2. 管理員在 `shop_manual_ship.html` 的「取消與退款」審核。核准時要核對實際出貨狀況並決定是否回補庫存；駁回時要填原因，訂單回到出貨清單。
3. 管理員到藍新後台取消授權或退款，再回來登記結果。商城原本沒有自動退款，這裡只做登記。
4. 登記「退款成功」必須勾選已確認、交易序號相符、金額等於實收全額，並填對帳參考資訊。此時才顯示「已退款」並回補庫存。
5. 管理員到 Giveme 後台作廢或開立折讓後登記結果。退款與發票都處理完才結案。進入退款後，會員頁與管理頁的發票欄改顯示處理結果。已結案的案件可在管理頁「最近結案」查看（最近 20 筆）。

申請取消與出貨鎖同一筆訂單，只有一邊會成功。處理中的訂單也不會再自動開票。每一步管理操作都寫入 `admin_audit_log`。
`shop_order_cases` 不開放直接讀寫，會員只能透過 RPC 查看自己的案件。

營運規則：每筆訂單只能申請一次，駁回後改由客服處理；只支援全額退款；已出貨訂單顯示客服信箱與電話。

## Sandbox 驗收

本機預覽：`http://localhost:5588/orders.html`、`http://localhost:5588/shop_manual_ship.html`。
在 `claw-lucky-day6` 執行 `node supabase/.temp/d8-preview.mjs` 啟動，需用 Sandbox 帳號登入。

| 項目 | 測試單號 | 方式 | 結果 |
| --- | --- | --- | --- |
| 未付款立即取消 | `LUCK-261231-000011` | 瀏覽器 | 已取消，庫存恢復 |
| 付款頁有效時取消 | `LUCK-261231-000012` | 開啟藍新 Sandbox 付款頁後取消，再把失效時間調早 | 先顯示「取消處理中」，排程隨後結案並釋庫 |
| 逾時自動釋庫 | `LUCK-261231-000010` | 單件商品，把預留期限調早 | 沒有新的結帳，排程讓庫存由 0 回到 1 |
| 併發取消與跨帳號 | `LUCK-261231-000001` | 4 個請求同時送出 | 只釋庫一次；他人與未登入者被拒 |
| 取消後晚到付款 | `LUCK-261231-000001` | 受控通知，送兩次 | 只建一件對帳案，不扣庫存、不開票，之後完成退款登記 |
| 取消處理中收到付款 | `LUCK-261231-000013` | 受控通知 | 結帳被擋；入帳後釋庫並轉對帳 |
| 同時出貨與申請取消 | `LUCK-261231-000002`～`000007` | 6 輪併發 | 每輪只有一邊成功（出貨 3、取消 3） |
| 重複申請、權限、駁回 | `LUCK-261231-000008` | 3 個請求同時送出 | 只建一件；出貨被擋；他人看不到；會員不能用管理功能；駁回後恢復出貨 |
| 完整退款流程 | `LUCK-261231-000009` | 藍新 Sandbox 實付 NT$90（`SP03126b36f7ea4f4db41f`／`26123110235405534`），退款與發票為受控登記 | 已申請取消 → 退款處理中 → 已退款；未確認、未勾選、金額不符都不會變成已退款；庫存回補一次，重送無效；登記發票作廢後結案 |
| 一般出貨 | `LUCK-261231-000004` | 瀏覽器 | 照常可登記出貨 |

自動測試：`node --test "js/shop/__tests__/*.test.js" "supabase/migrations/__tests__/*.test.js"` 214 項通過。
資料庫測試：在 Sandbox 執行 `supabase db query --linked --file supabase/tests/shop-cancel-refund.sql`，出現 `SHOP_CANCEL_TESTS_PASSED` 即通過，資料會全部回復。不要在 Production 執行。

## 手動端到端驗收（2026-12-31，已確認）

訂單 `LUCK-261231-000014`（`SP9694c9bd035d481da6f3`），從商城加入購物車並經正常結帳入口，以藍新 Sandbox 測試卡付款 NT$90（商品 NT$30＋運費 NT$60），由付款通知改為已付款。之後由驗收者手動完成申請取消、審核、藍新後台操作與結果登記。

- 藍新請款前取消授權實測通過，後台顯示「已取消授權」，交易序號 `26123110415505637` 與網站紀錄一致。
- 站內登記全額退款 NT$90，對帳參考資訊 `680932 2026-12-31 10:41:55`。
- 庫存 5 → 4 → 5，只回補一次。
- 發票已確認未開立，案件已結案。
- 會員頁顯示「已退款」及退款金額 NT$90。

這筆測試尚未驗證：

- 請款後退款。
- 已開立發票的後續處理（作廢或折讓）。

## 缺少的外部實測證據

- 藍新請款後的實際退款：目前只實測請款前取消授權。
- Giveme 測試發票開立與作廢：測試帳號回覆「簽名效驗失敗」，所以改用受控發票號 `ZZ00000008`。
- 藍新實際送出的晚到付款通知：改用受控通知驗證。

## 正式部署（需另行同意）

先套用資料庫，再合併前端。順序相反時，管理頁會暫停顯示出貨清單。

1. 在 Production 確認 `20261230000200` 與 `20261231000100` 已套用，並查看 `orders` 沒有限制狀態值的 CHECK 約束、`pg_cron` 可用。
2. 查看現有未付款的郵局寄件訂單。已逾時的會在套用後一分鐘內結案。
3. 在單一交易中套用 `20261231000200_shop_cancel_refund.sql`，寫入 `supabase_migrations.schema_migrations`，並執行 `NOTIFY pgrst, 'reload schema';`。不要用 `supabase db push`，以免帶入未上線的 migration。
4. 確認 `cron.job` 有 `shop-release-unpaid-orders`，且 `cron.job_run_details` 為 `succeeded`。
5. 合併 PR，等 GitHub Pages 發布。
6. 用管理員帳號開啟 `shop_manual_ship.html`，確認案件與出貨清單都能載入。

## 回退

1. 只停用會員入口（建議先做）：

   ```sql
   REVOKE EXECUTE ON FUNCTION public.cancel_my_unpaid_shop_order(UUID) FROM authenticated;
   REVOKE EXECUTE ON FUNCTION public.request_my_shop_cancellation(UUID, TEXT) FROM authenticated;
   ```

   管理員仍可處理既有案件，排程與出貨防護照常運作。要恢復時再 `GRANT EXECUTE ... TO authenticated`。
2. 停止排程：`SELECT cron.unschedule('shop-release-unpaid-orders');`。之後逾時單會在下一次有人結帳時釋放。
3. 前端：先處理完未結案的案件，再在 `main` 執行 `git revert -m 1 <merge commit>`。舊版管理頁會列出處理中的訂單，但資料庫仍會擋下出貨。
4. 完整還原資料庫函式前，確認沒有未結案的 `shop_order_cases`，也沒有 `cancel_state = 'cancel_pending'` 的訂單。然後重新執行：
   - `20261230000200_shop_card_manual_payment_window.sql` 全部；
   - `20261230000100_shop_card_manual_launch_guards.sql` 的 `claim_shop_invoice`；
   - `20261207000200_shop_manual_card_ship.sql` 的 `admin_ship_shop_manual` 與 `release_shop_physical_stock`。
5. 保留 `shop_order_cases` 與新增欄位，供對帳查核。
