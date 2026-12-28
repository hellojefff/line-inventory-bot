/**
 * 模組 4：資料庫與試算表操作層 (gas-backend/4_Database.js)
 * 版本：v3.0
 * 說明：保留悲觀鎖與動態欄位解析；新增跨據點動態聯表解析、logId 精準更正與軟作廢；
 *       修正巢狀鎖提早釋放問題，移除重複的 backfill 函式與 getLastRow() 覆蓋/刪除邏輯。
 */

const STOCKTAKE_LOG_HEADERS = [
  '流水編號',
  '日期時間',
  '人員編號',
  '儲位格位代碼',
  '品項編號',
  '物品名稱',
  '實清數量',
  '批次編號',
  '前次庫存',
  '狀態',
  '異動備註',
  'ClientRequestId'
];

const CURRENT_STOCK_HEADERS = [
  '場域編碼',
  '儲位格位代碼',
  '品項編號',
  '物品名稱',
  '現有庫存量'
];

// ==================== 1. 資料庫連線、鎖與欄位工具 ====================

function withSpreadsheet(action, requireLock, lockTimeout) {
  let lock = null;
  let acquired = false;
  const timeout = lockTimeout || CONFIG.LOCK_TIMEOUT_MS || 10000;

  try {
    if (requireLock) {
      lock = LockService.getScriptLock();
      acquired = lock.tryLock(timeout);
      if (!acquired) {
        throw createAppError(ERR_CODE.LOCK_TIMEOUT, '目前多人同時寫入，請再按一次送出');
      }
    }
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    return action(ss);
  } catch (e) {
    if (!e.code) {
      writeDebugLog(`withSpreadsheet 執行錯誤: ${e.message}`);
    }
    throw e;
  } finally {
    if (lock && acquired) {
      try {
        lock.releaseLock();
      } catch (relErr) {}
    }
  }
}

function getSheetColumnIndexes(headers) {
  const map = {};
  (headers || []).forEach((h, idx) => {
    if (h !== null && h !== undefined) {
      const key = h.toString().trim();
      if (key) map[key] = idx;
    }
  });
  return map;
}

/**
 * 僅在工作表最右側補齊缺少的標題欄，不刪除或移動既有欄位
 */
function ensureColumnsOnSheet_(sheet, requiredHeaders) {
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) {
    sheet.getRange(1, 1, 1, requiredHeaders.length).setValues([requiredHeaders]);
    return requiredHeaders.slice();
  }
  const existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => (h === null || h === undefined ? '' : h.toString().trim()));
  const missing = requiredHeaders.filter(h => !existingHeaders.includes(h));
  if (missing.length > 0) {
    sheet.getRange(1, lastCol + 1, 1, missing.length).setValues([missing]);
    return existingHeaders.concat(missing);
  }
  return existingHeaders;
}

function randomAlphaNum_(len) {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < len; i++) {
    out += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return out;
}

function generateLogId_() {
  const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMddHHmmss');
  return `LOG-${ts}-${randomAlphaNum_(4)}`;
}

function generateBatchId_() {
  const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMdd-HHmmss');
  return `BATCH-${ts}-${randomAlphaNum_(4)}`;
}

function parseNonNegativeInt_(val, fieldLabel) {
  if (val === null || val === undefined || val === '') {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, `${fieldLabel || '數量'}不得為空`);
  }
  const num = Number(val);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, `${fieldLabel || '數量'}須為大於或等於 0 的整數`);
  }
  return num;
}

// ==================== 2. 跨據點動態儲位解析模組 ====================

function normalizeShortCodeInput_(raw) {
  if (!raw) return '';
  const cleaned = raw.toString().trim().toUpperCase().replace(/\s+/g, '');
  const match = cleaned.match(/^B(\d{1,2})[-_/]([SD5])(\d{1,2})$/) || cleaned.match(/^B(\d{1,2})([SD5])(\d{1,2})$/);
  if (match) {
    const boxNum = match[1];
    const type = (match[2] === '5' || match[2] === 'S') ? 'S' : match[2];
    const shelfNum = match[3];
    return `B${boxNum}-${type}${shelfNum}`;
  }
  return cleaned;
}

function matchLocIdForZone_(zoneId, locMap) {
  if (!zoneId) return '';
  if (locMap[zoneId]) return zoneId;
  let bestMatch = '';
  const locIds = Object.keys(locMap);
  for (let i = 0; i < locIds.length; i++) {
    const lid = locIds[i];
    if ((zoneId === lid || zoneId.startsWith(lid + '-') || zoneId.startsWith(lid + '#')) && lid.length > bestMatch.length) {
      bestMatch = lid;
    }
  }
  if (bestMatch) return bestMatch;
  if (zoneId.includes('-Z')) return zoneId.split('-Z')[0];
  const parts = zoneId.split('-');
  return parts.length >= 2 ? `${parts[0]}-${parts[1]}` : zoneId;
}

function formatLocationDisplayTitle_(shortCode, siteName, floorName, spaceName, shelfName, zoneName) {
  const locPart = [siteName, floorName, spaceName].filter(Boolean).join(' ');
  const prefix = shortCode ? `[${shortCode}] ` : '';
  const rightPart = shelfName || zoneName || '本格位';
  if (locPart) {
    return `${prefix}${locPart} ｜ ${rightPart}`;
  }
  return `${prefix}${rightPart}`;
}

/**
 * 動態聯表 LOC_MASTER 與 SUB_ZONE_DETAIL 建立記憶體索引（零硬編碼）
 */
function buildLocationIndex_(ss) {
  const locMap = {};
  const locSheet = ss.getSheetByName('LOC_MASTER');
  if (locSheet) {
    const locData = locSheet.getDataRange().getValues();
    if (locData.length > 1) {
      const lCol = getSheetColumnIndexes(locData[0]);
      const idIdx = lCol['場域編碼'];
      const siteIdx = lCol['據點'];
      const floorIdx = lCol['樓層'];
      const descIdx = lCol['儲位詳細說明'];
      const nameIdx = lCol['場域名稱'];

      for (let i = 1; i < locData.length; i++) {
        const lid = idIdx !== undefined && locData[i][idIdx] ? locData[i][idIdx].toString().trim() : '';
        if (!lid) continue;
        const siteName = siteIdx !== undefined && locData[i][siteIdx] ? locData[i][siteIdx].toString().trim() : '';
        const floorName = floorIdx !== undefined && locData[i][floorIdx] ? locData[i][floorIdx].toString().trim() : '';
        let spaceName = descIdx !== undefined && locData[i][descIdx] ? locData[i][descIdx].toString().trim() : '';
        if (!spaceName && nameIdx !== undefined && locData[i][nameIdx]) {
          spaceName = locData[i][nameIdx].toString().trim();
        }
        locMap[lid] = {
          locId: lid,
          siteName: siteName,
          floorName: floorName,
          spaceName: spaceName || lid
        };
      }
    }
  }

  const cells = [];
  const subSheet = ss.getSheetByName('SUB_ZONE_DETAIL');
  if (subSheet) {
    const subData = subSheet.getDataRange().getValues();
    if (subData.length > 1) {
      const sCol = getSheetColumnIndexes(subData[0]);
      const zoneIdIdx = sCol['儲位明細編碼'];
      const zoneNameIdx = sCol['儲位分區名稱'];
      const jsonIdx = sCol['實體層格微細配置'];

      for (let i = 1; i < subData.length; i++) {
        const zoneId = zoneIdIdx !== undefined && subData[i][zoneIdIdx] ? subData[i][zoneIdIdx].toString().trim() : '';
        const zoneName = zoneNameIdx !== undefined && subData[i][zoneNameIdx] ? subData[i][zoneNameIdx].toString().trim() : '';
        const jsonStr = jsonIdx !== undefined ? subData[i][jsonIdx] : '';
        if (!jsonStr) continue;

        const locId = matchLocIdForZone_(zoneId, locMap);
        const locInfo = locMap[locId] || { locId: locId, siteName: '', floorName: '', spaceName: '' };

        let boxes;
        try {
          boxes = JSON.parse(jsonStr);
        } catch (err) {
          continue;
        }
        if (!Array.isArray(boxes)) continue;

        for (let b = 0; b < boxes.length; b++) {
          const box = boxes[b];
          if (!box || !Array.isArray(box.shelves)) continue;
          const boxId = (box.box_id || '').toString().trim();
          const boxName = (box.box_name || box.name || boxId).toString().trim();

          for (let s = 0; s < box.shelves.length; s++) {
            const shelf = box.shelves[s];
            if (!shelf || !shelf.cell_code) continue;
            const cellCode = shelf.cell_code.toString().trim();
            const shortCode = cellCode.includes('#') ? cellCode.split('#')[1].trim() : cellCode;
            const shelfName = (shelf.name || '層格').toString().trim();

            cells.push({
              cellCode: cellCode,
              shortCode: shortCode,
              locId: locId,
              siteName: locInfo.siteName,
              floorName: locInfo.floorName,
              spaceName: locInfo.spaceName,
              zoneId: zoneId,
              zoneName: zoneName,
              boxId: boxId,
              boxName: boxName,
              shelfName: shelfName,
              defaultItem: (shelf.default_item || '').toString().trim(),
              displayTitle: formatLocationDisplayTitle_(shortCode, locInfo.siteName, locInfo.floorName, locInfo.spaceName, shelfName, zoneName)
            });
          }
        }
      }
    }
  }

  return { locMap: locMap, cells: cells };
}

