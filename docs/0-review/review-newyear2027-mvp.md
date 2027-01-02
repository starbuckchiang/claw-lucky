# review-newyear2027-mvp.md

驗收日期：2027-01-02  
狀態：**Preview 驗收，尚未合併 main，未發布正式站**

## 1. 任務摘要

為神奇蝸牛 × Claw Lucky 製作一頁式 2027 羊年紅包交換所 MVP。

- 活動名稱：羊年紅包交換所
- 主標語：你給我好運，我送你幸福
- 活動期間：2027/02/01～2027/02/21
- 建議正式網址：`https://magic-snail.tw/newyear2027`（本次未部署）

## 2. 唯讀架構檢查（實作前）

### 2.1 神奇蝸牛官網

- 公開站：`https://magic-snail.tw`（台北住宅包租代管 / 租約線上簽）。
- 對應 Repository：`starbuckchiang/rental-lease-contract`（Next.js 16 + React 19 + Supabase）。
- 官網 `src/app/page.tsx` 為「住好租約」首頁；`layout.tsx` metadata 標題為「住好租約」。
- 本次**未修改**該 Repository、未新增 `/newyear2027` route、未部署正式站，以免影響租約與租賃代管。

### 2.2 Claw Lucky

- Repository：本 repo `starbuckchiang/claw-lucky`。
- 技術：靜態 HTML / CSS / JS，GitHub Pages。
- 無 Next.js bundler；`package.json` 的 `npm test` 為 placeholder。
- 未發現 gtag / GA / Plausible / Mixpanel 等已啟用事件追蹤。
- 既有金流、Supabase、Edge Functions、藍新、PayPal、商城、訂閱均未改動。

### 2.3 「送出好運」商品入口

指定連結：

`https://starbuckchiang.github.io/claw-lucky/claw-lucky-home.html`

實測 HTTP 200，title 為「Claw Lucky｜抽一份好運，帶走專屬幸運桌布」，且該頁有正式 canonical / SEO，為目前已上線的品牌入口。

其他候選（僅記錄，本次未改用）：

| 頁面 | 狀態 | 說明 |
|---|---|---|
| `claw-lucky-home.html` | 已上線、可索引 | **本次採用**，品牌官網入口 |
| `free.html` | `noindex,nofollow` | 免費體驗導覽，非正式對外 landing |
| `gacha.html` | 遊戲本體 | 更偏操作，但不是品牌官網 |

## 3. 實作範圍

獨立開發分支：`feat/newyear2027-mvp`  
只新增檔案，**未修改** `main`、既有首頁、導覽列、Supabase、Edge Functions、金流。

### 修改檔案清單（全部為新增）

- `newyear2027.html`
- `css/pages/newyear2027.css`
- `js/newyear2027.js`
- `images/newyear2027/hero-exchange.jpg`
- `images/newyear2027/og-image.png`（1200 × 630）
- `images/newyear2027/wallpaper-2027.png`（1080 × 1920）
- `images/newyear2027/logo.svg`
- `images/newyear2027/ingot.svg`
- `images/newyear2027/packet.svg`
- `docs/0-review/review-newyear2027-mvp.md`

## 4. 頁面區塊

| 區塊 | 實作 |
|---|---|
| A Hero | 神奇蝸牛 MAGIC SNAIL、2027 丁未羊年、羊年紅包交換所、你給我好運，我送你幸福；蝸牛與綿羊交換紅包主視覺 |
| B 收紅包 | 給蝸牛紅包／送出好運 → Claw Lucky 官網；無付款、無訂單 |
| C 發紅包 | CSS 拆紅包動畫、金色亮片、桌布預覽、免費下載；`localStorage` key `newyear2027_redpacket_opened` |
| D 分享 | LINE、`navigator.share`（支援時顯示）、複製活動連結 |
| E Footer | 公司名、Claw Lucky、活動期間、活動辦法（可展開）、隱私權政策、返回官網 |

免費紅包文案已寫明：**數位桌布，不是現金，也不涉及抽獎。**

## 5. SEO 與追蹤

