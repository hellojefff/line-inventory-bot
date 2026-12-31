/**
 * 模組 8：盤點進度統計報表聚合與 CacheService 快取服務 (gas-backend/8_ReportService.js)
 * 版本：v3.2
 * 說明：
 *  - 聚合「據點 → 空間 → 區域」總格數、已盤、未盤、完成率、最後盤點時間與未盤清單
 *  - 嚴格於 GAS 端驗證角色：volunteer 僅能看本據點進度與未盤清單，絕不回傳完整 details 明細
 *  - 使用 CacheService.getScriptCache() 分塊快取 4 分鐘（forceRefresh 可強制重算）
 */

const REPORT_CACHE_META_KEY = 'JF_REPORT_SUMMARY_V1_META';
const REPORT_CACHE_CHUNK_PREFIX = 'JF_REPORT_SUMMARY_V1_C';
const REPORT_CACHE_CHUNK_SIZE = 85000;
const REPORT_CACHE_MAX_CHUNKS = 12;

function getReportCache_() {
  try {
    const cache = CacheService.getScriptCache();
    const metaStr = cache.get(REPORT_CACHE_META_KEY);
    if (!metaStr) return null;
    const meta = JSON.parse(metaStr);
    const count = Number(meta && meta.chunks) || 0;
    if (count <= 0 || count > REPORT_CACHE_MAX_CHUNKS) return null;

    const keys = [];
    for (let i = 0; i < count; i++) {
      keys.push(REPORT_CACHE_CHUNK_PREFIX + i);
    }
    const map = cache.getAll(keys);
    let fullStr = '';
    for (let i = 0; i < count; i++) {
      const part = map[REPORT_CACHE_CHUNK_PREFIX + i];
      if (!part) return null;
      fullStr += part;
    }
    return JSON.parse(fullStr);
  } catch (e) {
    return null;
  }
}

function putReportCache_(obj) {
  try {
    const ttl = CONFIG.REPORT_CACHE_TTL_SEC || 240;
    const json = JSON.stringify(obj);
    const totalChunks = Math.ceil(json.length / REPORT_CACHE_CHUNK_SIZE);
    if (totalChunks > REPORT_CACHE_MAX_CHUNKS) return;

    const cache = CacheService.getScriptCache();
    const batch = {};
    for (let i = 0; i < totalChunks; i++) {
      batch[REPORT_CACHE_CHUNK_PREFIX + i] = json.slice(
        i * REPORT_CACHE_CHUNK_SIZE,
        (i + 1) * REPORT_CACHE_CHUNK_SIZE
      );
    }
    batch[REPORT_CACHE_META_KEY] = JSON.stringify({
      chunks: totalChunks,
      cachedAt: formatTaipeiIso_(new Date())
    });
    cache.putAll(batch, ttl);
  } catch (e) {
    writeDebugLog('putReportCache_ 警告: ' + e.message);
  }
}

function invalidateReportCache_() {
  try {
    const cache = CacheService.getScriptCache();
    const keys = [REPORT_CACHE_META_KEY];
    for (let i = 0; i < REPORT_CACHE_MAX_CHUNKS; i++) {
      keys.push(REPORT_CACHE_CHUNK_PREFIX + i);
    }
    cache.removeAll(keys);
  } catch (e) {}
}

function extractSiteCodeFromLocId_(locId) {
  if (!locId) return '';
  const s = locId.toString().trim().toUpperCase();
  return s.includes('-') ? s.split('-')[0] : s;
}

function formatShortDateTime_(val) {
  if (!val) return { ms: 0, text: '' };
  let d = null;
  if (val instanceof Date && !isNaN(val.getTime())) {
    d = val;
  } else {
    const parsed = new Date(val.toString().replace(' ', 'T'));
    if (!isNaN(parsed.getTime())) {
      d = parsed;
    } else {
      return { ms: 0, text: val.toString().trim() };
    }
  }
  return {
    ms: d.getTime(),
    text: Utilities.formatDate(d, 'GMT+8', 'yyyy-MM-dd HH:mm')
  };
}

/**
 * 讀取試算表並建立全據點盤點快照（供快取共用）
 */