/**
 * 解析格位全碼或短碼（跨據點重複短碼時回傳 AMBIGUOUS_SHORT_CODE 與 candidates）
 * @param {{cellCode?: string, shortCode?: string, preferredSite?: string}} payload
 */
function resolveLocation(payload) {
  const cellCodeInput = payload && payload.cellCode ? payload.cellCode.toString().trim() : '';
  const shortCodeInput = payload && payload.shortCode ? payload.shortCode.toString().trim() : '';
  const preferredSite = payload && payload.preferredSite ? payload.preferredSite.toString().trim() : '';

  if (!cellCodeInput && !shortCodeInput) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請提供格位全碼 (cellCode) 或短碼 (shortCode)');
  }

  return withSpreadsheet(ss => {
    const index = buildLocationIndex_(ss);

    if (cellCodeInput) {
      const upperTarget = cellCodeInput.toUpperCase();
      const found = index.cells.find(c => c.cellCode.toUpperCase() === upperTarget);
      if (!found) {
        throw createAppError(ERR_CODE.LOC_NOT_FOUND, `查無格位代碼「${cellCodeInput}」`);
      }
      return found;
    }

    const normShort = normalizeShortCodeInput_(shortCodeInput);
    let matches = index.cells.filter(c => normalizeShortCodeInput_(c.shortCode) === normShort);

    if (matches.length === 0) {
      matches = index.cells.filter(c => c.cellCode.toUpperCase().endsWith('#' + normShort));
    }

    if (preferredSite && matches.length > 1) {
      const siteFiltered = matches.filter(c =>
        c.siteName === preferredSite ||
        c.locId.toUpperCase() === preferredSite.toUpperCase() ||
        c.zoneId.toUpperCase().startsWith(preferredSite.toUpperCase())
      );
      if (siteFiltered.length > 0) {
        matches = siteFiltered;
      }
    }

    if (matches.length === 0) {
      throw createAppError(ERR_CODE.LOC_NOT_FOUND, `查無短碼「${normShort}」對應的格位`);
    }

    if (matches.length > 1) {
      throw createAppError(
        ERR_CODE.AMBIGUOUS_SHORT_CODE,
        `不同據點出現相同的短碼「${normShort}」，請點選您所在的據點與格位`,
        { candidates: matches }
      );
    }

    return matches[0];
  }, false);
}

/**
 * 動態儲位樹查詢（供前端 LocationPickerView 使用）
 * @param {{level?: string, siteName?: string, floorName?: string, locId?: string, zoneId?: string, boxId?: string}} payload
 */
function getLocationTree(payload) {
  const opts = payload || {};
  const level = (opts.level || 'sites').toString().trim().toLowerCase();

  return withSpreadsheet(ss => {
    const index = buildLocationIndex_(ss);

    if (level === 'all') {
      const sitesSet = new Set();
      const floorsBySiteMap = {};
      const spacesBySiteFloor = {};
      const zonesByLocMap = {};
      const boxesByZoneMap = {};
      const shelvesByZoneBox = {};

      Object.keys(index.locMap).forEach(lid => {
        const info = index.locMap[lid];
        const sName = info.siteName || '';
        const fName = info.floorName || '';
        if (sName) {
          sitesSet.add(sName);
          if (!floorsBySiteMap[sName]) floorsBySiteMap[sName] = new Set();
          if (fName) floorsBySiteMap[sName].add(fName);
        }
        const sfKey = `${sName}||${fName}`;
        if (!spacesBySiteFloor[sfKey]) spacesBySiteFloor[sfKey] = [];
        spacesBySiteFloor[sfKey].push({
          locId: info.locId,
          spaceName: info.spaceName || info.locId
        });
      });

      const floorsBySite = {};
      Object.keys(floorsBySiteMap).forEach(s => {
        floorsBySite[s] = Array.from(floorsBySiteMap[s]);
      });

      index.cells.forEach(c => {
        if (c.locId && c.zoneId) {
          if (!zonesByLocMap[c.locId]) zonesByLocMap[c.locId] = {};
          if (!zonesByLocMap[c.locId][c.zoneId]) {
            zonesByLocMap[c.locId][c.zoneId] = {
              zoneId: c.zoneId,
              zoneName: c.zoneName || c.zoneId
            };
          }
        }
        if (c.zoneId && c.boxId) {
          if (!boxesByZoneMap[c.zoneId]) boxesByZoneMap[c.zoneId] = {};
          if (!boxesByZoneMap[c.zoneId][c.boxId]) {
            const label = c.boxName && c.boxName !== c.boxId ? `${c.boxId}-${c.boxName}` : c.boxId;
            boxesByZoneMap[c.zoneId][c.boxId] = {
              boxId: c.boxId,
              boxName: c.boxName || c.boxId,
              label: label
            };
          }
        }
        if (c.zoneId && c.boxId) {
          const zbKey = `${c.zoneId}||${c.boxId.toUpperCase()}`;
          if (!shelvesByZoneBox[zbKey]) shelvesByZoneBox[zbKey] = [];
          shelvesByZoneBox[zbKey].push({
            cellCode: c.cellCode,
            shortCode: c.shortCode,
            shelfName: c.shelfName,
            defaultItem: c.defaultItem,
            displayTitle: c.displayTitle
          });
        }
      });

      const zonesByLoc = {};
      Object.keys(zonesByLocMap).forEach(lid => {
        zonesByLoc[lid] = Object.values(zonesByLocMap[lid]);
      });

      const boxesByZone = {};
      Object.keys(boxesByZoneMap).forEach(zid => {
        boxesByZone[zid] = Object.values(boxesByZoneMap[zid]);
      });

      return {
        level: 'all',
        syncedAt: Utilities.formatDate(new Date(), 'GMT+8', "yyyy-MM-dd'T'HH:mm:ss'+08:00'"),
        sites: Array.from(sitesSet),
        floorsBySite: floorsBySite,
        spacesBySiteFloor: spacesBySiteFloor,
        zonesByLoc: zonesByLoc,
        boxesByZone: boxesByZone,
        shelvesByZoneBox: shelvesByZoneBox,
        cells: index.cells
      };
    }

    if (level === 'sites') {
      const seen = new Set();
      Object.keys(index.locMap).forEach(lid => {
        const s = index.locMap[lid].siteName;
        if (s) seen.add(s);
      });
      return {
        level: 'sites',
        items: Array.from(seen).map(name => ({ value: name, label: name }))
      };
    }

    if (level === 'floors') {
      const siteName = (opts.siteName || '').toString().trim();
      if (!siteName) throw createAppError(ERR_CODE.VALIDATION_ERROR, '查詢樓層時需提供 siteName');
      const seen = new Set();
      Object.keys(index.locMap).forEach(lid => {
        const info = index.locMap[lid];
        if (info.siteName === siteName && info.floorName) seen.add(info.floorName);
      });
      return {
        level: 'floors',
        items: Array.from(seen).map(name => ({ value: name, label: name }))
      };
    }

    if (level === 'spaces') {
      const siteName = (opts.siteName || '').toString().trim();
      const floorName = (opts.floorName || '').toString().trim();
      if (!siteName || !floorName) {
        throw createAppError(ERR_CODE.VALIDATION_ERROR, '查詢空間時需提供 siteName 與 floorName');
      }
      const items = [];
      Object.keys(index.locMap).forEach(lid => {
        const info = index.locMap[lid];
        if (info.siteName === siteName && info.floorName === floorName) {
          items.push({ value: info.locId, label: info.spaceName, locId: info.locId, spaceName: info.spaceName });
        }
      });
      return { level: 'spaces', items: items };
    }

    if (level === 'zones') {
      const locId = (opts.locId || '').toString().trim();
      if (!locId) throw createAppError(ERR_CODE.VALIDATION_ERROR, '查詢分區時需提供 locId');
      const zoneMap = {};
      index.cells.forEach(c => {
        if (c.locId === locId && c.zoneId && !zoneMap[c.zoneId]) {
          zoneMap[c.zoneId] = {
            value: c.zoneId,
            label: c.zoneName || c.zoneId,
            zoneId: c.zoneId,
            zoneName: c.zoneName || c.zoneId
          };
        }
      });
      return { level: 'zones', items: Object.values(zoneMap) };
    }

    if (level === 'boxes') {
      const zoneId = (opts.zoneId || '').toString().trim();
      if (!zoneId) throw createAppError(ERR_CODE.VALIDATION_ERROR, '查詢櫃位時需提供 zoneId');
      const boxMap = {};
      index.cells.forEach(c => {
        if (c.zoneId === zoneId && c.boxId && !boxMap[c.boxId]) {
          const label = c.boxName && c.boxName !== c.boxId ? `${c.boxId}-${c.boxName}` : c.boxId;
          boxMap[c.boxId] = { value: c.boxId, label: label, boxId: c.boxId, boxName: c.boxName };
        }
      });
      return { level: 'boxes', items: Object.values(boxMap) };
    }

    if (level === 'shelves') {
      const zoneId = (opts.zoneId || '').toString().trim();
      const boxId = (opts.boxId || '').toString().trim().toUpperCase();
      if (!zoneId || !boxId) {
        throw createAppError(ERR_CODE.VALIDATION_ERROR, '查詢層格時需提供 zoneId 與 boxId');
      }
      const items = index.cells
        .filter(c => c.zoneId === zoneId && c.boxId.toUpperCase() === boxId)
        .map(c => ({
          value: c.cellCode,
          label: `[${c.shortCode}] ${c.shelfName}`,
          cellCode: c.cellCode,
          shortCode: c.shortCode,
          shelfName: c.shelfName,
          defaultItem: c.defaultItem,
          displayTitle: c.displayTitle
        }));
      return { level: 'shelves', items: items };
    }

    throw createAppError(ERR_CODE.VALIDATION_ERROR, `不支援的查詢層級: ${level}`);
  }, false);
}

