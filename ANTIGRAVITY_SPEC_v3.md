# 覺風物資管理與盤點系統 v3.0 — PWA 重構開發規格書（交辦 Antigravity 版）

- **專案名稱**：`WorkSpace\line-inventory-bot`（重構升級至 v3.0）
- **文件用途**：交辦 Antigravity 進行任務拆解、前後端分工開發與聯測
- **資料庫（維持既有）**：Google Sheets (`13J32Ewv0PVL8o6hEoJUCuK2Ur5pBEnHO90tdG7XxtC8`)、Google Drive、Gemini Multimodal API

---

## 1. 專案目標與拍板決策（不可違反之邊界）

* **架構升級**：前端全面重構為 **Vue 3 + TypeScript + Vite PWA**（支援「加入主畫面」，操作體驗對齊年長志工大字體、低思考成本需求）。
* **連線策略**：地下室有網路，預設全程連線盤點。**不做離線佇列、不存 IndexedDB 本地待傳清單**；網路瞬斷時僅做「防連點鎖定、明確錯誤提示、保留當前表單狀態供一鍵重試」。
* **身份驗證（脫鉤 LINE）**：取消對 `LINE_UID` 的強制綁定依賴。改採 **「姓名 ＋ 手機末 4 碼」一次性綁定**（若同名同末碼則要求完整 10 碼），由後端核發長效 `Session Token`（存於瀏覽器 `localStorage`）；支援手動「切換人員」。
* **後端過渡**：保留既有 Google Sheets（資料庫）與 Google Drive（圖檔），將 GAS 後端重構為 **統一契約之 `doPost` JSON API**（固定回傳 `{ ok, code, message, data }`）。
* **跨據點動態解析**：全面拔除程式碼中寫死的 `'大安覺風 地下1樓 小教室'` 與 `DA-004` / `DA-009` 硬判斷，所有據點、樓層、空間與層格資訊一律由 `LOC_MASTER` 與 `SUB_ZONE_DETAIL` 動態聯表解析。
* **精準更正與防呆**：拔除原本對 `STOCKTAKE_LOG.getLastRow()` 的覆蓋／刪除邏輯。所有盤點紀錄一律產生唯一 `logId`，更正與刪除必須攜帶 `logId` 與 `sessionToken`。

---

## 2. 系統架構與目錄分工建議

建議採 Monorepo 或雙資料夾清楚分離：

### `frontend/`（Vue 3 + TypeScript + Vite PWA）
* `src/api/`：統一 API Client（封裝 `fetch`、超時控制、Token 帶入、統一錯誤解析）。
* `src/utils/image.ts`：沿用既有瀏覽器端 Canvas 壓縮邏輯（最大寬度 `900px`、JPEG 品質 `0.65`）。
* `src/stores/`：志工身分狀態（`sessionToken`、`userId`、`userName`）、當前格位與盤點工作階段。
* `src/views/`：
  1. `BindView.vue`：極簡實名綁定頁（大字輸入框：姓名、手機末 4 碼）。
  2. `StocktakeView.vue`：格位掃碼直達／批次拍照盤點主頁（一圖多本、數量步進器與快捷鈕 `1/2/5/10`、現場補拍封面/版權頁、微調搜尋 Modal）。
  3. `InboundView.vue`：零庫存前置雙照建檔頁（封面必填＋版權頁/CIP 選填）。
  4. `LocationPickerView.vue`：無標籤時之備用階層選單（據點 → 樓層 → 空間 → 櫃位 → 層格）。

### `gas-backend/`（Google Apps Script V8）
* `1_Config.js`：統一環境變數、常數與 Gemini 候選模型清單（集中管理 `gemini-flash-lite-latest`、`gemini-3.5-flash-lite`、`gemini-3.8-flash`）。
* `2_ApiRouter.js`：統一 `doPost` JSON 入口（解析 `{ action, token, payload }`、路由分發、統一例外攔截與標準回應）。
* `3_AuthService.js`：實名雙重驗證、`Session Token` 簽發／校驗／撤銷。
* `4_Database.js`：保留 `withSpreadsheet`（悲觀鎖 `LockService`）與動態欄位解析 `getSheetColumnIndexes`；重構 `logId` 精準更正/刪除與跨據點動態查詢。
* `5_AiService.js`：收斂所有 Gemini Vision 呼叫，統一走三段模型容錯切換（含 `503`/`429` 退避重試）。
* `6_LabelGenerator.js`：產出 `SHELF_QR_LABELS` 工作表，將直達網址改指向 **新 PWA 部署網址**（不再指向舊 GAS `doGet` HTML）。
* `backfillBookMetadataFromImages.js`：維持既有批次補漏工具，改呼叫 `5_AiService.js`。
* *(LINE 降級為可選備援模組，不再作為驗證與主盤點閘道。)*

---

## 3. Google Sheets 資料表異動規格

僅做**最小增量擴充**，確保相容既有資料：