function buildFullReportSnapshot_() {
  return withSpreadsheet(ss => {
    const locIndex = buildLocationIndex_(ss);

    // 1. 整理所有據點清單（含目前尚未細分格位的據點如北投、新竹）
    const siteMap = {};
    Object.keys(locIndex.locMap).forEach(lid => {
      const info = locIndex.locMap[lid];
      const siteName = info.siteName || lid;
      const siteCode = extractSiteCodeFromLocId_(info.locId);
      if (!siteMap[siteName]) {
        siteMap[siteName] = {
          siteCode: siteCode || siteName,
          siteName: siteName
        };
      }
    });
    const availableSites = Object.keys(siteMap).map(k => siteMap[k]);

    // 2. 人員編號 -> 姓名對照表
    const userNameMap = {};
    const userSheet = ss.getSheetByName('USER_MASTER');
    if (userSheet) {
      const uData = userSheet.getDataRange().getValues();
      if (uData.length > 1) {
        const uCol = getSheetColumnIndexes(uData[0]);
        const uidIdx = uCol['人員編號'];
        const uNameIdx = uCol['人員姓名'];
        if (uidIdx !== undefined && uNameIdx !== undefined) {
          for (let i = 1; i < uData.length; i++) {
            const uid = uData[i][uidIdx] ? uData[i][uidIdx].toString().trim() : '';
            const uname = uData[i][uNameIdx] ? uData[i][uNameIdx].toString().trim() : '';
            if (uid) userNameMap[uid] = uname || uid;
          }
        }
      }
    }

    // 3. 彙整 STOCKTAKE_LOG（排除軟作廢 VOIDED）
    const logByCell = {};
    const logSheet = ss.getSheetByName('STOCKTAKE_LOG');
    if (logSheet) {
      const lData = logSheet.getDataRange().getValues();
      if (lData.length > 1) {
        const lCol = getSheetColumnIndexes(lData[0]);
        const dtIdx = lCol['日期時間'];
        const uidIdx = lCol['人員編號'];
        const cellIdx = lCol['儲位格位代碼'];
        const skuIdx = lCol['品項編號'];
        const nameIdx = lCol['物品名稱'];
        const qtyIdx = lCol['實清數量'];
        const statusIdx = lCol['狀態'];

        for (let i = 1; i < lData.length; i++) {
          const row = lData[i];
          const status = statusIdx !== undefined && row[statusIdx]
            ? row[statusIdx].toString().trim().toUpperCase()
            : 'ACTIVE';
          if (status === 'VOIDED') continue;

          const rawCell = cellIdx !== undefined && row[cellIdx] ? row[cellIdx].toString().trim() : '';
          if (!rawCell) continue;
          const cellKey = rawCell.toUpperCase();

          const dtInfo = formatShortDateTime_(dtIdx !== undefined ? row[dtIdx] : '');
          const rawUid = uidIdx !== undefined && row[uidIdx] ? row[uidIdx].toString().trim() : '';
          const operatorName = userNameMap[rawUid] || rawUid;
          const skuId = skuIdx !== undefined && row[skuIdx] ? row[skuIdx].toString().trim() : '';
          const itemName = nameIdx !== undefined && row[nameIdx] ? row[nameIdx].toString().trim() : skuId;
          const qty = qtyIdx !== undefined ? (Number(row[qtyIdx]) || 0) : 0;

          if (!logByCell[cellKey]) {
            logByCell[cellKey] = {
              activeLogCount: 0,
              lastCountedAtMs: 0,
              lastCountedAt: '',
              lastCountedBy: '',
              latestBySku: {}
            };
          }

          const bucket = logByCell[cellKey];
          bucket.activeLogCount++;
          if (dtInfo.ms >= bucket.lastCountedAtMs) {
            bucket.lastCountedAtMs = dtInfo.ms;
            bucket.lastCountedAt = dtInfo.text;
            if (operatorName) bucket.lastCountedBy = operatorName;
          }
          if (skuId) {
            bucket.latestBySku[skuId] = { itemName: itemName, qty: qty };
          }
        }
      }
    }

    // 4. 彙整 CURRENT_STOCK
    const stockByCell = {};
    const stockSheet = ss.getSheetByName('CURRENT_STOCK');
    if (stockSheet) {
      const sData = stockSheet.getDataRange().getValues();
      if (sData.length > 1) {
        const sCol = getSheetColumnIndexes(sData[0]);
        const sCellIdx = sCol['儲位格位代碼'];
        const sSkuIdx = sCol['品項編號'];
        const sNameIdx = sCol['物品名稱'];
        const sQtyIdx = sCol['現有庫存量'];

        for (let i = 1; i < sData.length; i++) {
          const row = sData[i];
          const rawCell = sCellIdx !== undefined && row[sCellIdx] ? row[sCellIdx].toString().trim() : '';
          if (!rawCell) continue;
          const cellKey = rawCell.toUpperCase();
          const skuId = sSkuIdx !== undefined && row[sSkuIdx] ? row[sSkuIdx].toString().trim() : '';
          const itemName = sNameIdx !== undefined && row[sNameIdx] ? row[sNameIdx].toString().trim() : skuId;
          const qty = sQtyIdx !== undefined ? (Number(row[sQtyIdx]) || 0) : 0;

          if (!stockByCell[cellKey]) {
            stockByCell[cellKey] = [];
          }
          stockByCell[cellKey].push({
            skuId: skuId,
            itemName: itemName,
            qty: qty
          });
        }
      }
    }

    // 5. 合併成完整格位狀態清單
    const cellRecords = locIndex.cells.map(c => {
      const key = c.cellCode.toUpperCase();
      const logInfo = logByCell[key] || null;
      const stockItems = stockByCell[key] || [];
      const siteCode = extractSiteCodeFromLocId_(c.locId);

      // 若有未作廢盤點紀錄或 CURRENT_STOCK 既有資料，皆視為已盤點
      const counted = !!(logInfo && logInfo.activeLogCount > 0) || stockItems.length > 0;

      let effectiveItems = stockItems;
      if (effectiveItems.length === 0 && logInfo) {
        effectiveItems = Object.keys(logInfo.latestBySku).map(sid => ({
          skuId: sid,
          itemName: logInfo.latestBySku[sid].itemName,
          qty: logInfo.latestBySku[sid].qty
        }));
      }

      const skuCount = effectiveItems.length;
      const totalQty = effectiveItems.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
      const previewParts = effectiveItems
        .slice(0, 3)
        .map(it => `${it.itemName}×${it.qty}`);
      const itemsSummary = skuCount > 3
        ? `${previewParts.join('、')}…等${skuCount}項`
        : previewParts.join('、');

      return {
        siteCode: siteCode || c.siteName,
        siteName: c.siteName || siteCode,
        floorName: c.floorName || '',
        locId: c.locId,
        spaceName: c.spaceName || c.locId,
        zoneId: c.zoneId,
        zoneName: c.zoneName || c.zoneId,
        boxName: c.boxName || '',
        cellCode: c.cellCode,
        shortCode: c.shortCode,
        cellName: c.shelfName || c.shortCode,
        defaultItem: c.defaultItem || '',
        counted: counted,
        lastCountedAt: logInfo ? logInfo.lastCountedAt : '',
        lastCountedAtMs: logInfo ? logInfo.lastCountedAtMs : 0,
        lastCountedBy: logInfo ? logInfo.lastCountedBy : '',
        skuCount: skuCount,
        totalQty: totalQty,
        itemsSummary: itemsSummary
      };
    });

    return {
      generatedAt: formatTaipeiIso_(new Date()),
      availableSites: availableSites,
      cellRecords: cellRecords
    };
  }, false);
}