// ==================== 3. 零庫存前置建檔模組 (SKU_MASTER) ====================

function getCategoryMasterList() {
  try {
    return withSpreadsheet(ss => {
      const sheet = ss.getSheetByName('CATEGORY_MASTER');
      if (!sheet) return [];
      const data = sheet.getDataRange().getValues();
      if (data.length <= 1) return [];

      const colMap = getSheetColumnIndexes(data[0]);
      const codeIdx = colMap['大類代碼'] !== undefined ? colMap['大類代碼'] : 0;
      const nameIdx = colMap['大類名稱'] !== undefined ? colMap['大類名稱'] : 1;

      const list = [];
      for (let i = 1; i < data.length; i++) {
        const code = data[i][codeIdx] ? data[i][codeIdx].toString().trim() : '';
        const name = data[i][nameIdx] ? data[i][nameIdx].toString().trim() : '';
        if (code && name) {
          list.push({ code: code, name: name });
        }
      }
      return list;
    }, false);
  } catch (e) {
    writeDebugLog('getCategoryMasterList 錯誤: ' + e.message);
    return [];
  }
}

function formatSkuCandidate_(m) {
  const rawCover = (m['封面圖片URL'] || m['圖片網址'] || '').toString().trim();
  const rawInner = (m['內頁圖片URL'] || m['版權頁圖片URL'] || '').toString().trim();
  const thumbSource = rawCover || rawInner;
  return {
    skuId: (m['品項編號'] || m['sku_id'] || '').toString().trim(),
    itemName: (m['物品名稱'] || m['品名'] || '').toString().trim(),
    author: (m['規格或作者'] || m['規格/作者'] || m['作者'] || '').toString().trim(),
    category: (m['大類名稱'] || m['大類'] || '').toString().trim(),
    barcode: (m['條碼編號'] || m['ISBN/條碼'] || '').toString().trim(),
    imageUrl: thumbSource ? toDriveThumbUrl(thumbSource, 200) : '',
    hasCover: !!rawCover,
    hasInner: !!rawInner,
    coverUrl: rawCover,
    innerUrl: rawInner,
    publisher: (m['出版社'] || '').toString().trim(),
    edition: (m['版次與年份'] || '').toString().trim(),
    price: (m['定價'] || '').toString().trim()
  };
}

