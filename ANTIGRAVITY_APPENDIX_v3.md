# 覺風物資管理與盤點系統 v3.0 — 開發補強附件全集

- **對應主規格書**：`ANTIGRAVITY_SPEC_v3.md`
- **文件用途**：提供完整 API 契約、錯誤碼字典、既有 GAS 遷移對照表、試算表健檢清單、長輩友善 UI/UX 規範、現場 UAT 驗收腳本與分期上線／回滾計畫。

---

## 附件一：GAS `doPost` 完整 API 契約與錯誤碼字典

### 1. 傳輸與防呆規範
* **請求格式**：一律使用 `POST`，`Content-Type: text/plain;charset=utf-8`，Body 為 JSON 字串 `{ "action", "token", "clientRequestId", "payload" }`，前端 `fetch` 設定 `redirect: 'follow'` 以相容 GAS Web App 302 轉址並避開 CORS 預檢。
* **冪等防重（`clientRequestId`）**：所有寫入型 Action（`sku.create`、`stock.batchSubmit`、`stock.correct`、`stock.void`）必須帶入前端產生的 UUID；GAS 端以 `CacheService.getScriptCache()` 快取已處理結果（TTL 120 秒），避免網路瞬斷重試造成重複扣帳或重複寫入。
* **單次請求逾時與影像壓縮**：前端沿用既有 Canvas 壓縮（最大寬度 `900px`、JPEG 品質 `0.65`），單次 `fetch` 前端超時設為 `30 秒`；`ai.analyzeInboundDual` 若同時傳封面＋版權頁，建議兩張總 Base64 控制在 `1.5 MB` 內，避免觸發 GAS 執行逾時。

### 2. 統一回應格式與錯誤碼字典
```json
{ "ok": true, "code": "OK", "message": "操作成功", "data": {} }
```

| 錯誤碼 (`code`) | 觸發情境 | 前端標準處理 |
| :--- | :--- | :--- |
| `OK` | 執行成功 | 正常渲染資料 |
| `UNAUTHORIZED` | Token 缺失、過期或格式錯誤 | 清除本地 Token，導回 `BindView` |
| `USER_DISABLED` | `USER_MASTER` 已勾選停用註記 | 清除本地 Token，提示「帳號已停用，請洽管理員」 |
| `NEED_FULL_PHONE` | 姓名＋末 4 碼命中多筆志工 | 保留姓名，展開「請輸入完整 10 碼手機」提示 |
| `USER_NOT_FOUND` / `PHONE_MISMATCH` | 姓名不存在或手機不符 | 紅字大字提示，不清空姓名欄 |
| `AMBIGUOUS_SHORT_CODE` | 跨據點出現相同短碼（如北投與大安都有 `B1-S1`） | 彈出據點選擇清單讓志工點選 |
| `LOC_NOT_FOUND` / `SKU_NOT_FOUND` | 查無格位或品項 | 顯示明確提示並提供「手動選櫃 / 微調搜尋」入口 |
| `LOG_NOT_FOUND` / `LOG_FORBIDDEN` | 找不到 `logId` 或該筆非本人操作（且非管理員） | 禁止修改並提示原因 |
| `LOCK_TIMEOUT` | `LockService` 等待逾時（10 秒） | 提示「目前多人同時寫入，請再按一次送出」，保留畫面資料 |
| `AI_UNAVAILABLE` | 三段 Gemini 模型皆失敗或逾時 | 盤點模式改導向手動搜尋；建檔模式展開空白表單供手填 |
| `VALIDATION_ERROR` | 缺必填欄、數量 `< 0` | 標示欄位錯誤 |

### 3. 核心 Action 契約範例（關鍵 6 支）

