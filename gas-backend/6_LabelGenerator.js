/**
 * 模組 6：實體櫃位 QR Code 標籤自動排版工具 (gas-backend/6_LabelGenerator.js)
 * 版本：v3.0
 * 說明：自動聯表 LOC_MASTER 與 SUB_ZONE_DETAIL 產生 SHELF_QR_LABELS 工作表；
 *       直達網址優先指向 CONFIG.PWA_BASE_URL（新 Vue 3 PWA），未設定時暫退回 WEB_APP_URL。
 */

function generateShelfQrCodeSheet() {
  const pwaBase = getConfiguredPwaBaseUrl();
  const webAppBase = getConfiguredWebAppUrl();

  if (!pwaBase) {
    Logger.log('⚠️ 提醒：尚未設定 Script Properties 的 PWA_BASE_URL，將暫時使用 WEB_APP_URL 作為標籤網址前綴。');
  }

  return withSpreadsheet(ss => {
    const index = buildLocationIndex_(ss);
    if (!index.cells || index.cells.length === 0) {
      Logger.log('❌ 未解析到任何層格資料！請確認 SUB_ZONE_DETAIL 與 JSON 配置。');
      return 0;
    }

    const labelRows = index.cells.map(cell => {
      const floorAndSpace = [cell.floorName, cell.spaceName].filter(Boolean).join(' ');
      const directUrl = pwaBase
        ? `${pwaBase}/#/stocktake?cell=${encodeURIComponent(cell.cellCode)}`
        : `${webAppBase || 'https://script.google.com/macros/s/...'}` +
          `?mode=stocktake` +
          `&cell=${encodeURIComponent(cell.cellCode)}` +
          `&shelf=${encodeURIComponent(cell.shelfName)}` +
          `&box=${encodeURIComponent(cell.boxName)}` +
          `&space=${encodeURIComponent([cell.siteName, floorAndSpace, cell.zoneName].filter(Boolean).join(' '))}`;

      const qrFormula = `=IMAGE("https://api.qrserver.com/v1/create-qr-code/?size=220x220&margin=1&data=" & ENCODEURL("${directUrl}"))`;

      return [
        qrFormula,                     // A: QR Code 圖片
        cell.shortCode,                // B: 標籤短碼
        cell.siteName,                 // C: 據點
        floorAndSpace || cell.locId,   // D: 樓層與空間
        cell.zoneName,                 // E: 分區名稱
        cell.boxName,                  // F: 櫃位名稱
        cell.shelfName,                // G: 實體層格名稱
        cell.defaultItem || '無',       // H: 常態預設物資
        cell.cellCode,                 // I: 儲位格位全碼
        directUrl                      // J: 盤點直達網址
      ];
    });

    let targetSheet = ss.getSheetByName('SHELF_QR_LABELS');
    if (targetSheet) {
      targetSheet.clear();
    } else {
      targetSheet = ss.insertSheet('SHELF_QR_LABELS');
    }

    const headers = [
      'QR Code 二維碼',
      '標籤短碼',
      '據點',
      '樓層與空間',
      '分區名稱',
      '櫃位名稱',
      '實體層格名稱',
      '常態預設物資',
      '儲位格位全碼',
      '盤點直達網址'
    ];
    targetSheet.getRange(1, 1, 1, headers.length).setValues([headers]);
    targetSheet.getRange(2, 1, labelRows.length, headers.length).setValues(labelRows);

    targetSheet.setFrozenRows(1);
    targetSheet.getRange(1, 1, 1, headers.length)
      .setBackground('#166534')
      .setFontColor('#FFFFFF')
      .setFontWeight('bold')
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    targetSheet.setRowHeights(2, labelRows.length, 90);
    targetSheet.setColumnWidth(1, 95);
    targetSheet.setColumnWidth(2, 85);
    targetSheet.setColumnWidth(3, 100);
    targetSheet.setColumnWidth(4, 130);
    targetSheet.setColumnWidth(5, 110);
    targetSheet.setColumnWidth(6, 140);
    targetSheet.setColumnWidth(7, 150);
    targetSheet.setColumnWidth(8, 170);
    targetSheet.setColumnWidth(9, 160);
    targetSheet.setColumnWidth(10, 220);

    targetSheet.getRange(2, 1, labelRows.length, 3)
      .setHorizontalAlignment('center')
      .setVerticalAlignment('middle');

    targetSheet.getRange(2, 2, labelRows.length, 1)
      .setFontSize(14)
      .setFontWeight('bold')
      .setFontColor('#15803D');

    targetSheet.getRange(2, 4, labelRows.length, headers.length - 3)
      .setVerticalAlignment('middle')
      .setWrap(true);

    Logger.log(`🎉 成功生成 ${labelRows.length} 筆跨據點 QR Code 標籤資料（目標前綴：${pwaBase || webAppBase || '未設定'}）！`);
    return labelRows.length;
  }, true);
}