function appendSkuMasterRecord(data) {
  const cleanName = (data && (data.name || data.itemName) ? (data.name || data.itemName) : '').toString().trim();
  if (!cleanName) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '物品名稱不得為空');
  }

  const categoryName = (data.category || '').toString().trim();
  let categoryCode = (data.categoryCode || '').toString().trim();

  if (!categoryCode) {
    const categories = getCategoryMasterList();
    const matched = categories.find(c => c.name === categoryName || (categoryName && categoryName.includes(c.name)));
    if (matched) {
      categoryCode = matched.code;
    } else {
      const matchParen = categoryName.match(/\(([A-Za-z0-9]+)\)/);
      categoryCode = matchParen ? matchParen[1] : 'H';
    }
  }
  categoryCode = (categoryCode || 'H').toUpperCase().trim().replace(/[^A-Z0-9]/g, '') || 'H';

  return withSpreadsheet(ss => {
    const sheet = ss.getSheetByName('SKU_MASTER');
    if (!sheet) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 SKU_MASTER 資料表');
    }

    const rows = sheet.getDataRange().getValues();
    const colMap = getSheetColumnIndexes(rows[0]);

    const skuIdIdx = colMap['品項編號'];
    const cateCodeIdx = colMap['大類代碼'];
    const cateNameIdx = colMap['大類名稱'] !== undefined ? colMap['大類名稱'] : colMap['大類'];
    const itemNameIdx = colMap['物品名稱'];
    const specAuthorIdx = colMap['規格或作者'] !== undefined ? colMap['規格或作者'] : colMap['規格/作者'];
    const unitIdx = colMap['單位'];
    const barcodeIdx = colMap['條碼編號'] !== undefined ? colMap['條碼編號'] : colMap['ISBN/條碼'];
    const imgIdx = colMap['封面圖片URL'] !== undefined ? colMap['封面圖片URL'] : colMap['圖片網址'];
    const innerImgIdx = colMap['內頁圖片URL'] !== undefined ? colMap['內頁圖片URL'] : colMap['版權頁圖片URL'];
    const publisherIdx = colMap['出版社'];
    const editionIdx = colMap['版次與年份'];
    const priceIdx = colMap['定價'];
    const sourceIdx = colMap['建檔來源'];
    const creatorIdx = colMap['建立人員'];
    const timeIdx = colMap['建立時間'];

    if (skuIdIdx === undefined || itemNameIdx === undefined) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, 'SKU_MASTER 缺少必要欄位（品項編號 / 物品名稱）');
    }

    const cleanTargetBarcode = data.barcode ? data.barcode.toString().replace(/[^0-9]/g, '') : '';
    const normalizedTarget = normalizeTitle(cleanName);

    for (let i = 1; i < rows.length; i++) {
      const existingSkuId = rows[i][skuIdIdx] ? rows[i][skuIdIdx].toString().trim() : '';
      const existingName = rows[i][itemNameIdx] ? rows[i][itemNameIdx].toString().trim() : '';
      const existingBarcode = (barcodeIdx !== undefined && rows[i][barcodeIdx])
        ? rows[i][barcodeIdx].toString().replace(/[^0-9]/g, '')
        : '';

      let isDuplicate = false;
      if (cleanTargetBarcode && existingBarcode && cleanTargetBarcode === existingBarcode) {
        isDuplicate = true;
      } else if (normalizedTarget && normalizeTitle(existingName) === normalizedTarget) {
        isDuplicate = true;
      }

      if (isDuplicate) {
        const rowNum = i + 1;
        if (imgIdx !== undefined && !rows[i][imgIdx] && data.imageUrl) {
          sheet.getRange(rowNum, imgIdx + 1).setValue(data.imageUrl);
        }
        if (innerImgIdx !== undefined && !rows[i][innerImgIdx] && data.innerImageUrl) {
          sheet.getRange(rowNum, innerImgIdx + 1).setValue(data.innerImageUrl);
        }
        if (publisherIdx !== undefined && !rows[i][publisherIdx] && data.publisher) {
          sheet.getRange(rowNum, publisherIdx + 1).setValue(data.publisher);
        }
        if (editionIdx !== undefined && !rows[i][editionIdx] && data.edition) {
          sheet.getRange(rowNum, editionIdx + 1).setValue(data.edition);
        }
        if (priceIdx !== undefined && !rows[i][priceIdx] && data.price) {
          sheet.getRange(rowNum, priceIdx + 1).setValue(data.price);
        }
        if (barcodeIdx !== undefined && !rows[i][barcodeIdx] && cleanTargetBarcode) {
          sheet.getRange(rowNum, barcodeIdx + 1).setValue("'" + cleanTargetBarcode);
        }
        return { id: existingSkuId, name: existingName, isExisting: true };
      }
    }

    let maxSerial = 0;
    const prefixRegex = new RegExp(`^${categoryCode}-?(\\d+)$`, 'i');
    for (let i = 1; i < rows.length; i++) {
      const currentSku = rows[i][skuIdIdx] ? rows[i][skuIdIdx].toString().trim() : '';
      const match = currentSku.match(prefixRegex);
      if (match) {
        const parsedNum = parseInt(match[1], 10);
        if (!isNaN(parsedNum) && parsedNum > maxSerial) {
          maxSerial = parsedNum;
        }
      }
    }

    const newSkuId = `${categoryCode}${String(maxSerial + 1).padStart(7, '0')}`;
    const timestamp = Utilities.formatDate(new Date(), 'GMT+8', 'yyyy-MM-dd HH:mm:ss');

    const newRow = new Array(rows[0].length).fill('');
    newRow[skuIdIdx] = newSkuId;
    if (cateCodeIdx !== undefined) newRow[cateCodeIdx] = categoryCode;
    if (cateNameIdx !== undefined) newRow[cateNameIdx] = categoryName;
    newRow[itemNameIdx] = cleanName;
    if (specAuthorIdx !== undefined) newRow[specAuthorIdx] = data.author || data.spec || '';
    if (unitIdx !== undefined) newRow[unitIdx] = data.unit || '本';
    if (barcodeIdx !== undefined) newRow[barcodeIdx] = cleanTargetBarcode ? ("'" + cleanTargetBarcode) : '';
    if (imgIdx !== undefined) newRow[imgIdx] = data.imageUrl || '';
    if (innerImgIdx !== undefined) newRow[innerImgIdx] = data.innerImageUrl || '';
    if (publisherIdx !== undefined) newRow[publisherIdx] = data.publisher || '';
    if (editionIdx !== undefined) newRow[editionIdx] = data.edition || '';
    if (priceIdx !== undefined) newRow[priceIdx] = data.price || '';
    if (sourceIdx !== undefined) newRow[sourceIdx] = data.source || 'PWA拍照入庫';
    if (creatorIdx !== undefined) newRow[creatorIdx] = data.creator || '系統建檔';
    if (timeIdx !== undefined) newRow[timeIdx] = timestamp;

    sheet.appendRow(newRow);

    return { id: newSkuId, name: cleanName, isExisting: false };
  }, true);
}

/**
 * 內部共用（不重複取鎖）：於現有鎖內更新指定 skuId 之圖檔與 CIP 資訊
 */
function updateSkuMetadataAndImagesWithSheet_(ss, skuId, updates) {
  if (!skuId || !updates) return false;
  const sheet = ss.getSheetByName('SKU_MASTER');
  if (!sheet) return false;

  const data = sheet.getDataRange().getValues();
  if (data.length <= 1) return false;
  const colMap = getSheetColumnIndexes(data[0]);
  const skuIdIdx = colMap['品項編號'];
  if (skuIdIdx === undefined) return false;

  const coverIdx = colMap['封面圖片URL'] !== undefined ? colMap['封面圖片URL'] : colMap['圖片網址'];
  const innerIdx = colMap['內頁圖片URL'] !== undefined ? colMap['內頁圖片URL'] : colMap['版權頁圖片URL'];
  const pubIdx = colMap['出版社'];
  const edIdx = colMap['版次與年份'];
  const priceIdx = colMap['定價'];
  const barcodeIdx = colMap['條碼編號'] !== undefined ? colMap['條碼編號'] : colMap['ISBN/條碼'];

  const targetSku = skuId.toString().trim();
  for (let i = 1; i < data.length; i++) {
    if (data[i][skuIdIdx] && data[i][skuIdIdx].toString().trim() === targetSku) {
      const rowNum = i + 1;
      if (updates.coverUrl && coverIdx !== undefined) {
        sheet.getRange(rowNum, coverIdx + 1).setValue(updates.coverUrl);
      }
      if (updates.innerUrl && innerIdx !== undefined) {
        sheet.getRange(rowNum, innerIdx + 1).setValue(updates.innerUrl);
      }
      if (updates.publisher && pubIdx !== undefined) {
        sheet.getRange(rowNum, pubIdx + 1).setValue(updates.publisher);
      }
      if (updates.edition && edIdx !== undefined) {
        sheet.getRange(rowNum, edIdx + 1).setValue(updates.edition);
      }
      if (updates.price && priceIdx !== undefined) {
        sheet.getRange(rowNum, priceIdx + 1).setValue(updates.price);
      }
      if (updates.barcode && barcodeIdx !== undefined) {
        const cleanBc = updates.barcode.toString().replace(/[^0-9]/g, '');
        if (cleanBc) {
          sheet.getRange(rowNum, barcodeIdx + 1).setValue("'" + cleanBc);
        }
      }
      return true;
    }
  }
  return false;
}

function updateSkuMetadataAndImages(skuId, updates) {
  if (!skuId || !updates) return false;
  return withSpreadsheet(ss => updateSkuMetadataAndImagesWithSheet_(ss, skuId, updates), true);
}

// ==================== 4. 庫存盤點、logId 精準更正與軟作廢 ====================

function getOrCreateStocktakeLogSheet_(ss) {
  let sheet = ss.getSheetByName('STOCKTAKE_LOG');
  if (!sheet) {
    sheet = ss.insertSheet('STOCKTAKE_LOG');
    sheet.getRange(1, 1, 1, STOCKTAKE_LOG_HEADERS.length).setValues([STOCKTAKE_LOG_HEADERS]);
  } else {
    ensureColumnsOnSheet_(sheet, STOCKTAKE_LOG_HEADERS);
  }
  return sheet;
}

function getOrCreateCurrentStockSheet_(ss) {
  let sheet = ss.getSheetByName('CURRENT_STOCK');
  if (!sheet) {
    sheet = ss.insertSheet('CURRENT_STOCK');
    sheet.getRange(1, 1, 1, CURRENT_STOCK_HEADERS.length).setValues([CURRENT_STOCK_HEADERS]);
  } else {
    ensureColumnsOnSheet_(sheet, CURRENT_STOCK_HEADERS);
  }
  return sheet;
}

/**
 * 檢查 STOCKTAKE_LOG 中 targetRowIdx 之後是否仍有同 (cellCode, skuId) 的 ACTIVE 紀錄
 */
