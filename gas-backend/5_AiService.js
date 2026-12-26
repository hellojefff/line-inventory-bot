/**
 * 模組 5：統一 AI 視覺辨識與 Google Drive 圖檔服務 (gas-backend/5_AiService.js)
 * 說明：收斂所有 Gemini Vision 呼叫，統一走三段模型容錯切換與 429/503 退避重試。
 */

// ==================== 1. Google Drive 圖檔工具 ====================

function extractDriveFileId(rawUrl) {
  if (!rawUrl) return '';
  const url = rawUrl.toString().trim();
  const match = url.match(/[?&]id=([a-zA-Z0-9_-]+)/) || url.match(/\/d\/([a-zA-Z0-9_-]+)/);
  return match && match[1] ? match[1] : '';
}

function toDriveThumbUrl(rawUrl, width) {
  if (!rawUrl) return '';
  const url = rawUrl.toString().trim();
  const w = width || 240;
  if (url.includes('drive.google.com')) {
    const fileId = extractDriveFileId(url);
    if (fileId) {
      return `https://lh3.googleusercontent.com/d/${fileId}=w${w}`;
    }
  }
  return url;
}

function uploadBase64ToDrive(base64Data, mimeType, fileName) {
  if (!base64Data) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少影像資料');
  }
  const folderId = CONFIG.INBOUND_IMG_FOLDER_ID || PropertiesService.getScriptProperties().getProperty('INBOUND_IMG_FOLDER_ID') || '';
  if (!folderId) {
    throw createAppError(ERR_CODE.INTERNAL_ERROR, '系統未設定 INBOUND_IMG_FOLDER_ID 指令碼屬性');
  }

  const folder = DriveApp.getFolderById(folderId);
  const safeMime = mimeType || 'image/jpeg';
  const safeName = fileName || `IMG_${Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMdd_HHmmss')}.jpg`;
  const cleanBase64 = base64Data.toString().includes(',') ? base64Data.toString().split(',')[1] : base64Data.toString();

  const blob = Utilities.newBlob(Utilities.base64Decode(cleanBase64), safeMime, safeName);
  const file = folder.createFile(blob);
  const fileId = file.getId();

  return {
    fileId: fileId,
    driveUrl: `https://drive.google.com/uc?id=${fileId}`,
    thumbUrl: `https://lh3.googleusercontent.com/d/${fileId}=w240`
  };
}

// ==================== 2. 統一 Gemini JSON 呼叫引擎（三段模型容錯） ====================

function callGeminiJson_(parts) {
  const apiKey = CONFIG.GEMINI_API_KEY || PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY') || '';
  if (!apiKey) {
    throw createAppError(ERR_CODE.AI_UNAVAILABLE, '系統未設定 GEMINI_API_KEY，無法執行 AI 辨識');
  }

  const payload = {
    contents: [{ parts: parts }],
    generationConfig: { responseMimeType: 'application/json' }
  };

  const options = {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  };

  const models = CONFIG.GEMINI_MODELS || ['gemini-flash-lite-latest', 'gemini-3.5-flash-lite', 'gemini-3.8-flash'];
  const errors = [];

  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    try {
      const response = UrlFetchApp.fetch(endpoint, options);
      const status = response.getResponseCode();

      if (status === 200) {
        const resJson = JSON.parse(response.getContentText());
        const textPart = resJson &&
          resJson.candidates &&
          resJson.candidates[0] &&
          resJson.candidates[0].content &&
          resJson.candidates[0].content.parts &&
          resJson.candidates[0].content.parts[0] &&
          resJson.candidates[0].content.parts[0].text;

        if (textPart) {
          const cleaned = textPart.replace(/```json/gi, '').replace(/```/g, '').trim();
          return JSON.parse(cleaned);
        }
        errors.push(`${model}: empty candidate`);
      } else if (status === 429 || status === 503) {
        errors.push(`${model}: HTTP ${status}`);
        Utilities.sleep(300 * (i + 1));
      } else {
        errors.push(`${model}: HTTP ${status}`);
      }
    } catch (err) {
      errors.push(`${model}: ${err.message}`);
      Utilities.sleep(300 * (i + 1));
    }
  }

  writeDebugLog(`[AI_UNAVAILABLE] 三段 Gemini 模型皆失敗: ${errors.join(' | ')}`);
  throw createAppError(ERR_CODE.AI_UNAVAILABLE, 'AI 辨識服務暫時無法使用，請稍後重試或改用手動輸入');
}