* **`USER_MASTER`**：新增 `SESSION_TOKEN`（選填，或改存獨立 `USER_SESSIONS` 工作表以支援同一志工多裝置登入）、`停用註記`（管理員勾選即撤銷裝置存取）。
* **`STOCKTAKE_LOG`**：保留既有欄位，`流水編號`（`logId`）改用唯一格式（如 `LOG-yyyyMMddHHmmss-XXXX`），避免併發重複與 `getLastRow()` 誤刪。
* **`SKU_MASTER`**：確認補齊程式碼已實際讀寫、但舊規格書遺漏的欄位——`內頁圖片URL`、`出版社`、`版次與年份`、`定價`。

---

## 4. GAS `doPost` API 契約清單

所有請求皆以 `POST`（建議 `Content-Type: text/plain;charset=utf-8` 裝載 JSON 字串，避開 GAS 跨網域 CORS 預檢問題）送出：

```json
{
  "action": "string",
  "token": "string | null",
  "payload": {}
}
```

統一回應格式：

```json
{
  "ok": true,
  "code": "OK",
  "message": "成功說明或錯誤提示",
  "data": {}
}
```

### 核心 `action` 清單

| `action` | 需 Token | 說明 |
| :--- | :---: | :--- |
| `auth.bind` | 否 | 傳入 `{ name, phone }`，回傳 `{ token, userId, userName, dept, title }`（遇同名同末碼回 `code: "NEED_FULL_PHONE"`）。 |
| `auth.me` | 是 | 驗證當前 Token 是否有效並回傳志工基本資料。 |
| `loc.resolve` | 是 | 傳入 `{ cellCode }` 或手寫短碼 `{ shortCode }`，動態聯表回傳完整據點/樓層/空間/櫃位/層格顯示名稱。 |
| `loc.tree` | 是 | 依層級查詢 `LOC_MASTER` 與 `SUB_ZONE_DETAIL`（供手動選櫃備用）。 |
| `sku.categories` | 是 | 取得 `CATEGORY_MASTER` 清單。 |
| `sku.search` | 是 | 關鍵字／ISBN／作者評分搜尋 `SKU_MASTER`。 |
| `sku.create` | 是 | 零庫存建檔（含純數字 ISBN 與 `normalizeTitle` 去重補齊）。 |
| `ai.analyzeInboundDual` | 是 | 上傳封面＋版權頁 Base64 至 Drive，回傳 AI 雙照比對結果與圖片 URL。 |
| `ai.analyzeStocktake` | 是 | 盤點多物辨識，回傳辨識清單與各自對齊之 `SKU_MASTER` 候選。 |
| `stock.updateCover` | 是 | 盤點現場補拍封面並更新 `SKU_MASTER`。 |
| `stock.updateCip` | 是 | 盤點現場補拍版權頁，更新圖片與出版社/版次/定價/條碼。 |
| `stock.batchSubmit` | 是 | 批次寫入 `STOCKTAKE_LOG` 與 `CURRENT_STOCK`，回傳每筆建立之 `logId`。 |
| `stock.correct` | 是 | 依 `logId` 精準更正品名或數量（取代 `correctLast*`）。 |
| `stock.delete` | 是 | 依 `logId` 精準刪除紀錄並還原庫存（取代 `deleteLastRecord`）。 |

---

## 5. 驗收標準（Definition of Done）

1. **免 LINE 獨立運作**：全新無痕視窗輸入「姓名＋手機末 4 碼」完成綁定，重整頁面免再登入；直接掃描書架 QR Code 能自動帶入 `cell` 並顯示正確的 `人員編號` 與動態解析之空間名稱。
2. **併發更正安全**：雙裝置同時送出盤點後，A 裝置對自己剛才那筆執行更正或刪除，不得影響 B 裝置的紀錄。
3. **跨據點相容**：新增或切換非大安據點之 `cell_code`（如北投、新竹），畫面標題不得出現寫死之「大安覺風 地下1樓 小教室」。
4. **網路異常防呆**：斷網或 API 逾時情況下，送出按鈕不可無限連點，畫面須顯示清楚繁體中文錯誤訊息並保留目前辨識結果與數量供一鍵重試。

---

## 6. 附錄：舊版（v2.1.0）盤點摘要與重構對照

| 項目 | 舊版 (v2.1.0) 現況 | 新版 (v3.0) 調整 |
| :--- | :--- | :--- |
| 前端技術 | GAS `Index.html` (`google.script.run`) | Vue 3 + TypeScript + Vite PWA (`fetch`) |
| 身份驗證 | 強制綁定 LINE `LINE_UID` | 姓名 + 手機末 4 碼 → 長效 `Session Token` |
| 離線策略 | 無 | 明確不做離線佇列，僅強化防連點與重試提示 |
| 空間名稱 | 多處寫死「大安覺風 地下1樓 小教室」 | 全面由 `LOC_MASTER` / `SUB_ZONE_DETAIL` 動態解析 |
| 紀錄更正/刪除 | 直接操作 `STOCKTAKE_LOG.getLastRow()` | 改為攜帶唯一 `logId` 精準定位 |
| AI 模型備援 | 分散於多處且部分寫死單一模型 | 收斂至 `5_AiService.js` 統一三段容錯切換 |