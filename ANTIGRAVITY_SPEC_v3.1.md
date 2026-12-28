# 覺風物資管理與盤點系統 v3.1 — 視覺化儲位導覽與靜態加速規格書

- **適用範圍**：`WorkSpace\line-inventory-bot`（前端 `frontend/` 為主，後端 `gas-backend/` 維持零破壞擴充）
- **優先落地場域**：大安覺風 地下1樓 **小教室（`DA-004`）**，架構同時相容北投覺風與新竹永修精舍未來擴充
- **本文件用途**：作為開啟新對話與交接給 Antigravity 開發 v3.1 的唯一標準規格書

---

## 一、 v3.0 現況基線（新對話交接摘要）

* **已完成架構**：
  * **後端（`gas-backend/`）**：GAS V8 統一 `doPost` JSON API（已部署至 `@114`，權限 `ANYONE_ANONYMOUS`），採「姓名＋手機末 4 碼」核發 180 天 `Session Token`；全面以 `logId` 執行更正與軟作廢，具備 10 秒 `LockService` 與 120 秒 `clientRequestId` 冪等防重。
  * **前端（`frontend/`）**：Vue 3 + TypeScript + Vite + Pinia + Vue Router + `vite-plugin-pwa`，包含 `BindView`、`LocationPickerView`、`StocktakeView`、`InboundView`。
* **v3.0 嚴格邊界（v3.1 須持續遵守）**：
  * 預設全程連線操作，**不使用 IndexedDB**，Service Worker 對 GAS 網域強制 `NetworkOnly`。
  * 長輩友善 UI：素雅灰白底（`#F1F5F9`）＋白色卡片＋覺風深綠主色（`#166534` / `#16A34A`）；內文最小 `16px`，主要按鈕與熱區高度 $\ge$ `48px`。

---

## 二、 v3.1 核心需求與改造藍圖

### 1. 第 1～3 步（據點 → 樓層 → 空間）：靜態優先＋手動同步按鈕
解決每次打開選格位頁都要等 GAS 冷啟動的問題，改採三層讀取策略：
1. **打包內建快照**：前端內建 `frontend/src/assets/location-tree.snapshot.json`（由目前試算表 `LOC_MASTER` / `SUB_ZONE_DETAIL` 匯出），首次開啟 **0 秒秒開**。
2. **本地快取優先**：將最新儲位樹 JSON 存於 `localStorage`（Key：`jf_location_tree_v1`，容量 $< 50\text{KB}$），啟動時優先讀取 `localStorage`，無資料才退回內建快照。
3. **手動「🔄 同步儲位」按鈕**：置於 `LocationPickerView` 右上角，並顯示「上次同步：MM/DD HH:mm」。點擊後才呼叫 GAS `loc.tree` 更新 `localStorage` 並重繪畫面，試算表新增據點或儲位時無需重新部署前端。

---

### 2. 第 4 步（選擇區域）：大張實景照片卡片（取代純文字清單）
進入空間（以小教室 `DA-004` 為例）後，改以**大張實景照片卡片**呈現該空間的各個區域（手機單欄大圖或平板雙欄，附區域名稱大字標籤），長輩看圖即可一眼認出位置，點 1 下直接進入該區域：

| 區域編號（依試算表對齊） | 小教室區域名稱 | 對應素材資料夾 | 備註 |
| :--- | :--- | :--- | :--- |
| `DA-004-Z01` | 書架藏書區 | `書架藏書區/` | 優先實作正面熱區 |
| `DA-004-Z02` | 書架旁置物櫃 | `書架旁置物櫃/` | 優先實作正面熱區 |
| `DA-004-Z03` | 書架下雙開門置物櫃 | `書架下雙開門置物櫃/` | 優先實作正面熱區 |
| `DA-004-Z04` | 流理台及下方抽屜櫃子 | `流理台及下方抽屜櫃子/` | 優先實作正面熱區 |
| `DA-004-Z05` | 電視牆 | `電視牆/` | 優先實作正面熱區 |

* **場地參考圖支援**：可將 `覺風場地圖.pdf` 轉成 WebP 平面圖，於空間頂部提供「🗺️ 查看場地平面圖」展開按鈕供志工對照方位。

---

### 3. 第 5＋6 步合併（選擇櫃位＋層格）：實景熱區 Overlay ＋ 立面模擬圖雙模式
將原本的「第 5 步選櫃位 → 第 6 步選層格」合併為單一視覺畫面，依該區域是否已配置熱區圖自動切換模式：

#### 模式 A：實景照片＋百分比熱區（Hotspot Overlay，主力模式）
* 顯示該區域（或單一櫃體）的正面實景照，上方以 CSS 絕對定位疊加半透明可點擊方格。
* 每個方格使用**相對百分比座標**（`x`, `y`, `w`, `h`，範圍 `0`～`100`），確保在各種手機螢幕比例下都不會跑版。
* 方格內顯示清晰短碼（如 `B3-S1`）與簡稱；點擊後**直接跳轉 `/#/stocktake?cell=DA-004-Z01#B3-S1`** 開始盤點。
* **防誤觸保護**：若單一區域正面照包含過多格位（導致單格在手機上小於 `44px`），可採「區域總覽圖點櫃體 → 放大該櫃體正面照點層格」或支援雙指縮放／橫向滑動檢視。

