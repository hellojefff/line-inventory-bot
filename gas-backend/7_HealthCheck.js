/**
 * 模組 7：上線前唯讀資料健檢與安全 Schema 增量初始化工具 (gas-backend/7_HealthCheck.js)
 * 版本：v3.0
 * 說明：
 *  - runDataHealthCheck()：嚴格唯讀，絕不修改任何試算表或 Drive 資料。
 *  - ensureV3Schema()：手動執行之安全增量初始化，僅於最右側新增缺少欄位及建立缺少工作表。
 */

const V3_SCHEMA_SPEC = {
  USER_MASTER: ['人員編號', '人員姓名', '手機號碼', '停用註記', '角色'],
  USER_SESSIONS: ['TOKEN', '人員編號', '人員姓名', '裝置說明', '建立時間', '到期時間', '狀態'],
  SKU_MASTER: ['品項編號', '大類代碼', '大類名稱', '物品名稱', '條碼編號', '封面圖片URL', '內頁圖片URL', '出版社', '版次與年份', '定價'],
  STOCKTAKE_LOG: ['流水編號', '日期時間', '人員編號', '儲位格位代碼', '品項編號', '物品名稱', '實清數量', '批次編號', '前次庫存', '狀態', '異動備註', 'ClientRequestId'],
  CURRENT_STOCK: ['場域編碼', '儲位格位代碼', '品項編號', '物品名稱', '現有庫存量'],
  LOC_MASTER: ['場域編碼', '據點', '樓層', '場域名稱', '儲位詳細說明'],
  SUB_ZONE_DETAIL: ['儲位明細編碼', '儲位分區名稱', '實體層格微細配置'],
  CATEGORY_MASTER: ['大類代碼', '大類名稱']
};

/**
 * 嚴格唯讀健檢腳本（請於 GAS 編輯器手動執行並檢視「執行記錄」）
 */