function hasNewerActiveLog_(logData, lCol, targetRowIdx, cellCode, skuId) {
  const cellIdx = lCol['儲位格位代碼'];
  const skuIdx = lCol['品項編號'];
  const statusIdx = lCol['狀態'];
  if (cellIdx === undefined || skuIdx === undefined) return false;

  for (let i = targetRowIdx + 1; i < logData.length; i++) {
    const rCell = logData[i][cellIdx] ? logData[i][cellIdx].toString().trim() : '';
    const rSku = logData[i][skuIdx] ? logData[i][skuIdx].toString().trim() : '';
    const rStatus = statusIdx !== undefined && logData[i][statusIdx]
      ? logData[i][statusIdx].toString().trim().toUpperCase()
      : 'ACTIVE';
    if (rCell === cellCode && rSku === skuId && rStatus !== 'VOIDED') {
      return true;
    }
  }
  return false;
}

/**
 * v3.0 批次盤點寫入：產生唯一 logId、batchId、記錄寫入前 prevQty 與狀態 ACTIVE
 * @param {{userId: string, name?: string, role?: string}} authUser
 * @param {{cellCode: string, batchId?: string, items: Array, clientRequestId?: string}} payload
 */
function executeBatchStockWorkflowV3(authUser, payload) {
  const userId = authUser && authUser.userId ? authUser.userId.toString().trim() : '';
  const cellCode = payload && payload.cellCode ? payload.cellCode.toString().trim() : '';
  const items = payload && Array.isArray(payload.items) ? payload.items : [];
  const batchId = (payload && payload.batchId ? payload.batchId.toString().trim() : '') || generateBatchId_();
  const clientRequestId = payload && payload.clientRequestId ? payload.clientRequestId.toString().trim() : '';

  if (!userId) throw createAppError(ERR_CODE.UNAUTHORIZED, '缺少操作人員資訊');
  if (!cellCode) throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少儲位格位代碼 (cellCode)');
  if (items.length === 0) throw createAppError(ERR_CODE.VALIDATION_ERROR, '無待寫入的盤點項目');

  const normalizedItems = items.map(item => {
    const skuId = item && item.skuId ? item.skuId.toString().trim() : '';
    if (!skuId) throw createAppError(ERR_CODE.VALIDATION_ERROR, '每筆盤點項目必須包含 skuId');
    const qty = parseNonNegativeInt_(item.qty, `品項 ${skuId} 數量`);
    return {
      skuId: skuId,
      itemName: item.itemName ? item.itemName.toString().trim() : '',
      qty: qty,
      newCoverUrl: item.newCoverUrl ? item.newCoverUrl.toString().trim() : '',
      newInnerUrl: item.newInnerUrl ? item.newInnerUrl.toString().trim() : '',
      publisher: item.publisher ? item.publisher.toString().trim() : '',
      edition: item.edition ? item.edition.toString().trim() : '',
      price: item.price ? item.price.toString().trim() : '',
      barcode: item.barcode ? item.barcode.toString().trim() : ''
    };
  });

  return withSpreadsheet(ss => {
    // 1. 驗證 SKU_MASTER 存在性並建立快查表
    const skuSheet = ss.getSheetByName('SKU_MASTER');
    if (!skuSheet) throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 SKU_MASTER 資料表');
    const skuData = skuSheet.getDataRange().getValues();
    const skuCol = getSheetColumnIndexes(skuData[0]);
    const skuIdMap = {};
    for (let i = 1; i < skuData.length; i++) {
      const sid = skuData[i][skuCol['品項編號']] ? skuData[i][skuCol['品項編號']].toString().trim() : '';
      if (sid) {
        skuIdMap[sid] = skuCol['物品名稱'] !== undefined && skuData[i][skuCol['物品名稱']]
          ? skuData[i][skuCol['物品名稱']].toString().trim()
          : '';
      }
    }

    for (let i = 0; i < normalizedItems.length; i++) {
      const it = normalizedItems[i];
      if (!Object.prototype.hasOwnProperty.call(skuIdMap, it.skuId)) {
        throw createAppError(ERR_CODE.SKU_NOT_FOUND, `找不到品項編號「${it.skuId}」`);
      }
      if (!it.itemName) {
        it.itemName = skuIdMap[it.skuId] || it.skuId;
      }
    }

    // 2. 動態解析場域編碼（不寫死分隔規則）
    const locIndex = buildLocationIndex_(ss);
    const matchedCell = locIndex.cells.find(c => c.cellCode.toUpperCase() === cellCode.toUpperCase());
    const targetLocId = matchedCell
      ? matchedCell.locId
      : matchLocIdForZone_(cellCode.split('#')[0], locIndex.locMap);

    // 3. 讀取 CURRENT_STOCK 並建立 (cellCode + '||' + skuId) -> { rowNum, qty } 索引
    const stockSheet = getOrCreateCurrentStockSheet_(ss);
    const stockData = stockSheet.getDataRange().getValues();
    const sHeaders = stockData[0];
    const sCol = getSheetColumnIndexes(sHeaders);
    const sLocIdx = sCol['場域編碼'];
    const sCellIdx = sCol['儲位格位代碼'];
    const sSkuIdx = sCol['品項編號'];
    const sNameIdx = sCol['物品名稱'];
    const sQtyIdx = sCol['現有庫存量'];

    const stockIndex = {};
    for (let i = 1; i < stockData.length; i++) {
      const rCell = stockData[i][sCellIdx] ? stockData[i][sCellIdx].toString().trim() : '';
      const rSku = stockData[i][sSkuIdx] ? stockData[i][sSkuIdx].toString().trim() : '';
      if (rCell && rSku) {
        stockIndex[`${rCell}||${rSku}`] = {
          rowNum: i + 1,
          qty: Number(stockData[i][sQtyIdx]) || 0
        };
      }
    }

    // 4. 準備 STOCKTAKE_LOG 批次寫入列（動態對齊標題欄）
    const logSheet = getOrCreateStocktakeLogSheet_(ss);
    const lHeaders = logSheet.getRange(1, 1, 1, logSheet.getLastColumn()).getValues()[0];
    const lCol = getSheetColumnIndexes(lHeaders);
    const timestamp = new Date();
    const logRows = [];
    const records = [];
    const stockToAppend = [];
    const usedLogIds = {};

    normalizedItems.forEach(item => {
      let logId = generateLogId_();
      while (usedLogIds[logId]) {
        logId = generateLogId_();
      }
      usedLogIds[logId] = true;

      const stockKey = `${cellCode}||${item.skuId}`;
      const existingStock = stockIndex[stockKey];
      const hasExisting = !!existingStock;
      const prevQtyVal = hasExisting ? existingStock.qty : '';
      const prevQtyForResp = hasExisting ? existingStock.qty : 0;

      const logRow = new Array(lHeaders.length).fill('');
      if (lCol['流水編號'] !== undefined) logRow[lCol['流水編號']] = logId;
      if (lCol['日期時間'] !== undefined) logRow[lCol['日期時間']] = timestamp;
      if (lCol['人員編號'] !== undefined) logRow[lCol['人員編號']] = userId;
      if (lCol['儲位格位代碼'] !== undefined) logRow[lCol['儲位格位代碼']] = cellCode;
      if (lCol['品項編號'] !== undefined) logRow[lCol['品項編號']] = item.skuId;
      if (lCol['物品名稱'] !== undefined) logRow[lCol['物品名稱']] = item.itemName;
      if (lCol['實清數量'] !== undefined) logRow[lCol['實清數量']] = item.qty;
      if (lCol['批次編號'] !== undefined) logRow[lCol['批次編號']] = batchId;
      if (lCol['前次庫存'] !== undefined) logRow[lCol['前次庫存']] = prevQtyVal;
      if (lCol['狀態'] !== undefined) logRow[lCol['狀態']] = 'ACTIVE';
      if (lCol['異動備註'] !== undefined) logRow[lCol['異動備註']] = '';
      if (lCol['ClientRequestId'] !== undefined) logRow[lCol['ClientRequestId']] = clientRequestId;
      logRows.push(logRow);

      // 更新或暫存 CURRENT_STOCK（同批重複 sku 也可正確更新）
      if (existingStock && existingStock.rowNum > 0) {
        stockSheet.getRange(existingStock.rowNum, sQtyIdx + 1).setValue(item.qty);
        if (sNameIdx !== undefined) {
          stockSheet.getRange(existingStock.rowNum, sNameIdx + 1).setValue(item.itemName);
        }
        existingStock.qty = item.qty;
      } else if (existingStock && existingStock.appendIdx !== undefined) {
        stockToAppend[existingStock.appendIdx][sQtyIdx] = item.qty;
        existingStock.qty = item.qty;
      } else {
        const newStockRow = new Array(sHeaders.length).fill('');
        if (sLocIdx !== undefined) newStockRow[sLocIdx] = targetLocId;
        if (sCellIdx !== undefined) newStockRow[sCellIdx] = cellCode;
        if (sSkuIdx !== undefined) newStockRow[sSkuIdx] = item.skuId;
        if (sNameIdx !== undefined) newStockRow[sNameIdx] = item.itemName;
        if (sQtyIdx !== undefined) newStockRow[sQtyIdx] = item.qty;
        stockIndex[stockKey] = {
          rowNum: -1,
          appendIdx: stockToAppend.length,
          qty: item.qty
        };
        stockToAppend.push(newStockRow);
      }

      // 若有現場補拍圖檔/CIP，直接用共用 ss 更新（不再巢狀取鎖）
      if (item.newCoverUrl || item.newInnerUrl || item.publisher || item.edition || item.price || item.barcode) {
        updateSkuMetadataAndImagesWithSheet_(ss, item.skuId, {
          coverUrl: item.newCoverUrl,
          innerUrl: item.newInnerUrl,
          publisher: item.publisher,
          edition: item.edition,
          price: item.price,
          barcode: item.barcode
        });
      }

      records.push({
        logId: logId,
        skuId: item.skuId,
        itemName: item.itemName,
        prevQty: prevQtyForResp,
        newQty: item.qty
      });
    });

    if (logRows.length > 0) {
      logSheet.getRange(logSheet.getLastRow() + 1, 1, logRows.length, lHeaders.length).setValues(logRows);
    }
    if (stockToAppend.length > 0) {
      stockSheet.getRange(stockSheet.getLastRow() + 1, 1, stockToAppend.length, sHeaders.length).setValues(stockToAppend);
    }

    return {
      batchId: batchId,
      cellCode: cellCode,
      count: records.length,
      records: records
    };
  }, true);
}