#### `auth.bind`（實名一次綁定）
* **Request**：
```json
{
  "action": "auth.bind",
  "token": null,
  "payload": { "name": "王小明", "phone": "5678", "deviceLabel": "iPhone Safari" }
}
```
* **Response**：
```json
{
  "ok": true,
  "code": "OK",
  "message": "認證成功",
  "data": {
    "token": "st_9f8a...",
    "expiresAt": "2027-06-25T00:00:00+08:00",
    "user": { "userId": "U001", "name": "王小明", "dept": "弘法部", "title": "志工", "role": "VOLUNTEER" }
  }
}
```

#### `auth.logout`（切換人員／登出）
* **Request**：`{ "action": "auth.logout", "token": "st_9f8a...", "payload": {} }`
* **Response**：後端將該筆 `SESSION_TOKEN` 標記失效，前端清除 `localStorage`。

#### `loc.resolve`（QR 全碼或短碼動態解析）
* **Request**：
```json
{
  "action": "loc.resolve",
  "token": "...",
  "payload": { "cellCode": "DA-004-Z01#B3-S1", "shortCode": "", "preferredSite": "" }
}
```
* **Response**：
```json
{
  "ok": true,
  "code": "OK",
  "message": "已定位格位",
  "data": {
    "cellCode": "DA-004-Z01#B3-S1",
    "shortCode": "B3-S1",
    "siteName": "大安覺風",
    "floorName": "地下1樓",
    "spaceName": "小教室",
    "zoneId": "DA-004-Z01",
    "zoneName": "書架藏書區",
    "boxId": "B3",
    "boxName": "第3櫃",
    "shelfName": "第3櫃-第1層(上)",
    "displayTitle": "[B3-S1] 大安覺風 地下1樓 小教室 ｜ 第3櫃-第1層(上)"
  }
}
```
*(若僅傳 `shortCode` 且跨據點命中多筆，回傳 `ok: false, code: "AMBIGUOUS_SHORT_CODE", data: { candidates: [...] }`。)*

#### `stock.batchSubmit`（批次盤點寫入）
* **Request**：
```json
{
  "action": "stock.batchSubmit",
  "token": "st_9f8a...",
  "clientRequestId": "550e8400-e29b-41d4-a716-446655440000",
  "payload": {
    "cellCode": "DA-004-Z01#B3-S1",
    "batchId": "BATCH-20261227-01",
    "items": [
      { "skuId": "H0000001", "itemName": "大智慧到彼岸", "qty": 5, "newCoverUrl": "", "newInnerUrl": "" }
    ]
  }
}
```
* **Response**：回傳每筆建立的 `logId` 與寫入前快照 `prevQty`，供前端立即提供「剛才這批有誤？點此更正／作廢」：
```json
{
  "ok": true,
  "code": "OK",
  "message": "成功寫入 1 筆盤點紀錄",
  "data": {
    "batchId": "BATCH-20261227-01",
    "records": [
      { "logId": "LOG-20261227005901-A1B2", "skuId": "H0000001", "itemName": "大智慧到彼岸", "prevQty": 3, "newQty": 5 }
    ]
  }
}
```

#### `stock.correct`（依 `logId` 精準更正）
* **Request**：
```json
{
  "action": "stock.correct",
  "token": "...",
  "clientRequestId": "...",
  "payload": { "logId": "LOG-20261227005901-A1B2", "newQty": 6, "newItemName": "" }
}
```
* **行為**：鎖定試算表後精準比對 `logId`（驗證操作者相符或具管理員權限），同步更新 `STOCKTAKE_LOG` 該列、`CURRENT_STOCK` 對應格位，若有改品名再同步更新 `SKU_MASTER`。

#### `stock.void`（依 `logId` 軟作廢，取代直接刪列）
* **Request**：
```json
{
  "action": "stock.void",
  "token": "...",
  "clientRequestId": "...",
  "payload": { "logId": "LOG-20261227005901-A1B2" }
}
```
* **行為**：不實體刪除 `STOCKTAKE_LOG` 列，而是將該列 `狀態` 改為 `VOIDED`、寫入作廢時間與人員，並將 `CURRENT_STOCK` 還原為該筆紀錄的 `前次庫存 (prevQty)`（若原本無庫存紀錄則設為 `0` 或移除）。