#### 模式 B：自動生成立面模擬圖（Fallback 降級模式）
* 若某區域（例如尚未拍照的北投覺風、新竹永修精舍）尚未設定熱區設定檔，前端自動依據 `loc.tree` 的櫃位與層格清單，繪製類電影院選位風格的「立面模擬格位圖」（可附該區參考縮圖），確保**零維護成本且全據點皆可用**。

---

### 4. 管理員視覺熱區框選工具頁（`/admin/hotspot-editor`）
為避免人工手算百分比座標，於前端內建開發／管理員專用頁面（僅 `role === 'ADMIN'` 或本機開發環境可進入）：

1. **載入背景圖**：選擇或上傳區域正面照片（WebP/JPG/PNG）。
2. **滑鼠／觸控拖拉畫框**：直接在照片上拉出矩形框，支援拖曳微調位置與四邊縮放。
3. **綁定 `cellCode`**：從 `loc.tree` 下拉選單快速選取對應的 `cellCode`（如 `DA-004-Z01#B3-S1`）與顯示標籤（`B3-S1`），已綁定的格位自動標記打勾避免漏標。
4. **一鍵匯出 JSON**：點擊「複製 / 下載 JSON」，直接覆蓋更新 `frontend/src/assets/location-visual-map.json` 並 `git push` 即可生效。

---

## 三、 圖片資產處理與資料結構（`location-visual-map.json`）

### 1. 圖片轉檔與存放規範
* **禁止直接使用 `.DNG` 原圖或高容量原檔**（手機瀏覽器無法渲染 `.DNG` 且單檔達 17～20MB）。
* 建議將 Google Drive 小教室照片下載至本機暫存目錄（如 `maps-raw/DA-004/`，加入 `.gitignore` 不推上 Git），由轉檔腳本批次轉為 **WebP**（長邊上限 `1200px`、品質 `75`、單檔控制在 `150～250KB` 內），輸出至 `frontend/public/maps/DA-004/` 由 Cloudflare Pages CDN 免費提供極速載入。

### 2. 檔名與 `cellCode` 命名建議規則
* 空間平面圖：`frontend/public/maps/DA-004/floorplan.webp`（由 `覺風場地圖.pdf` 轉出）
* 區域封面照：`frontend/public/maps/DA-004/{zoneId}_cover.webp`（例：`DA-004-Z01_cover.webp`）
* 區域／櫃體熱區底圖：`frontend/public/maps/DA-004/{zoneId}_{boxId}.webp`（例：`DA-004-Z01_B1-B3.webp`）

### 3. 視覺導覽設定檔 Schema（`frontend/src/assets/location-visual-map.json`）
```json
{
  "version": "2026-12-29",
  "spaces": {
    "DA-004": {
      "floorplanImage": "/maps/DA-004/floorplan.webp",
      "zones": [
        {
          "zoneId": "DA-004-Z01",
          "zoneName": "書架藏書區",
          "coverImage": "/maps/DA-004/DA-004-Z01_cover.webp",
          "hotspotBoards": [
            {
              "boardId": "board-1",
              "title": "第 1～3 櫃正面",
              "image": "/maps/DA-004/DA-004-Z01_B1-B3.webp",
              "hotspots": [
                {
                  "cellCode": "DA-004-Z01#B1-S1",
                  "shortCode": "B1-S1",
                  "label": "B1-S1",
                  "x": 5.2,
                  "y": 10.5,
                  "w": 28.0,
                  "h": 18.0
                }
              ]
            }
          ]
        }
      ]
    }
  }
}
```

---

## 四、 Antigravity 執行交接指令（新對話可直接複製貼上）

```text
請先閱讀專案根目錄的 ANTIGRAVITY_SPEC_v3.1.md，並對齊現有的 frontend/（Vue 3 + TypeScript + Vite）程式碼結構。

本次任務為實作 v3.1「視覺化儲位導覽與靜態加速」，請依序完成以下項目：
1. 儲位樹靜態優先＋手動同步：
   - 建立 frontend/src/assets/location-tree.snapshot.json（可先由目前 loc.tree 結構建立初始快照）與 localStorage 快取管理。
   - 在 LocationPickerView.vue 右上角加入「🔄 同步儲位」按鈕與上次同步時間顯示，第 1～3 步（據點 → 樓層 → 空間）優先讀本地資料秒開。
2. 視覺化選格位（第 4 步實景區域卡 ＋ 第 5～6 步合併熱區/模擬圖）：
   - 建立 frontend/src/assets/location-visual-map.json（先以大安覺風小教室 DA-004 五個區域建立結構與範例資料）。
   - 第 4 步改為大張實景卡片（含可展開的場地平面圖按鈕）。
   - 第 5＋6 步合併：有設定 hotspotBoards 時顯示實景照片＋百分比熱區框，點擊直達 StocktakeView；未設定照片的區域自動降級為「立面模擬格位圖」。
3. 管理員視覺熱區框選工具頁（/admin/hotspot-editor）：
   - 支援上傳/載入底圖、滑鼠拖拉畫百分比矩形框、綁定 loc.tree 的 cellCode、一鍵匯出 JSON。
4. 確認 vue-tsc 與 npm run build 零錯誤，完成後自動執行 git commit 並附上中文變更說明。
```