function runDataHealthCheck() {
  const report = {
    checkedAt: formatTaipeiIso_(new Date()),
    schema: { missingSheets: [], missingColumns: {} },
    barcodes: { totalScanned: 0, anomalyCount: 0, anomalies: [] },
    subZones: { totalRows: 0, invalidJsonRows: [], missingShelfFields: [], duplicateCellCodes: [], orphanZoneIds: [] },
    duplicateShortCodes: [],
    drive: { folderIdConfigured: false, folderAccess: '', folderPermission: '', folderOk: false, thumbnailChecks: [] }
  };

  const ss = SpreadsheetApp.openById(CONFIG.SPREADSHEET_ID);

  // ==================== 1. Schema 完備度檢查（唯讀） ====================
  Object.keys(V3_SCHEMA_SPEC).forEach(sheetName => {
    const sheet = ss.getSheetByName(sheetName);
    if (!sheet) {
      report.schema.missingSheets.push(sheetName);
      return;
    }
    const lastCol = sheet.getLastColumn();
    const headers = lastCol > 0
      ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => (h === null || h === undefined ? '' : h.toString().trim()))
      : [];
    const missingCols = V3_SCHEMA_SPEC[sheetName].filter(col => !headers.includes(col));
    if (missingCols.length > 0) {
      report.schema.missingColumns[sheetName] = missingCols;
    }
  });

  // ==================== 2. SKU_MASTER 條碼格式檢查（唯讀） ====================
  const driveSamples = [];
  const skuSheet = ss.getSheetByName('SKU_MASTER');
  if (skuSheet) {
    const data = skuSheet.getDataRange().getValues();
    if (data.length > 1) {
      const colMap = getSheetColumnIndexes(data[0]);
      const skuIdx = colMap['品項編號'];
      const nameIdx = colMap['物品名稱'];
      const bcIdx = colMap['條碼編號'] !== undefined ? colMap['條碼編號'] : colMap['ISBN/條碼'];
      const coverIdx = colMap['封面圖片URL'] !== undefined ? colMap['封面圖片URL'] : colMap['圖片網址'];
      const innerIdx = colMap['內頁圖片URL'] !== undefined ? colMap['內頁圖片URL'] : colMap['版權頁圖片URL'];

      for (let i = 1; i < data.length; i++) {
        const row = data[i];
        const skuId = skuIdx !== undefined && row[skuIdx] ? row[skuIdx].toString().trim() : '';
        const itemName = nameIdx !== undefined && row[nameIdx] ? row[nameIdx].toString().trim() : '';

        if (driveSamples.length < 5) {
          const rawUrl = (coverIdx !== undefined && row[coverIdx] ? row[coverIdx].toString().trim() : '') ||
            (innerIdx !== undefined && row[innerIdx] ? row[innerIdx].toString().trim() : '');
          const fid = extractDriveFileId(rawUrl);
          if (fid && !driveSamples.some(s => s.fileId === fid)) {
            driveSamples.push({ skuId: skuId, itemName: itemName, fileId: fid, rawUrl: rawUrl });
          }
        }

        if (bcIdx === undefined) continue;
        const rawBc = row[bcIdx];
        if (rawBc === '' || rawBc === null || rawBc === undefined) continue;

        report.barcodes.totalScanned++;
        const bcStr = rawBc.toString().trim();
        const issues = [];

        if (typeof rawBc === 'number' && Math.abs(rawBc) >= 1e10) {
          issues.push('數值型態長條碼（易轉科學記號或失真）');
        }
        if (/E\+\d+/i.test(bcStr)) {
          issues.push('已被轉為科學記號');
        }
        if (/[^0-9]/.test(bcStr)) {
          issues.push('含連字號/空白/非數字字元');
        }
        const digitsOnly = bcStr.replace(/[^0-9]/g, '');
        if (digitsOnly && ![8, 10, 12, 13].includes(digitsOnly.length)) {
          issues.push(`條碼長度異常 (${digitsOnly.length} 碼)`);
        }

        if (issues.length > 0) {
          report.barcodes.anomalies.push({
            rowNumber: i + 1,
            skuId: skuId,
            itemName: itemName,
            rawValue: bcStr,
            valueType: typeof rawBc,
            issues: issues
          });
        }
      }
      report.barcodes.anomalyCount = report.barcodes.anomalies.length;
    }
  }

  // ==================== 3. SUB_ZONE_DETAIL JSON 與孤兒 zoneId 檢查（唯讀） ====================
  const locMap = {};
  const locSheet = ss.getSheetByName('LOC_MASTER');
  if (locSheet) {
    const lData = locSheet.getDataRange().getValues();
    if (lData.length > 1) {
      const lCol = getSheetColumnIndexes(lData[0]);
      for (let i = 1; i < lData.length; i++) {
        const lid = lCol['場域編碼'] !== undefined && lData[i][lCol['場域編碼']]
          ? lData[i][lCol['場域編碼']].toString().trim()
          : '';
        if (!lid) continue;
        locMap[lid] = {
          siteName: lCol['據點'] !== undefined && lData[i][lCol['據點']] ? lData[i][lCol['據點']].toString().trim() : '',
          floorName: lCol['樓層'] !== undefined && lData[i][lCol['樓層']] ? lData[i][lCol['樓層']].toString().trim() : '',
          spaceName: lCol['儲位詳細說明'] !== undefined && lData[i][lCol['儲位詳細說明']]
            ? lData[i][lCol['儲位詳細說明']].toString().trim()
            : (lCol['場域名稱'] !== undefined && lData[i][lCol['場域名稱']] ? lData[i][lCol['場域名稱']].toString().trim() : lid)
        };
      }
    }
  }

  const cellCodeSeen = {};
  const shortCodeMap = {};
  const subSheet = ss.getSheetByName('SUB_ZONE_DETAIL');
  if (subSheet) {
    const sData = subSheet.getDataRange().getValues();
    if (sData.length > 1) {
      const sCol = getSheetColumnIndexes(sData[0]);
      const zoneIdIdx = sCol['儲位明細編碼'];
      const zoneNameIdx = sCol['儲位分區名稱'];
      const jsonIdx = sCol['實體層格微細配置'];

      report.subZones.totalRows = sData.length - 1;
      for (let i = 1; i < sData.length; i++) {
        const rowNum = i + 1;
        const zoneId = zoneIdIdx !== undefined && sData[i][zoneIdIdx] ? sData[i][zoneIdIdx].toString().trim() : '';
        const zoneName = zoneNameIdx !== undefined && sData[i][zoneNameIdx] ? sData[i][zoneNameIdx].toString().trim() : '';
        const jsonStr = jsonIdx !== undefined ? sData[i][jsonIdx] : '';

        if (zoneId) {
          const matchedLocId = matchLocIdForZone_(zoneId, locMap);
          if (!locMap[matchedLocId]) {
            report.subZones.orphanZoneIds.push({ rowNumber: rowNum, zoneId: zoneId, zoneName: zoneName, guessedLocId: matchedLocId });
          }
        }

        if (!jsonStr) {
          report.subZones.invalidJsonRows.push({ rowNumber: rowNum, zoneId: zoneId, reason: 'JSON 內容為空' });
          continue;
        }

        let boxes;
        try {
          boxes = JSON.parse(jsonStr);
        } catch (err) {
          report.subZones.invalidJsonRows.push({ rowNumber: rowNum, zoneId: zoneId, reason: `JSON 解析失敗: ${err.message}` });
          continue;
        }

        if (!Array.isArray(boxes)) {
          report.subZones.invalidJsonRows.push({ rowNumber: rowNum, zoneId: zoneId, reason: '根層結構非 JSON Array' });
          continue;
        }

        const matchedLocId = matchLocIdForZone_(zoneId, locMap);
        const locInfo = locMap[matchedLocId] || { siteName: '(未知據點)', floorName: '', spaceName: matchedLocId };

        boxes.forEach((box, bIdx) => {
          if (!box || !Array.isArray(box.shelves)) {
            report.subZones.missingShelfFields.push({ rowNumber: rowNum, zoneId: zoneId, detail: `boxes[${bIdx}] 缺少 shelves 陣列` });
            return;
          }
          box.shelves.forEach((shelf, sIdx) => {
            const cellCode = shelf && shelf.cell_code ? shelf.cell_code.toString().trim() : '';
            const shelfName = shelf && shelf.name ? shelf.name.toString().trim() : '';
            if (!cellCode || !shelfName) {
              report.subZones.missingShelfFields.push({
                rowNumber: rowNum,
                zoneId: zoneId,
                detail: `boxes[${bIdx}].shelves[${sIdx}] 缺少 cell_code 或 name`
              });
              return;
            }

            if (cellCodeSeen[cellCode]) {
              report.subZones.duplicateCellCodes.push({ cellCode: cellCode, rows: [cellCodeSeen[cellCode], rowNum] });
            } else {
              cellCodeSeen[cellCode] = rowNum;
            }

            const shortCode = cellCode.includes('#') ? cellCode.split('#')[1].trim().toUpperCase() : cellCode.toUpperCase();
            if (!shortCodeMap[shortCode]) shortCodeMap[shortCode] = [];
            shortCodeMap[shortCode].push({
              siteName: locInfo.siteName,
              floorName: locInfo.floorName,
              spaceName: locInfo.spaceName,
              zoneId: zoneId,
              cellCode: cellCode,
              shelfName: shelfName
            });
          });
        });
      }
    }
  }

  // ==================== 4. 跨據點短碼重複掃描（唯讀） ====================
  Object.keys(shortCodeMap).forEach(shortCode => {
    const entries = shortCodeMap[shortCode];
    if (entries.length > 1) {
      report.duplicateShortCodes.push({
        shortCode: shortCode,
        count: entries.length,
        entries: entries
      });
    }
  });

  // ==================== 5. Drive 圖片權限與縮圖載入抽查（唯讀） ====================
  const folderId = CONFIG.INBOUND_IMG_FOLDER_ID || PropertiesService.getScriptProperties().getProperty('INBOUND_IMG_FOLDER_ID') || '';
  if (folderId) {
    report.drive.folderIdConfigured = true;
    try {
      const folder = DriveApp.getFolderById(folderId);
      const access = folder.getSharingAccess();
      const permission = folder.getSharingPermission();
      report.drive.folderAccess = access.toString();
      report.drive.folderPermission = permission.toString();
      report.drive.folderOk = (
        access === DriveApp.Access.ANYONE ||
        access === DriveApp.Access.ANYONE_WITH_LINK
      ) && (
        permission === DriveApp.Permission.VIEW ||
        permission === DriveApp.Permission.COMMENT ||
        permission === DriveApp.Permission.EDIT
      );
    } catch (err) {
      report.drive.folderAccess = `ERROR: ${err.message}`;
    }
  }

  driveSamples.forEach(sample => {
    const thumbUrl = `https://lh3.googleusercontent.com/d/${sample.fileId}=w240`;
    try {
      const res = UrlFetchApp.fetch(thumbUrl, { method: 'get', followRedirects: true, muteHttpExceptions: true });
      const code = res.getResponseCode();
      const headers = res.getHeaders();
      const ct = headers['Content-Type'] || headers['content-type'] || '';
      report.drive.thumbnailChecks.push({
        skuId: sample.skuId,
        fileId: sample.fileId,
        thumbUrl: thumbUrl,
        httpStatus: code,
        contentType: ct,
        ok: code === 200 && ct.toLowerCase().startsWith('image/')
      });
    } catch (err) {
      report.drive.thumbnailChecks.push({
        skuId: sample.skuId,
        fileId: sample.fileId,
        thumbUrl: thumbUrl,
        httpStatus: 0,
        contentType: '',
        ok: false,
        error: err.message
      });
    }
  });

  // ==================== 輸出繁體中文摘要報告 ====================
  Logger.log('====================================================');
  Logger.log('📋 覺風物資管理系統 v3.0 — 上線前唯讀資料健檢報告');
  Logger.log(`檢查時間：${report.checkedAt}`);
  Logger.log('====================================================');
  Logger.log(`[1] Schema 完備度：缺少工作表 ${report.schema.missingSheets.length} 個 | 缺欄位工作表 ${Object.keys(report.schema.missingColumns).length} 個`);
  if (report.schema.missingSheets.length > 0) Logger.log(`    缺少工作表：${report.schema.missingSheets.join(', ')}`);
  Object.keys(report.schema.missingColumns).forEach(sn => {
    Logger.log(`    ${sn} 缺欄位：${report.schema.missingColumns[sn].join(', ')}`);
  });

  Logger.log(`[2] 條碼格式檢查：共掃描 ${report.barcodes.totalScanned} 筆，異常 ${report.barcodes.anomalyCount} 筆`);
  report.barcodes.anomalies.slice(0, 20).forEach(a => {
    Logger.log(`    第 ${a.rowNumber} 列 (${a.skuId} ${a.itemName}) 值="${a.rawValue}" [${a.issues.join(' / ')}]`);
  });

  Logger.log(`[3] SUB_ZONE_DETAIL JSON：共 ${report.subZones.totalRows} 列 | 無效 JSON ${report.subZones.invalidJsonRows.length} | 缺欄位 ${report.subZones.missingShelfFields.length} | 重複全碼 ${report.subZones.duplicateCellCodes.length} | 孤兒 zoneId ${report.subZones.orphanZoneIds.length}`);
  report.subZones.invalidJsonRows.forEach(r => Logger.log(`    JSON異常 第 ${r.rowNumber} 列 (${r.zoneId}): ${r.reason}`));
  report.subZones.orphanZoneIds.forEach(r => Logger.log(`    孤兒 zoneId 第 ${r.rowNumber} 列 (${r.zoneId}): 對應不到 ${r.guessedLocId}`));

  Logger.log(`[4] 跨據點短碼重複：共發現 ${report.duplicateShortCodes.length} 組重複短碼`);
  report.duplicateShortCodes.forEach(d => {
    Logger.log(`    短碼 ${d.shortCode} (${d.count} 處)：${d.entries.map(e => e.cellCode + '[' + e.siteName + ']').join(', ')}`);
  });

  Logger.log(`[5] Drive 資料夾權限：設定=${report.drive.folderIdConfigured} | Access=${report.drive.folderAccess} | Permission=${report.drive.folderPermission} | 可匿名檢視=${report.drive.folderOk}`);
  report.drive.thumbnailChecks.forEach(t => {
    Logger.log(`    縮圖抽查 ${t.skuId} (${t.fileId}): HTTP ${t.httpStatus} | ${t.contentType} | OK=${t.ok}`);
  });
  Logger.log('====================================================');

  return report;
}