*(其餘 `loc.tree`、`sku.categories`、`sku.search`、`sku.create`、`ai.analyzeInboundDual`、`ai.analyzeStocktake`、`stock.updateCover`、`stock.updateCip` 沿用既有參數結構，僅統一包裝於 `{ action, token, payload }` 與標準回應格式中。)*

---

## 附件二：既有 GAS 程式碼遷移對照表

| 既有檔案 | 函式 / 模組 | 遷移策略 | 具體處置與修復重點 |
| :--- | :--- | :--- | :--- |
| **`1_Config.js`** | `CONFIG`, `UI`, `CMD`, `STATE` | **保留精簡** | 集中加入 `GEMINI_MODELS` 陣列與 `PWA_BASE_URL`；移除舊全域別名。 |
| **`2_Main.js`** | `doGet()` | **移除／改轉址** | 不再渲染舊 `Index.html`，改為回傳健康檢查 JSON 或 302 導向新 PWA 網址；徹底拔除寫死的 `'大安覺風 地下1樓 小教室'` 與 `DA-004`/`DA-009` 判斷。 |
| **`2_Main.js`** | `doPost()` | **重構分流** | 依請求內容自動分流：含 `events` 陣列走舊 LINE Webhook（過渡期備援）；含 `action` 走新 `2_ApiRouter.js` JSON API。 |
| **`2_Main.js`** | `uploadAndAnalyzeDualImages`, `analyzeStocktakePhoto`, `uploadAndAnalyzeSingleCipForStocktake`, `recognizeShelfLabelFromPhoto` | **抽離至 `5_AiService.js`** | 統一走三段模型容錯切換（修正 CIP 與標籤辨識原本只寫死單一模型、無備援的問題）。 |
| **`2_Main.js`** | `STATE_CORRECT_QTY` | **修復 Bug** | 修正呼叫 `replyCorrectionSuccessWithMonk()` 漏傳 `itemName` 導致參數錯位的問題（若 LINE 軌仍暫留）。 |
| **`3_Controllers.js`** | `handleSystemCommand`, `handleGoBack` | **降級為可選模組** | PWA 端改由 Vue Router 與 Pinia 管理導航；此檔僅在過渡期保留給 LINE 備援。 |
| **`4_Database.js`** | `withSpreadsheet`, `getSheetColumnIndexes`, `appendSkuMasterRecord`, `findSKU`, `updateSkuMetadataAndImages` | **核心保留** | 保留悲觀鎖與動態欄位解析；`findSKU()` 增加回傳筆數上限與空值防呆。 |
| **`4_Database.js`** | `executeBatchStockWorkflow` | **增強重構** | 加入 `batchId`、唯一 `logId`（時間戳＋隨機碼）、寫入前快照 `prevQty` 與 `狀態=ACTIVE`。 |
| **`4_Database.js`** | `correctLastItemName`, `correctLastQty`, `deleteLastRecord` | **廢棄取代** | 全面改為依 `logId` 精準定位的 `correctRecordByLogId` 與軟作廢 `voidRecordByLogId`，根除多人併發誤刪 `getLastRow()`。 |
| **`4_Database.js`** | `processDualBinding` | **改寫至 `3_AuthService.js`** | 脫鉤 `LINE_UID`，改簽發 `SESSION_TOKEN` 並寫入 `USER_SESSIONS`。 |
| **`4_Database.js`** | `backfillBookMetadataFromImages` | **獨立保留** | 獨立成維護工具檔，改呼叫 `5_AiService.js` 取得三段模型備援。 |
| **`5_FlexTemplates.js`** | 各 Flex 卡片樣板 | **降級為可選模組** | 過渡期保留，並將卡片內的按鈕連結指向新 PWA 網址。 |
| **`6_LabelGenerator.js`** | `generateShelfQrCodeSheet` | **保留微調** | `directUrl` 改指向 `PWA_BASE_URL`（例：`https://<pwa-domain>/#/stocktake?cell=...`），保留 `LOC_MASTER` 聯表補齊據點／樓層／空間。 |
| **`Index.html`** | 單檔 HTML/JS/CSS | **由 Vue 3 PWA 取代** | 保留其 Canvas 壓縮（`900px / 0.65`）、步進器與快捷數量鈕（`1/2/5/10`）、雙照比對與補拍封面/版權頁 UX 邏輯。 |
| **`appsscript.json`** | `webapp`, `oauthScopes` | **保留確認** | 維持 `executeAs: "USER_DEPLOYING"`、`access: "ANYONE"`，並確保所有寫入端點已受 `sessionToken` 保護。 |

