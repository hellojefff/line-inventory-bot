/**
 * 維護工具：批次補漏書籍版權頁資料 (gas-backend/backfillBookMetadataFromImages.js)
 * 版本：v3.0
 * 說明：鎖定「大類代碼 H」且「有內頁圖片URL」且「缺出版社/版次與年份/定價」的書籍，
 *       統一改呼叫 5_AiService.js 的 aiAnalyzeSingleCip()，享有三段模型容錯備援。
 */

function backfillBookMetadataFromImages() {
  return withSpreadsheet(ss => {
    const sheet = ss.getSheetByName('SKU_MASTER');
    if (!sheet) {
      Logger.log('❌ 找不到 SKU_MASTER 工作表');
      return;
    }

    const dataRange = sheet.getDataRange();
    const data = dataRange.getValues();
    if (data.length <= 1) return;

    const colMap = getSheetColumnIndexes(data[0]);
    const skuIdx = colMap['品項編號'];
    const cateCodeIdx = colMap['大類代碼'];
    const nameIdx = colMap['物品名稱'];
    const innerIdx = colMap['內頁圖片URL'] !== undefined ? colMap['內頁圖片URL'] : colMap['版權頁圖片URL'];
    const publisherIdx = colMap['出版社'];
    const editionIdx = colMap['版次與年份'];
    const priceIdx = colMap['定價'];

    if (publisherIdx === undefined || editionIdx === undefined || priceIdx === undefined) {
      Logger.log('❌ SKU_MASTER 缺少 出版社 / 版次與年份 / 定價 欄位（請先執行 ensureV3Schema）');
      return;
    }
    if (innerIdx === undefined) {
      Logger.log('❌ SKU_MASTER 缺少 內頁圖片URL 欄位（請先執行 ensureV3Schema）');
      return;
    }

    const pendingTasks = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      const skuId = skuIdx !== undefined && row[skuIdx] ? row[skuIdx].toString().trim() : '';
      const cateCode = cateCodeIdx !== undefined && row[cateCodeIdx] ? row[cateCodeIdx].toString().trim().toUpperCase() : '';
      if (cateCode !== 'H') continue;

      const hasPublisher = !!row[publisherIdx];
      const hasEdition = !!row[editionIdx];
      const hasPrice = !!row[priceIdx];
      if (hasPublisher && hasEdition && hasPrice) continue;

      const innerImgUrl = row[innerIdx] ? row[innerIdx].toString().trim() : '';
      if (!innerImgUrl) continue;

      const fileId = extractDriveFileId(innerImgUrl);
      if (!fileId) continue;

      pendingTasks.push({
        rowIndex: i,
        rowNumber: i + 1,
        skuId: skuId,
        name: nameIdx !== undefined && row[nameIdx] ? row[nameIdx].toString().trim() : '',
        fileId: fileId,
        hasPublisher: hasPublisher,
        hasEdition: hasEdition,
        hasPrice: hasPrice
      });
    }

    Logger.log(`⚡ 預先檢查完成！全表共 ${data.length - 1} 筆，待補齊書籍共 ${pendingTasks.length} 筆。`);
    if (pendingTasks.length === 0) {
      Logger.log('🎉 沒有需要補齊的書籍！');
      return;
    }

    let updatedCount = 0;
    for (let t = 0; t < pendingTasks.length; t++) {
      const task = pendingTasks[t];
      try {
        const file = DriveApp.getFileById(task.fileId);
        const blob = file.getBlob();
        const base64Data = Utilities.base64Encode(blob.getBytes());
        const mimeType = blob.getContentType();

        const meta = aiAnalyzeSingleCip(base64Data, mimeType);

        let changed = false;
        if (!task.hasPublisher && meta.publisher) {
          data[task.rowIndex][publisherIdx] = meta.publisher;
          changed = true;
        }
        if (!task.hasEdition && meta.edition) {
          data[task.rowIndex][editionIdx] = meta.edition;
          changed = true;
        }
        if (!task.hasPrice && meta.price) {
          data[task.rowIndex][priceIdx] = meta.price;
          changed = true;
        }

        if (changed) {
          Logger.log(`[成功提取] 第 ${task.rowNumber} 列: ${task.name} (${task.skuId}) ➔ 出版社: ${meta.publisher || '無'} | 版次: ${meta.edition || '無'} | 定價: ${meta.price || '無'}`);
          updatedCount++;
        }
        Utilities.sleep(500);
      } catch (err) {
        Logger.log(`處理第 ${task.rowNumber} 列 (${task.name}) 錯誤: ${err.message}`);
        if (err && err.code === ERR_CODE.AI_UNAVAILABLE) {
          Logger.log('⚠️ AI 服務暫不可用，中止後續批次以免浪費配額。');
          break;
        }
      }
    }

    if (updatedCount > 0) {
      dataRange.setValues(data);
      Logger.log(`💾 批次寫入完畢！共成功更新 ${updatedCount} 筆書籍資料。`);
    } else {
      Logger.log('執行完成，本次未更新任何欄位。');
    }
  }, true);
}