function normalizeImageBase64_(rawBase64) {
  if (!rawBase64) return '';
  const s = rawBase64.toString().trim();
  return s.includes(',') ? s.split(',')[1] : s;
}

// ==================== 3. 業務 AI 任務介面 ====================

/**
 * 任務 1：零庫存前置雙照比對（封面＋版權頁/CIP）
 */
function aiAnalyzeInboundDual(coverBase64, innerBase64, mimeType) {
  const cleanCover = normalizeImageBase64_(coverBase64);
  const cleanInner = normalizeImageBase64_(innerBase64);
  if (!cleanCover && !cleanInner) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請至少提供封面或版權頁其中一張照片');
  }

  const prompt = `你是一個專業圖書編目專家。使用者提供了這本書的影像資料：
${cleanCover ? '- 第一張影像：書籍【封面】（有題名設計、視覺字體或裝幀外觀）。' : ''}
${cleanInner ? '- 第二張影像：書籍【版權頁 / 內頁 CIP 國家圖書館預行編目資料】（具有最標準權威的正題名、著譯者、ISBN 編號、出版社、版次與定價）。' : ''}

【提取準則】：
1. 【物品名稱/書名】：優先以【版權頁/CIP】所標記的正式出版品書名為準。
2. 【作者/著者】：優先以版權頁/CIP所載之著者、譯者或註述者姓名為主。
3. 【ISBN或條碼】：請從版權頁的 ISBN 欄位提取純數字條碼（去除所有連字號與括號說明）。
4. 【大類名稱】：推論所屬大類（出版品與佛藝書籍、宗教與儀式物品、專業影音廣播、辦公與生活家電、消耗品與雜項）。
5. 【出版社】：版權頁或CIP所記載之出版者或發行機構名稱。
6. 【版次與年份】：版權頁記載之最新版次與印刷年份。
7. 【定價】：版權頁標示之定價數字。

請務必只回傳標準 JSON 字串：
{"itemName": "完整書名", "author": "作者姓名", "barcode": "純數字ISBN", "category": "大類名稱", "publisher": "出版社名稱", "edition": "版次與年份", "price": "定價"}`;

  const safeMime = mimeType || 'image/jpeg';
  const parts = [{ text: prompt }];
  if (cleanCover) parts.push({ inlineData: { mimeType: safeMime, data: cleanCover } });
  if (cleanInner) parts.push({ inlineData: { mimeType: safeMime, data: cleanInner } });

  const parsed = callGeminiJson_(parts);
  return {
    itemName: (parsed.itemName || '').toString().trim(),
    author: (parsed.author || '').toString().trim(),
    barcode: (parsed.barcode || '').toString().replace(/[^0-9]/g, ''),
    category: (parsed.category || '出版品與佛藝書籍').toString().trim(),
    publisher: (parsed.publisher || '').toString().trim(),
    edition: (parsed.edition || '').toString().trim(),
    price: (parsed.price || '').toString().trim()
  };
}

/**
 * 任務 2：盤點現場一圖多本辨識
 */
function aiAnalyzeStocktakeMulti(base64Data, mimeType) {
  const cleanData = normalizeImageBase64_(base64Data);
  if (!cleanData) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少盤點影像資料');
  }

  const prompt = `你是一個專業的圖書與佛寺物資盤點助理。請觀察這張照片，辨識畫面中出現的所有書籍或物品：
1. 找出畫面中所有清楚可見的書籍品名/書名（若有期數，如《覺風期刊 第82期》，請務必完整保留）。
2. 若有標註作者、編著者，請擷取。
3. 若有看見 ISBN 或條碼數字，請擷取純數字。
4. 請務必只回傳合法的 JSON 字串，格式限定為：
{
  "items": [
    {"itemName": "完整書名或品名", "author": "作者姓名", "barcode": "ISBN或條碼數字"}
  ]
}
若畫面中完全沒有物資，請回傳 {"items": []}。請不要輸出任何 Markdown 格式或額外說明文字。`;

  const parsed = callGeminiJson_([
    { text: prompt },
    { inlineData: { mimeType: mimeType || 'image/jpeg', data: cleanData } }
  ]);

  const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
  return rawItems.map(item => ({
    itemName: (item.itemName || '').toString().trim(),
    author: (item.author || '').toString().trim(),
    barcode: (item.barcode || '').toString().replace(/[^0-9]/g, '')
  })).filter(item => item.itemName || item.barcode || item.author);
}