---

## 附件三：Google Sheets Schema 擴充與資料健檢清單

### 1. 最小增量 Schema 擴充
* **`USER_MASTER`**：新增 `停用註記`（空值=啟用，`Y`=停用）、`角色`（預設 `VOLUNTEER`，管理員填 `ADMIN`）。
* **新增工作表 `USER_SESSIONS`**：欄位為 `TOKEN`、`人員編號`、`人員姓名`、`裝置說明`、`建立時間`、`到期時間`、`狀態 (ACTIVE/REVOKED)`（支援同一志工換機或多裝置，不覆蓋 `USER_MASTER`）。
* **`SKU_MASTER`**：確認標題列完整包含 `內頁圖片URL`、`出版社`、`版次與年份`、`定價`。
* **`STOCKTAKE_LOG`**：新增 `批次編號 (batchId)`、`前次庫存 (prevQty)`、`狀態 (ACTIVE/VOIDED)`、`異動備註`、`ClientRequestId`。

### 2. 上線前資料健檢腳本項目（建議由 Antigravity 寫一支只讀檢查函式 `runDataHealthCheck()`）
* **條碼格式檢查**：掃描 `SKU_MASTER` 的 `條碼編號`，抓出被試算表轉成科學記號（如 `9.78958E+12`）或含連字號的異常列。
* **JSON 結構檢查**：逐列驗證 `SUB_ZONE_DETAIL` 的 `實體層格微細配置` 是否為合法 JSON、每個 `shelf` 是否都有 `cell_code` 與 `name`。
* **跨據點短碼重複掃描**：列出在不同 `LOC_MASTER` 據點下出現相同 `#shortCode`（如 `B1-S1`）的清單，確認手動輸入短碼時的消歧義提示可正確運作。
* **Drive 圖片存取測試**：抽查 `INBOUND_IMG_FOLDER_ID` 資料夾共用權限（需設為「知道連結的使用者可檢視」），驗證 `https://lh3.googleusercontent.com/d/<FILE_ID>=w240` 在無痕瀏覽器下是否能正常載入，不出現破圖。

---

## 附件四：長輩友善 PWA UI/UX 規範

為符合年長志工現場操作習慣，前端切版須強制遵守以下規格：
* **字體與熱區**：內文最小 `16px`、標題 `20px～24px`、數量數字 `22px` 粗體；所有主要按鈕（拍照、確認送出、`+`/`-` 步進器、數量快捷鈕 `1/2/5/10`）高度不得小於 `48px`，相鄰按鈕間距至少 `10px` 防誤觸。
* **視覺語意**：維持素雅灰白底（`#F1F5F9`）＋ 白色卡片 ＋ 覺風深綠主色（`#166534` / `#16A34A`）；「作廢／刪除」一律用醒目紅框並加**二次確認彈窗**（顯示品名與數量，避免手滑）。
* **頂部常駐雙膠囊**：任何盤點畫面最上方固定顯示 `👤 志工姓名 [切換]` 與 `📍 [短碼] 據點 空間 層格`，讓志工隨時一眼確認「我是誰、我在哪一格」。
* **圖片破圖降級**：所有封面縮圖加 `@error` 處理，載入失敗時自動切換為預設書本圖示佔位卡片，不可顯示瀏覽器破圖符號。
* **PWA 行為約束**：配置 `manifest.json`（`display: "standalone"`、繁體中文名稱「覺風盤點」、深綠主題色）與 iOS `apple-mobile-web-app-capable`；**Service Worker 僅快取靜態殼層資源，嚴禁快取 GAS API 回應**，確保連線狀態與庫存數字永遠即時。