/**
 * 依 logId 精準更正品名或數量（取代 correctLastItemName / correctLastQty）
 */
function correctRecordByLogId(authUser, payload) {
  const logId = payload && payload.logId ? payload.logId.toString().trim() : '';
  const hasNewQty = payload && payload.newQty !== undefined && payload.newQty !== null && payload.newQty !== '';
  const newItemName = payload && payload.newItemName ? payload.newItemName.toString().trim() : '';

  if (!logId) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少盤點流水編號 (logId)');
  }
  if (!hasNewQty && !newItemName) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請至少提供要更正的數量 (newQty) 或品名 (newItemName)');
  }

  const parsedQty = hasNewQty ? parseNonNegativeInt_(payload.newQty, '更正數量') : null;

  return withSpreadsheet(ss => {
    const logSheet = getOrCreateStocktakeLogSheet_(ss);
    const logData = logSheet.getDataRange().getValues();
    if (logData.length <= 1) {
      throw createAppError(ERR_CODE.LOG_NOT_FOUND, `找不到盤點紀錄「${logId}」`);
    }

    const lCol = getSheetColumnIndexes(logData[0]);
    const idIdx = lCol['流水編號'];
    const uidIdx = lCol['人員編號'];
    const cellIdx = lCol['儲位格位代碼'];
    const skuIdx = lCol['品項編號'];
    const nameIdx = lCol['物品名稱'];
    const qtyIdx = lCol['實清數量'];
    const statusIdx = lCol['狀態'];
    const noteIdx = lCol['異動備註'];

    let targetIdx = -1;
    for (let i = logData.length - 1; i >= 1; i--) {
      const rowLogId = logData[i][idIdx] ? logData[i][idIdx].toString().trim() : '';
      if (rowLogId === logId) {
        targetIdx = i;
        break;
      }
    }

    if (targetIdx === -1) {
      throw createAppError(ERR_CODE.LOG_NOT_FOUND, `找不到盤點紀錄「${logId}」`);
    }

    const targetRow = logData[targetIdx];
    const ownerId = uidIdx !== undefined && targetRow[uidIdx] ? targetRow[uidIdx].toString().trim() : '';
    const isAdmin = authUser && authUser.role === 'ADMIN';
    if (!isAdmin && (!authUser || ownerId !== authUser.userId)) {
      throw createAppError(ERR_CODE.LOG_FORBIDDEN, '僅限原操作人員或管理員更正此筆紀錄');
    }

    const currentStatus = statusIdx !== undefined && targetRow[statusIdx]
      ? targetRow[statusIdx].toString().trim().toUpperCase()
      : 'ACTIVE';
    if (currentStatus === 'VOIDED') {
      throw createAppError(ERR_CODE.VALIDATION_ERROR, '此筆紀錄已作廢，無法再行更正');
    }

    const cellCode = targetRow[cellIdx] ? targetRow[cellIdx].toString().trim() : '';
    const skuId = targetRow[skuIdx] ? targetRow[skuIdx].toString().trim() : '';
    const oldItemName = nameIdx !== undefined && targetRow[nameIdx] ? targetRow[nameIdx].toString().trim() : '';
    const oldQty = qtyIdx !== undefined ? (Number(targetRow[qtyIdx]) || 0) : 0;

    const rowNum = targetIdx + 1;
    const changes = [];

    if (hasNewQty && qtyIdx !== undefined) {
      logSheet.getRange(rowNum, qtyIdx + 1).setValue(parsedQty);
      changes.push(`數量 ${oldQty}->${parsedQty}`);
    }
    if (newItemName && nameIdx !== undefined) {
      logSheet.getRange(rowNum, nameIdx + 1).setValue(newItemName);
      changes.push(`品名「${oldItemName}」->「${newItemName}」`);
    }

    if (noteIdx !== undefined) {
      const prevNote = targetRow[noteIdx] ? targetRow[noteIdx].toString().trim() : '';
      const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyy-MM-dd HH:mm:ss');
      const appendNote = `[${ts} ${authUser.userId} 更正] ${changes.join(', ')}`;
      logSheet.getRange(rowNum, noteIdx + 1).setValue(prevNote ? `${prevNote}\n${appendNote}` : appendNote);
    }

    const hasNewer = hasNewerActiveLog_(logData, lCol, targetIdx, cellCode, skuId);
    let stockUpdated = false;

    const stockSheet = ss.getSheetByName('CURRENT_STOCK');
    if (stockSheet) {
      const sData = stockSheet.getDataRange().getValues();
      const sCol = getSheetColumnIndexes(sData[0]);
      for (let i = 1; i < sData.length; i++) {
        const sCell = sData[i][sCol['儲位格位代碼']] ? sData[i][sCol['儲位格位代碼']].toString().trim() : '';
        const sSku = sData[i][sCol['品項編號']] ? sData[i][sCol['品項編號']].toString().trim() : '';
        if (hasNewQty && !hasNewer && sCell === cellCode && sSku === skuId) {
          stockSheet.getRange(i + 1, sCol['現有庫存量'] + 1).setValue(parsedQty);
          stockUpdated = true;
        }
        if (newItemName && sCol['物品名稱'] !== undefined && sSku === skuId) {
          stockSheet.getRange(i + 1, sCol['物品名稱'] + 1).setValue(newItemName);
        }
      }
    }

    if (newItemName) {
      const skuSheet = ss.getSheetByName('SKU_MASTER');
      if (skuSheet) {
        const skuData = skuSheet.getDataRange().getValues();
        const skuCol = getSheetColumnIndexes(skuData[0]);
        for (let i = 1; i < skuData.length; i++) {
          const sid = skuData[i][skuCol['品項編號']] ? skuData[i][skuCol['品項編號']].toString().trim() : '';
          if (sid === skuId) {
            skuSheet.getRange(i + 1, skuCol['物品名稱'] + 1).setValue(newItemName);
            break;
          }
        }
      }
    }

    return {
      logId: logId,
      cellCode: cellCode,
      skuId: skuId,
      itemName: newItemName || oldItemName,
      qty: hasNewQty ? parsedQty : oldQty,
      stockUpdated: stockUpdated,
      hasNewerActiveLog: hasNewer
    };
  }, true);
}