/**
 * 任務 3：單張版權頁 / CIP 辨識（供現場補拍版權頁與批次補漏腳本共用）
 */
function aiAnalyzeSingleCip(base64Data, mimeType) {
  const cleanData = normalizeImageBase64_(base64Data);
  if (!cleanData) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少版權頁影像資料');
  }

  const prompt = `你是一個專業圖書編目專家。請仔細觀察這張書籍【版權頁 / 內頁 CIP 預行編目資料 / 封底條碼】照片：
1. 提取最標準權威的正題名/書名。
2. 提取著譯者姓名。
3. 提取純數字 ISBN 條碼（去除所有連字號與括號說明）。
4. 提取出版社（出版者或發行機構）。
5. 提取版次與出版年月（例如「2014年3月 二版」）。
6. 提取定價數字（例如「380」）。
若照片完全找不到某個欄位，請填入空字串。
請只回傳標準 JSON：
{"itemName": "完整書名", "author": "作者姓名", "barcode": "純數字ISBN", "publisher": "出版社", "edition": "版次與年份", "price": "定價"}`;

  const parsed = callGeminiJson_([
    { text: prompt },
    { inlineData: { mimeType: mimeType || 'image/jpeg', data: cleanData } }
  ]);

  return {
    itemName: (parsed.itemName || '').toString().trim(),
    author: (parsed.author || '').toString().trim(),
    barcode: (parsed.barcode || '').toString().replace(/[^0-9]/g, ''),
    publisher: (parsed.publisher || '').toString().trim(),
    edition: (parsed.edition || '').toString().trim(),
    price: (parsed.price || '').toString().trim()
  };
}

/**
 * 任務 4：實體櫃位手寫標籤辨識（含 5→S 筆跡校正，過渡期 LINE 備援與後續擴充共用）
 */
function aiRecognizeShelfLabel(base64Data, mimeType) {
  const cleanData = normalizeImageBase64_(base64Data);
  if (!cleanData) return null;

  const prompt = `你是一個精準的佛寺書架與儲位標籤辨識專家。請觀察這張照片，尋找貼在書架層板邊緣或抽屜上的白色手寫貼紙或標籤：
標籤規則：
1. 格式開頭必定為「B」接 1~2 位數字櫃號（例如 B1 到 B24）。
2. 連字號「-」後方為層架「S」或抽屜「D」接數字（例如 B3-S1、B3-S2、B5-S3、B6-S3、B7-S1、B22-D1、B24-S2）。
3. ⚠️ 關鍵筆跡校正：手寫英文字母「S」常被誤認成數字「5」（例如「B3-51」實際上是「B3-S1」、「B5-53」是「B5-S3」）。請務必依規則校正為「S」。

若畫面中有此標籤貼紙，請只回傳標準 JSON：
{"found": true, "code": "B3-S1"}
若完全找不到貼紙，請回傳：
{"found": false, "code": ""}`;

  try {
    const parsed = callGeminiJson_([
      { text: prompt },
      { inlineData: { mimeType: mimeType || 'image/jpeg', data: cleanData } }
    ]);

    if (parsed && parsed.found && parsed.code) {
      const match = parsed.code.toString().match(/B(\d{1,2})[-_/\s]?([SD5])(\d{1,2})/i);
      if (match) {
        const boxNum = match[1];
        const rawType = match[2].toUpperCase();
        const type = (rawType === '5' || rawType === 'S') ? 'S' : rawType;
        const shelfNum = match[3];
        return `B${boxNum}-${type}${shelfNum}`;
      }
      return parsed.code.toString().toUpperCase().trim();
    }
  } catch (err) {
    if (err && err.code === ERR_CODE.AI_UNAVAILABLE) {
      throw err;
    }
    writeDebugLog('aiRecognizeShelfLabel 錯誤: ' + err.message);
  }
  return null;
}