/**
 * 報表摘要與明細查詢 API（report.summary）
 * @param {{userId: string, name: string, role: string, siteName?: string}} authUser
 * @param {{siteCode?: string, forceRefresh?: boolean}} payload
 */
function getInventoryReportSummary(authUser, payload) {
  const opts = payload || {};
  const isPrivileged = isManagerOrAdminRole_(authUser);
  const forceRefresh = !!opts.forceRefresh;

  if (forceRefresh) {
    invalidateReportCache_();
  }

  let snapshot = forceRefresh ? null : getReportCache_();
  let cached = !!snapshot;
  if (!snapshot) {
    snapshot = buildFullReportSnapshot_();
    putReportCache_(snapshot);
    cached = false;
  }

  // 後端強制權限控管：volunteer 只能看本據點，忽略任何前端傳入的跨據點參數
  const requestedSiteRaw = opts.siteCode ? opts.siteCode.toString().trim() : '';
  let effectiveSiteFilter = '';
  if (!isPrivileged) {
    effectiveSiteFilter = authUser.siteName || '大安覺風';
  } else if (requestedSiteRaw && requestedSiteRaw.toUpperCase() !== 'ALL') {
    effectiveSiteFilter = requestedSiteRaw;
  }

  const filteredCells = effectiveSiteFilter
    ? snapshot.cellRecords.filter(r =>
        r.siteName === effectiveSiteFilter ||
        r.siteCode.toUpperCase() === effectiveSiteFilter.toUpperCase()
      )
    : snapshot.cellRecords;

  // 依「據點 → 空間 → 區域」聚合
  const siteGroupMap = {};
  let totalCells = 0;
  let countedCells = 0;
  let globalLastMs = 0;
  let globalLastText = '';

  filteredCells.forEach(r => {
    totalCells++;
    if (r.counted) countedCells++;
    if (r.lastCountedAtMs > globalLastMs) {
      globalLastMs = r.lastCountedAtMs;
      globalLastText = r.lastCountedAt;
    }

    if (!siteGroupMap[r.siteName]) {
      siteGroupMap[r.siteName] = {
        siteCode: r.siteCode,
        siteName: r.siteName,
        totalCells: 0,
        countedCells: 0,
        lastMs: 0,
        lastCountedAt: '',
        spaceMap: {}
      };
    }
    const sg = siteGroupMap[r.siteName];
    sg.totalCells++;
    if (r.counted) sg.countedCells++;
    if (r.lastCountedAtMs > sg.lastMs) {
      sg.lastMs = r.lastCountedAtMs;
      sg.lastCountedAt = r.lastCountedAt;
    }

    if (!sg.spaceMap[r.locId]) {
      sg.spaceMap[r.locId] = {
        locId: r.locId,
        floorName: r.floorName,
        spaceName: r.spaceName,
        totalCells: 0,
        countedCells: 0,
        lastMs: 0,
        lastCountedAt: '',
        zoneMap: {}
      };
    }
    const sp = sg.spaceMap[r.locId];
    sp.totalCells++;
    if (r.counted) sp.countedCells++;
    if (r.lastCountedAtMs > sp.lastMs) {
      sp.lastMs = r.lastCountedAtMs;
      sp.lastCountedAt = r.lastCountedAt;
    }

    if (!sp.zoneMap[r.zoneId]) {
      sp.zoneMap[r.zoneId] = {
        zoneId: r.zoneId,
        zoneName: r.zoneName,
        totalCells: 0,
        countedCells: 0,
        lastMs: 0,
        lastCountedAt: '',
        uncountedList: []
      };
    }
    const zn = sp.zoneMap[r.zoneId];
    zn.totalCells++;
    if (r.counted) {
      zn.countedCells++;
    } else {
      zn.uncountedList.push({
        cellCode: r.cellCode,
        shortCode: r.shortCode,
        cellName: r.cellName,
        boxName: r.boxName,
        defaultItem: r.defaultItem
      });
    }
    if (r.lastCountedAtMs > zn.lastMs) {
      zn.lastMs = r.lastCountedAtMs;
      zn.lastCountedAt = r.lastCountedAt;
    }
  });

  const calcRate = (done, total) => (total > 0 ? Math.round((done / total) * 1000) / 10 : 0);

  const sites = Object.keys(siteGroupMap).map(siteKey => {
    const sg = siteGroupMap[siteKey];
    const spaces = Object.keys(sg.spaceMap).map(locKey => {
      const sp = sg.spaceMap[locKey];
      const zones = Object.keys(sp.zoneMap).map(zKey => {
        const zn = sp.zoneMap[zKey];
        const uncountedCells = zn.totalCells - zn.countedCells;
        return {
          zoneId: zn.zoneId,
          zoneName: zn.zoneName,
          totalCells: zn.totalCells,
          countedCells: zn.countedCells,
          uncountedCells: uncountedCells,
          completionRate: calcRate(zn.countedCells, zn.totalCells),
          lastCountedAt: zn.lastCountedAt,
          uncountedList: zn.uncountedList
        };
      });
      return {
        locId: sp.locId,
        floorName: sp.floorName,
        spaceName: sp.spaceName,
        totalCells: sp.totalCells,
        countedCells: sp.countedCells,
        uncountedCells: sp.totalCells - sp.countedCells,
        completionRate: calcRate(sp.countedCells, sp.totalCells),
        lastCountedAt: sp.lastCountedAt,
        zones: zones
      };
    });
    return {
      siteCode: sg.siteCode,
      siteName: sg.siteName,
      totalCells: sg.totalCells,
      countedCells: sg.countedCells,
      uncountedCells: sg.totalCells - sg.countedCells,
      completionRate: calcRate(sg.countedCells, sg.totalCells),
      lastCountedAt: sg.lastCountedAt,
      spaces: spaces
    };
  });

  const visibleSites = isPrivileged
    ? snapshot.availableSites
    : snapshot.availableSites.filter(s => s.siteName === (authUser.siteName || '大安覺風'));

  // 僅 manager / admin 回傳完整明細清單供明細表與 CSV 匯出使用
  const details = isPrivileged
    ? filteredCells.map(r => ({
        siteCode: r.siteCode,
        siteName: r.siteName,
        floorName: r.floorName,
        locId: r.locId,
        spaceName: r.spaceName,
        zoneId: r.zoneId,
        zoneName: r.zoneName,
        boxName: r.boxName,
        cellCode: r.cellCode,
        shortCode: r.shortCode,
        cellName: r.cellName,
        status: r.counted ? 'COUNTED' : 'UNCOUNTED',
        lastCountedAt: r.lastCountedAt,
        lastCountedBy: r.lastCountedBy,
        skuCount: r.skuCount,
        totalQty: r.totalQty,
        itemsSummary: r.itemsSummary
      }))
    : [];

  return {
    generatedAt: snapshot.generatedAt,
    cached: cached,
    role: normalizeUserRole_(authUser.role),
    selectedSite: effectiveSiteFilter || 'ALL',
    canSwitchSite: isPrivileged,
    canExport: isPrivileged,
    availableSites: visibleSites,
    kpi: {
      totalCells: totalCells,
      countedCells: countedCells,
      uncountedCells: totalCells - countedCells,
      completionRate: calcRate(countedCells, totalCells),
      lastCountedAt: globalLastText
    },
    sites: sites,
    details: details
  };
}