- Title / Description / OG title / OG description / OG image 已寫在靜態 HTML。
- 本 Preview 頁固定 `noindex,nofollow`。搜尋引擎不一定執行 JS，因此不以瀏覽器改 robots / canonical / OG。
- 分享按鈕（LINE、Web Share、複製）仍依目前 hostname 決定網址：測試用當前頁，正式 host 用 `https://magic-snail.tw/newyear2027`。
- 正式上線時須改靜態 HTML：拿掉 noindex、加上 canonical `https://magic-snail.tw/newyear2027`，並把 `og:url` / `og:image` / `twitter:image` 換成正式網址。
- 既無流量分析工具。事件以 `dataLayer.push` 送出，若未來有 `gtag` 會一併轉送：
  - `newyear_page_view`
  - `newyear_send_redpacket_click`
  - `newyear_open_redpacket`
  - `newyear_wallpaper_download`
  - `newyear_share_click`（`method`: `line` / `native` / `copy`）
- 未新增後端或付費追蹤服務。

## 6. 實際測試結果

本機靜態伺服器：`python3 -m http.server 8080 --bind 127.0.0.1`  
測試 URL：`http://127.0.0.1:8080/newyear2027.html`  
瀏覽器：Playwright + 系統 Chrome。

| 條件 | 結果 |
|---|---|
| 375px | 無水平捲動（scrollWidth = 375） |
| 390px | 無水平捲動 |
| 768px | 無水平捲動 |
| 1440px | 無水平捲動 |
| Console Error | 無 |
| 收紅包按鈕 | 導向 `https://starbuckchiang.github.io/claw-lucky/claw-lucky-home.html` |
| 發紅包動畫 | 封口向後打開，金色亮片，顯示恭喜文案與預覽 |
| 桌布下載 | Playwright download 事件成功，檔名 `magic-snail-2027-sheep-year-wallpaper.png`，1,554,433 bytes，1080 × 1920 PNG |
| 重新整理後仍可領取 | `localStorage` 保留，下載按鈕仍在 |
| LINE 分享 | `https://line.me/R/msg/text/?` + 文案與測試 URL |
| 複製連結 | 顯示「已複製活動連結」 |
| 手機原生分享 | headless Chrome 無 `navigator.share`，按鈕隱藏（符合規格） |
| 測試頁 noindex | `<meta name="robots" content="noindex,nofollow">` |
| 既有頁面 | `index.html`、`claw-lucky-home.html`、`gacha.html`、`subscription.html`、`good.html`、`privacy.html` 仍 200 |
| 真實付款／訂單 | 無 |

`js/newyear2027.js` 通過 `node --check`。本 repo 無前端 bundler build；靜態頁可直接提供。

## 7. Git

- Branch：`feat/newyear2027-mvp`
- Feature commit：`978db16372955f6a44f9d31c8850f806ccaaa077`
- Head：`2afea12cac1eadcc132770c1a55cd8d71c59d442`
- PR：https://github.com/starbuckchiang/claw-lucky/pull/22

## 8. 尚未完成／正式上線前必做

1. **正式網址**：在 `magic-snail.tw`（Next.js 官網）掛 `/newyear2027` 或反向代理到本頁。本次依「不部署正式站、不影響租約」未改官網 repo。
2. **素材替換**：Hero、OG、桌布為測試版原創 3D 吉祥物，頁面已標「測試版」。正式上線前須換成品牌核定檔。
3. **Logo**：官網無獨立點陣 logo 檔，本次使用自行繪製 SVG 蝸牛標誌 + 既有「福」字風格。
4. **流量分析**：確認正式站現有工具後，接上上述五個事件。
5. **SEO 靜態值**：正式上線須拿掉 `noindex`、加上 canonical，並把 OG／Twitter 圖與網址改成 `https://magic-snail.tw/newyear2027`。
6. **GitHub Pages**：合併後測試路徑為 `https://starbuckchiang.github.io/claw-lucky/newyear2027.html`。本次不得合併。
7. **Web Share API**：需在真實手機瀏覽器再點一次「手機分享」。

## 9. 截圖與錄影（本機驗收產物）

- 手機完整頁：`/opt/cursor/artifacts/ny_mobile_375_final.png`
- 電腦完整頁：`/opt/cursor/artifacts/ny_desktop_1440_final.png`
- 拆紅包前：`/opt/cursor/artifacts/ny_redpacket_before_v2.png`
- 拆紅包後：`/opt/cursor/artifacts/ny_redpacket_after_v2.png`
- 複製連結：`/opt/cursor/artifacts/ny_copy_link.png`
- 操作錄影：`/opt/cursor/artifacts/walkthrough_newyear2027_flow.webm`、`/opt/cursor/artifacts/walkthrough_open_redpacket.webm`