---

## 附件五：志工現場 10 分鐘驗收腳本（UAT Checklist）

| 編號 | 測試情境 | 操作步驟 | 預期結果 |
| :---: | :--- | :--- | :--- |
| **UAT-1** | 首次綁定與免重登 | 無痕視窗開 PWA → 輸入姓名＋手機末 4 碼 → 關閉瀏覽器重開 | 綁定成功並顯示志工姓名；重開直接進入主畫面免再登入。 |
| **UAT-2** | 撞名防呆 | 使用同名同末 4 碼測試資料綁定 | 畫面提示改輸完整 10 碼手機，輸入正確後順利通過。 |
| **UAT-3** | QR 掃碼直達與跨據點 | 用手機原生相機掃描非大安據點之層架 QR Code | 1 秒開啟盤點頁，自動帶入志工編號，標題正確顯示該據點動態名稱（無殘留「大安覺風小教室」）。 |
| **UAT-4** | 一圖多本＋現場補圖 | 拍 2 本書 → 調整數量 → 對缺封面/缺版權頁卡片補拍 → 送出 | 主檔圖片與 CIP 欄位更新，`STOCKTAKE_LOG` 與 `CURRENT_STOCK` 正確寫入且帶 `batchId`、`logId`。 |
| **UAT-5** | 雙人併發與軟作廢 | A、B 兩支手機同時送出盤點 → A 點選「作廢剛才這筆」 | A 該筆在 `STOCKTAKE_LOG` 變為 `VOIDED` 且庫存還原；B 的紀錄完全不受影響。 |
| **UAT-6** | 斷網防連點重試 | 開飛航模式按「確認寫入」 → 關閉飛航模式再按一次 | 斷網時按鈕鎖定並跳出清楚中文錯誤，畫面清單與數量保留；恢復連線後一鍵送出成功且不重複寫入。 |

---

## 附件六：Antigravity 分期分工藍圖與零風險上線／回滾計畫

### 建議執行順序
1. **Phase 1（後端重構與健檢）**：建立 `gas-backend/` 新模組（`2_ApiRouter.js`、`3_AuthService.js`、`5_AiService.js`）、擴充試算表欄位、執行 `runDataHealthCheck()` 清洗異常資料，並用 Postman/curl 測通全部 14 支 API。
2. **Phase 2（前端 PWA 開發）**：建立 `frontend/`（Vue 3 + TS + Vite + Pinia + Vue Router + PWA），依序實作 `BindView` → `LocationPickerView` → `StocktakeView` → `InboundView`，接通 GAS API。
3. **Phase 3（標籤與雙軌過渡）**：更新 `6_LabelGenerator.js` 指向新 PWA 網址，先列印 1 個測試書櫃的 QR Code 貼紙進行現場實測。
4. **Phase 4（UAT 驗收與正式切換）**：跑完 UAT-1～UAT-6；將靜態前端部署至 Cloudflare Pages / Vercel，正式產出全據點 QR 標籤。

### 零風險回滾機制
* **雙軌並存 1～2 週**：GAS `doPost` 同時相容舊 LINE Webhook 與新 PWA JSON API，舊版志工若現場操作卡關仍可暫時退回 LINE 盤點，不影響寺院日常作業。
* **新舊資料完全相容**：所有試算表改動皆為「新增欄位於最右側」與「新增 `USER_SESSIONS` 表」，因為既有程式採 `getSheetColumnIndexes()` 動態讀取標題，**不會破壞舊版功能**。