/**
 * 安全增量 Schema 初始化工具（僅在最右側新增缺少標題欄與建立缺少工作表，不刪除或移動既有資料）
 */
function ensureV3Schema() {
  return withSpreadsheet(ss => {
    const addedSheets = [];
    const addedColumns = {};

    Object.keys(V3_SCHEMA_SPEC).forEach(sheetName => {
      const requiredCols = V3_SCHEMA_SPEC[sheetName];
      let sheet = ss.getSheetByName(sheetName);
      if (!sheet) {
        sheet = ss.insertSheet(sheetName);
        sheet.getRange(1, 1, 1, requiredCols.length).setValues([requiredCols]);
        addedSheets.push(sheetName);
        return;
      }

      const lastCol = sheet.getLastColumn();
      const beforeHeaders = lastCol > 0
        ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(h => (h === null || h === undefined ? '' : h.toString().trim()))
        : [];
      const missing = requiredCols.filter(col => !beforeHeaders.includes(col));
      if (missing.length > 0) {
        ensureColumnsOnSheet_(sheet, requiredCols);
        addedColumns[sheetName] = missing;
      }
    });

    Logger.log('====================================================');
    Logger.log('✅ ensureV3Schema 增量初始化完成');
    Logger.log(`新增工作表：${addedSheets.length > 0 ? addedSheets.join(', ') : '無'}`);
    Object.keys(addedColumns).forEach(sn => {
      Logger.log(`新增欄位 (${sn})：${addedColumns[sn].join(', ')}`);
    });
    if (addedSheets.length === 0 && Object.keys(addedColumns).length === 0) {
      Logger.log('🎉 所有 v3.0 工作表與欄位皆已就緒，無需異動！');
    }
    Logger.log('====================================================');

    return { addedSheets: addedSheets, addedColumns: addedColumns };
  }, true);
}