/**
 * 依 logId 軟作廢（絕不實體刪除 STOCKTAKE_LOG 列，並安全還原 CURRENT_STOCK）
 */
function voidRecordByLogId(authUser, payload) {
  const logId = payload && payload.logId ? payload.logId.toString().trim() : '';
  if (!logId) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少盤點流水編號 (logId)');
  }

  return withSpreadsheet(ss => {
    const logSheet = getOrCreateStocktakeLogSheet_(ss);
    const logData = logSheet.getDataRange().getValues();
    if (logData.length <= 1) {
      throw createAppError(ERR_CODE.LOG_NOT_FOUND, `找不到盤點紀錄「${logId}」`);
    }

    const lCol = getSheetColumnIndexes(logData[0]);
    const idIdx = lCol['流水編號'];
    const uidIdx = lCol['人員編號'];
    const cellIdx = lCol['儲位格位代碼'];
    const skuIdx = lCol['品項編號'];
    const nameIdx = lCol['物品名稱'];
    const prevQtyIdx = lCol['前次庫存'];
    const statusIdx = lCol['狀態'];
    const noteIdx = lCol['異動備註'];

    let targetIdx = -1;
    for (let i = logData.length - 1; i >= 1; i--) {
      const rowLogId = logData[i][idIdx] ? logData[i][idIdx].toString().trim() : '';
      if (rowLogId === logId) {
        targetIdx = i;
        break;
      }
    }

    if (targetIdx === -1) {
      throw createAppError(ERR_CODE.LOG_NOT_FOUND, `找不到盤點紀錄「${logId}」`);
    }

    const targetRow = logData[targetIdx];
    const ownerId = uidIdx !== undefined && targetRow[uidIdx] ? targetRow[uidIdx].toString().trim() : '';
    const isAdmin = authUser && authUser.role === 'ADMIN';
    if (!isAdmin && (!authUser || ownerId !== authUser.userId)) {
      throw createAppError(ERR_CODE.LOG_FORBIDDEN, '僅限原操作人員或管理員作廢此筆紀錄');
    }

    const cellCode = targetRow[cellIdx] ? targetRow[cellIdx].toString().trim() : '';
    const skuId = targetRow[skuIdx] ? targetRow[skuIdx].toString().trim() : '';
    const itemName = nameIdx !== undefined && targetRow[nameIdx] ? targetRow[nameIdx].toString().trim() : '';
    const currentStatus = statusIdx !== undefined && targetRow[statusIdx]
      ? targetRow[statusIdx].toString().trim().toUpperCase()
      : 'ACTIVE';

    if (currentStatus === 'VOIDED') {
      return {
        logId: logId,
        cellCode: cellCode,
        skuId: skuId,
        itemName: itemName,
        status: 'VOIDED',
        alreadyVoided: true,
        stockUpdated: false,
        restoredQty: null
      };
    }

    const rowNum = targetIdx + 1;
    if (statusIdx !== undefined) {
      logSheet.getRange(rowNum, statusIdx + 1).setValue('VOIDED');
    }
    if (noteIdx !== undefined) {
      const prevNote = targetRow[noteIdx] ? targetRow[noteIdx].toString().trim() : '';
      const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyy-MM-dd HH:mm:ss');
      const appendNote = `[${ts} ${authUser.userId} 作廢] 軟作廢`;
      logSheet.getRange(rowNum, noteIdx + 1).setValue(prevNote ? `${prevNote}\n${appendNote}` : appendNote);
    }

    const hasNewer = hasNewerActiveLog_(logData, lCol, targetIdx, cellCode, skuId);
    const rawPrev = prevQtyIdx !== undefined ? targetRow[prevQtyIdx] : '';
    let restoredQty = 0;
    if (rawPrev !== '' && rawPrev !== null && rawPrev !== undefined) {
      const parsed = parseInt(rawPrev, 10);
      restoredQty = isNaN(parsed) ? 0 : Math.max(0, parsed);
    }

    let stockUpdated = false;
    if (!hasNewer) {
      const stockSheet = ss.getSheetByName('CURRENT_STOCK');
      if (stockSheet) {
        const sData = stockSheet.getDataRange().getValues();
        const sCol = getSheetColumnIndexes(sData[0]);
        for (let i = 1; i < sData.length; i++) {
          const sCell = sData[i][sCol['儲位格位代碼']] ? sData[i][sCol['儲位格位代碼']].toString().trim() : '';
          const sSku = sData[i][sCol['品項編號']] ? sData[i][sCol['品項編號']].toString().trim() : '';
          if (sCell === cellCode && sSku === skuId) {
            stockSheet.getRange(i + 1, sCol['現有庫存量'] + 1).setValue(restoredQty);
            stockUpdated = true;
            break;
          }
        }
      }
    }

    return {
      logId: logId,
      cellCode: cellCode,
      skuId: skuId,
      itemName: itemName,
      status: 'VOIDED',
      alreadyVoided: false,
      stockUpdated: stockUpdated,
      restoredQty: stockUpdated ? restoredQty : null,
      hasNewerActiveLog: hasNewer
    };
  }, true);
}

// ==================== 5. SKU 檢索與文字正規化 ====================

function normalizeTitle(str) {
  if (!str) return '';
  return str.toString()
    .toLowerCase()
    .replace(/[\s\r\n\t]/g, '')
    .replace(/[：:，,、。·・《》〈〉（）()\[\]【】\-_—"']/g, '');
}

function findSKU(keyword, barcode, author, limit) {
  const kw = keyword ? keyword.toString().trim() : '';
  const bc = barcode ? barcode.toString().trim() : '';
  const au = author ? author.toString().trim() : '';
  const maxResults = limit && limit > 0 ? limit : 30;

  if (!kw && !bc && !au) return [];

  return withSpreadsheet(ss => {
    const sheet = ss.getSheetByName('SKU_MASTER');
    if (!sheet) return [];
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return [];
    const colMap = getSheetColumnIndexes(data[0]);

    const skuIdIdx = colMap['品項編號'];
    const itemNameIdx = colMap['物品名稱'];
    const specAuthorIdx = colMap['規格或作者'] !== undefined ? colMap['規格或作者'] : colMap['規格/作者'];
    const barcodeIdx = colMap['條碼編號'] !== undefined ? colMap['條碼編號'] : colMap['ISBN/條碼'];

    const normKey = normalizeTitle(kw);
    const cleanBarcode = bc.replace(/[^0-9]/g, '');
    const normAuthorInput = normalizeTitle(au);

    const subSegments = kw
      .split(/[—–\-_:：\s/\\()（）「」『』《》〈〉]/)
      .map(s => normalizeTitle(s))
      .filter(s => s.length >= 3);

    const scoredResults = [];

    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const skuVal = skuIdIdx !== undefined && row[skuIdIdx] ? row[skuIdIdx].toString().trim() : '';
      const nameVal = itemNameIdx !== undefined && row[itemNameIdx] ? row[itemNameIdx].toString().trim() : '';
      const authorVal = specAuthorIdx !== undefined && row[specAuthorIdx] ? row[specAuthorIdx].toString().trim() : '';
      const barcodeVal = barcodeIdx !== undefined && row[barcodeIdx] ? row[barcodeIdx].toString().replace(/[^0-9]/g, '') : '';

      const normName = normalizeTitle(nameVal);
      const normAuthor = normalizeTitle(authorVal);

      let score = 0;
      if (cleanBarcode && barcodeVal && cleanBarcode === barcodeVal) score += 100;
      if (kw && skuVal && skuVal.toLowerCase() === kw.toLowerCase()) score += 100;
      if (normKey && normName) {
        if (normKey === normName) score += 80;
        else if (normName.includes(normKey) || normKey.includes(normName)) score += 60;
      }
      if (subSegments.length > 0 && normName) {
        for (let s = 0; s < subSegments.length; s++) {
          if (normName.includes(subSegments[s])) {
            score += Math.min(50, subSegments[s].length * 7);
          }
        }
      }
      if (normAuthorInput && normAuthor) {
        if (normAuthor.includes(normAuthorInput) || normAuthorInput.includes(normAuthor)) {
          score += 30;
        }
      }

      if (score >= 35) {
        const skuObj = {};
        data[0].forEach((header, index) => {
          skuObj[header] = row[index];
        });
        skuObj._matchScore = score;
        scoredResults.push(skuObj);
      }
    }

    scoredResults.sort((a, b) => b._matchScore - a._matchScore);
    return scoredResults.slice(0, maxResults).map(item => {
      delete item._matchScore;
      return item;
    });
  }, false);
}

function writeDebugLog(contents) {
  try {
    const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);
    let debugSheet = ss.getSheetByName('DEBUG_LOG');
    if (!debugSheet) debugSheet = ss.insertSheet('DEBUG_LOG');
    debugSheet.appendRow([new Date(), contents]);
  } catch (e) {}
}

// ==================== 6. 過渡期 LINE 備援相容介面 ====================

function getAllSites() {
  return getLocationTree({ level: 'sites' }).items.map(i => i.value);
}

function getFloorsBySite(siteName) {
  if (!siteName) return [];
  return getLocationTree({ level: 'floors', siteName: siteName }).items.map(i => i.value);
}

function getDetailsBySiteAndFloor(siteName, floorName) {
  if (!siteName || !floorName) return [];
  return getLocationTree({ level: 'spaces', siteName: siteName, floorName: floorName }).items.map(i => ({
    loc_id: i.locId,
    space_name: i.spaceName
  }));
}

function getLocationInfoById(locId) {
  if (!locId) return null;
  return withSpreadsheet(ss => {
    const index = buildLocationIndex_(ss);
    const info = index.locMap[locId];
    if (!info) return null;
    return {
      loc_id: info.locId,
      site_name: info.siteName,
      floor_name: info.floorName,
      space_name: info.spaceName
    };
  }, false);
}

function getZonesByLocation(locId) {
  if (!locId) return [];
  return getLocationTree({ level: 'zones', locId: locId }).items.map(i => ({
    zone_id: i.zoneId,
    zone_name: i.zoneName
  }));
}

function getZoneNameById(zoneId) {
  if (!zoneId) return '';
  return withSpreadsheet(ss => {
    const index = buildLocationIndex_(ss);
    const matched = index.cells.find(c => c.zoneId === zoneId);
    return matched ? matched.zoneName : zoneId;
  }, false);
}

function parseBoxesFromZone(zoneId) {
  if (!zoneId) return [];
  return getLocationTree({ level: 'boxes', zoneId: zoneId }).items.map(i => ({
    box_id: i.boxId,
    display_label: i.label
  }));
}

function parseShelvesFromBox(zoneId, boxId) {
  if (!zoneId || !boxId) return [];
  return getLocationTree({ level: 'shelves', zoneId: zoneId, boxId: boxId }).items.map(i => ({
    cell_code: i.cellCode,
    short_code: i.shortCode,
    name: i.shelfName
  }));
}

function findShelfByLabel(shortCode, preferredLocOrZoneId) {
  try {
    const resolved = resolveLocation({
      shortCode: shortCode,
      preferredSite: preferredLocOrZoneId || ''
    });
    return {
      cellCode: resolved.cellCode,
      shortCode: resolved.shortCode,
      siteName: resolved.siteName,
      floorName: resolved.floorName,
      spaceName: resolved.spaceName,
      shelfName: resolved.shelfName,
      boxName: resolved.boxName,
      zoneId: resolved.zoneId,
      zoneName: resolved.zoneName,
      defaultItem: resolved.defaultItem,
      displayTitle: resolved.displayTitle
    };
  } catch (err) {
    return null;
  }
}

function getVolunteerByLineUid(lineUid) {
  if (!lineUid) return null;
  return withSpreadsheet(ss => {
    const sheet = ss.getSheetByName('USER_MASTER');
    if (!sheet) return null;
    const data = sheet.getDataRange().getValues();
    if (data.length <= 1) return null;
    const colMap = getSheetColumnIndexes(data[0]);
    const uidIdx = colMap['LINE_UID'];
    if (uidIdx === undefined) return null;

    for (let i = 1; i < data.length; i++) {
      if (data[i][uidIdx] && data[i][uidIdx].toString().trim() === lineUid) {
        const userObj = {};
        data[0].forEach((header, index) => { userObj[header] = data[i][index]; });
        return userObj;
      }
    }
    return null;
  }, false);
}

function processDualBinding(replyToken, lineUid, inputName, inputPhone) {
  try {
    withSpreadsheet(ss => {
      const sheet = ss.getSheetByName('USER_MASTER');
      if (!sheet) return;
      const data = sheet.getDataRange().getValues();
      const colMap = getSheetColumnIndexes(data[0]);
      const userIdIdx = colMap['人員編號'];
      const nameIdx = colMap['人員姓名'];
      const phoneIdx = colMap['手機號碼'];
      const uidIdx = colMap['LINE_UID'];

      if (phoneIdx === undefined || uidIdx === undefined) {
        replyTextMessage(replyToken, '❌ 系統後台出錯：USER_MASTER 缺少必要欄位，請通知管理員。');
        return;
      }

      const cleanInputName = inputName.replace(/\s+/g, '');
      const cleanInputPhone = inputPhone.replace(/[^0-9]/g, '');

      const matchedRows = [];
      for (let i = 1; i < data.length; i++) {
        if (!data[i][nameIdx]) continue;
        const dbName = data[i][nameIdx].toString().replace(/\s+/g, '');
        if (dbName === cleanInputName) {
          matchedRows.push({
            rowIndex: i + 1,
            userId: data[i][userIdIdx] ? data[i][userIdIdx].toString() : '未知',
            dbPhone: data[i][phoneIdx] ? data[i][phoneIdx].toString().replace(/[^0-9]/g, '') : '',
            currentUid: data[i][uidIdx] ? data[i][uidIdx].toString().trim() : ''
          });
        }
      }

      if (matchedRows.length === 0) {
        CacheService.getUserCache().remove(lineUid);
        replyTextMessage(replyToken, `❌ 找不到名為 "${inputName}" 的志工。請重新點擊「身份綁定」重試。`);
        return;
      }

      const matchedPhones = matchedRows.filter(m =>
        m.dbPhone && (m.dbPhone.endsWith(cleanInputPhone) || cleanInputPhone === m.dbPhone)
      );

      if (matchedPhones.length > 1 && cleanInputPhone.length < 10) {
        replyTextMessage(replyToken, '⚠️ 檢測到有同名且末碼相同的志工資料，為確保帳號安全，請在對話框中直接輸入您的【完整 10 碼手機號碼】：');
        return;
      }

      const finalTarget = matchedPhones.length > 0 ? matchedPhones[0] : null;
      if (!finalTarget) {
        replyTextMessage(replyToken, '⚠️ 驗證失敗：您輸入的手機號碼與後台登記的資料不符，請重新點選「身份綁定」或聯繫管理員核對資料。');
        return;
      }

      if (finalTarget.currentUid !== '' && finalTarget.currentUid !== lineUid) {
        CacheService.getUserCache().remove(lineUid);
        replyTextMessage(replyToken, `⚠️ 綁定失敗：[${inputName}] 搭配此手機的帳號已被其他 LINE 綁定，請聯繫系統管理員。`);
        return;
      }

      sheet.getRange(finalTarget.rowIndex, uidIdx + 1).setValue(lineUid);
      CacheService.getUserCache().remove(lineUid);
      replyTextMessage(replyToken, `🎉 志工身份認證成功！\n\n歡迎 ${inputName} (編號: ${finalTarget.userId})！已為您開通盤點權限。`);
    }, true);
  } catch (e) {
    writeDebugLog('processDualBinding 失敗: ' + e.message);
    replyTextMessage(replyToken, '❌ 系統忙碌中，請稍後重新嘗試綁定。');
  }
}
