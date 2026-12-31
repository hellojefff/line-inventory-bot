/**
 * 模組 2A：統一 doPost JSON API 路由器 (gas-backend/2_ApiRouter.js)
 * 版本：v3.0
 * 說明：
 *  - 統一回應契約 { ok, code, message, data }
 *  - 寫入型 Action 支援 clientRequestId 冪等快取（CacheService.getScriptCache, TTL 120s）
 *  - 除了 auth.bind 外，所有 Action 皆須通過 verifySessionToken(token)
 */

const IDEMPOTENT_ACTIONS = {
  'sku.create': true,
  'stock.batchSubmit': true,
  'stock.correct': true,
  'stock.void': true,
  'stock.delete': true
};

function jsonResponse_(ok, code, message, data) {
  const body = JSON.stringify({
    ok: !!ok,
    code: code || (ok ? ERR_CODE.OK : ERR_CODE.INTERNAL_ERROR),
    message: message || (ok ? '操作成功' : '發生錯誤'),
    data: data || {}
  });
  return ContentService
    .createTextOutput(body)
    .setMimeType(ContentService.MimeType.JSON);
}

function rawJsonTextOutput_(jsonStr) {
  return ContentService
    .createTextOutput(jsonStr)
    .setMimeType(ContentService.MimeType.JSON);
}

function buildSuccessJson_(data, message) {
  return JSON.stringify({
    ok: true,
    code: ERR_CODE.OK,
    message: message || '操作成功',
    data: data || {}
  });
}

/**
 * 統一 API 入口（由 2_Main.js 的 doPost 在偵測到 action 欄位時呼叫）
 */
function handleApiRequest(requestBody) {
  const action = requestBody && requestBody.action ? requestBody.action.toString().trim() : '';
  const token = requestBody && requestBody.token ? requestBody.token.toString().trim() : '';
  const clientRequestId = requestBody && requestBody.clientRequestId ? requestBody.clientRequestId.toString().trim() : '';
  const payload = (requestBody && requestBody.payload && typeof requestBody.payload === 'object') ? requestBody.payload : {};

  if (!action) {
    return jsonResponse_(false, ERR_CODE.VALIDATION_ERROR, '缺少 action 參數', {});
  }

  try {
    // 1. 免 Token 端點：實名綁定 / 人員切換 PIN 驗證
    if (action === 'auth.bind') {
      const bindResult = bindVolunteerSession(payload);
      return rawJsonTextOutput_(buildSuccessJson_(bindResult, '認證成功'));
    }

    if (action === 'auth.verifyPin') {
      const verifyResult = verifyPinAndIssueSession(payload, token);
      return rawJsonTextOutput_(buildSuccessJson_(verifyResult, '身分驗證成功'));
    }

    // 2. 其他所有端點強制驗證 Session Token
    const authUser = verifySessionToken(token);

    // 3. 寫入型 Action 冪等防重（120 秒 TTL）
    const isIdempotent = !!IDEMPOTENT_ACTIONS[action];
    const cache = isIdempotent && clientRequestId ? CacheService.getScriptCache() : null;
    const cacheKey = cache ? `IDEM_${action}_${clientRequestId}` : '';

    if (cache && cacheKey) {
      const cached = cache.get(cacheKey);
      if (cached) {
        return rawJsonTextOutput_(cached);
      }
    }

    // 4. 路由分發
    const result = dispatchApiAction_(action, authUser, payload, clientRequestId);
    const jsonText = buildSuccessJson_(result.data, result.message);

    if (cache && cacheKey && jsonText.length < 95000) {
      cache.put(cacheKey, jsonText, CONFIG.IDEMPOTENCY_TTL_SEC || 120);
    }

    return rawJsonTextOutput_(jsonText);
  } catch (err) {
    if (err && err.code) {
      return jsonResponse_(false, err.code, err.message, err.data || {});
    }
    writeDebugLog(`[API 未預期錯誤] action=${action}: ${err && err.stack ? err.stack : err}`);
    return jsonResponse_(false, ERR_CODE.INTERNAL_ERROR, '系統暫時發生異常，請稍後再試', {});
  }
}

function dispatchApiAction_(action, authUser, payload, clientRequestId) {
  switch (action) {
    // ==================== 身分驗證 ====================
    case 'auth.me':
      return {
        message: '驗證成功',
        data: {
          user: {
            userId: authUser.userId,
            name: authUser.name,
            dept: authUser.dept,
            title: authUser.title,
            role: authUser.role,
            siteName: authUser.siteName
          }
        }
      };

    case 'auth.listUsers': {
      const listRes = listSwitchableUsers();
      return {
        message: '取得人員清單成功',
        data: listRes
      };
    }

    case 'auth.logout': {
      const res = revokeSessionToken(authUser.token);
      return {
        message: '已安全登出，可切換其他志工帳號',
        data: res
      };
    }

    // ==================== 儲位動態解析 ====================
    case 'loc.resolve': {
      const loc = resolveLocation(payload);
      return {
        message: '已定位格位',
        data: loc
      };
    }

    case 'loc.tree': {
      const tree = getLocationTree(payload);
      return {
        message: '取得儲位清單成功',
        data: tree
      };
    }

    // ==================== SKU 主檔查詢與建檔 ====================
    case 'sku.categories': {
      const categories = getCategoryMasterList();
      return {
        message: '取得大類清單成功',
        data: { categories: categories }
      };
    }

    case 'sku.search': {
      const keyword = payload.keyword || '';
      const barcode = payload.barcode || '';
      const author = payload.author || '';
      const limit = Number(payload.limit) > 0 ? Math.min(Number(payload.limit), 50) : 30;
      const matched = findSKU(keyword, barcode, author, limit);
      const candidates = matched.map(formatSkuCandidate_);
      return {
        message: `找到 ${candidates.length} 筆物資`,
        data: { candidates: candidates }
      };
    }

    case 'sku.create': {
      const created = appendSkuMasterRecord({
        name: payload.itemName || payload.name || '',
        author: payload.author || '',
        category: payload.category || '',
        categoryCode: payload.categoryCode || '',
        unit: payload.unit || '本',
        barcode: payload.barcode || '',
        imageUrl: payload.imageUrl || payload.coverUrl || '',
        innerImageUrl: payload.innerImageUrl || payload.innerUrl || '',
        publisher: payload.publisher || '',
        edition: payload.edition || '',
        price: payload.price || '',
        source: payload.source || 'PWA拍照入庫',
        creator: authUser.name || authUser.userId
      });
      const note = created.isExisting ? '（主檔已存在，已補齊空白資料）' : '（新建物資）';
      return {
        message: `成功建立品項：${created.id} ${created.name} ${note}`,
        data: {
          skuId: created.id,
          itemName: created.name,
          isExisting: created.isExisting
        }
      };
    }

    // ==================== AI 影像辨識 ====================
    case 'ai.analyzeInboundDual': {
      const mimeType = payload.mimeType || 'image/jpeg';
      const coverBase64 = payload.coverBase64 || '';
      const innerBase64 = payload.innerBase64 || '';
      if (!coverBase64 && !innerBase64) {
        throw createAppError(ERR_CODE.VALIDATION_ERROR, '請至少上傳封面或版權頁其中一張照片');
      }

      const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMdd_HHmmss');
      let coverUrl = '';
      let coverThumbUrl = '';
      let innerUrl = '';
      let innerThumbUrl = '';

      if (coverBase64) {
        const upCover = uploadBase64ToDrive(coverBase64, mimeType, `COVER_${ts}.jpg`);
        coverUrl = upCover.driveUrl;
        coverThumbUrl = upCover.thumbUrl;
      }
      if (innerBase64) {
        const upInner = uploadBase64ToDrive(innerBase64, mimeType, `CIP_${ts}.jpg`);
        innerUrl = upInner.driveUrl;
        innerThumbUrl = upInner.thumbUrl;
      }

      try {
        const ai = aiAnalyzeInboundDual(coverBase64, innerBase64, mimeType);
        return {
          message: 'AI 雙照比對辨識完成',
          data: {
            imageUrl: coverUrl,
            coverThumbUrl: coverThumbUrl,
            innerImageUrl: innerUrl,
            innerThumbUrl: innerThumbUrl,
            recognizedName: ai.itemName,
            author: ai.author,
            barcode: ai.barcode,
            category: ai.category,
            publisher: ai.publisher,
            edition: ai.edition,
            price: ai.price
          }
        };
      } catch (aiErr) {
        if (aiErr && aiErr.code === ERR_CODE.AI_UNAVAILABLE) {
          throw createAppError(ERR_CODE.AI_UNAVAILABLE, '照片已上傳成功，但 AI 辨識服務暫時無法使用，請手動填寫資料', {
            imageUrl: coverUrl,
            coverThumbUrl: coverThumbUrl,
            innerImageUrl: innerUrl,
            innerThumbUrl: innerThumbUrl
          });
        }
        throw aiErr;
      }
    }

    case 'ai.analyzeStocktake': {
      const base64Data = payload.base64Data || '';
      const mimeType = payload.mimeType || 'image/jpeg';
      const recognizedList = aiAnalyzeStocktakeMulti(base64Data, mimeType);

      const items = recognizedList.map(rec => {
        const matched = (rec.itemName || rec.barcode || rec.author)
          ? findSKU(rec.itemName, rec.barcode, rec.author, 15)
          : [];
        return {
          rawName: rec.itemName,
          rawAuthor: rec.author,
          rawBarcode: rec.barcode,
          candidates: matched.map(formatSkuCandidate_)
        };
      });

      return {
        message: items.length > 0 ? `成功辨識 ${items.length} 件物資` : '未辨識出清楚物資，請靠近重拍或改用手動搜尋',
        data: { items: items }
      };
    }

    // ==================== 現場補圖與盤點異動 ====================
    case 'stock.updateCover': {
      const skuId = payload.skuId ? payload.skuId.toString().trim() : '';
      const base64Data = payload.base64Data || '';
      const mimeType = payload.mimeType || 'image/jpeg';
      if (!skuId) throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少品項編號 (skuId)');

      const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMdd_HHmmss');
      const uploaded = uploadBase64ToDrive(base64Data, mimeType, `COVER_${skuId}_${ts}.jpg`);
      const updated = updateSkuMetadataAndImages(skuId, { coverUrl: uploaded.driveUrl });
      if (!updated) {
        throw createAppError(ERR_CODE.SKU_NOT_FOUND, `找不到品項編號「${skuId}」`);
      }

      return {
        message: `已更新 ${skuId} 封面圖片`,
        data: {
          skuId: skuId,
          coverUrl: uploaded.driveUrl,
          thumbUrl: uploaded.thumbUrl
        }
      };
    }

    case 'stock.updateCip': {
      const skuId = payload.skuId ? payload.skuId.toString().trim() : '';
      const base64Data = payload.base64Data || '';
      const mimeType = payload.mimeType || 'image/jpeg';
      if (!skuId) throw createAppError(ERR_CODE.VALIDATION_ERROR, '缺少品項編號 (skuId)');

      const ts = Utilities.formatDate(new Date(), 'GMT+8', 'yyyyMMdd_HHmmss');
      const uploaded = uploadBase64ToDrive(base64Data, mimeType, `CIP_${skuId}_${ts}.jpg`);

      let meta = { itemName: '', author: '', barcode: '', publisher: '', edition: '', price: '' };
      let aiFailed = false;
      try {
        meta = aiAnalyzeSingleCip(base64Data, mimeType);
      } catch (aiErr) {
        if (aiErr && aiErr.code === ERR_CODE.AI_UNAVAILABLE) {
          aiFailed = true;
        } else {
          throw aiErr;
        }
      }

      const updated = updateSkuMetadataAndImages(skuId, {
        innerUrl: uploaded.driveUrl,
        publisher: meta.publisher,
        edition: meta.edition,
        price: meta.price,
        barcode: meta.barcode
      });
      if (!updated) {
        throw createAppError(ERR_CODE.SKU_NOT_FOUND, `找不到品項編號「${skuId}」`);
      }

      if (aiFailed) {
        throw createAppError(ERR_CODE.AI_UNAVAILABLE, '版權頁照片已儲存，但 AI 辨識服務暫時無法使用', {
          skuId: skuId,
          innerUrl: uploaded.driveUrl,
          thumbUrl: uploaded.thumbUrl
        });
      }

      return {
        message: `已更新 ${skuId} 版權頁圖片與書目資訊`,
        data: {
          skuId: skuId,
          innerUrl: uploaded.driveUrl,
          thumbUrl: uploaded.thumbUrl,
          publisher: meta.publisher,
          edition: meta.edition,
          price: meta.price,
          barcode: meta.barcode,
          recognizedTitle: meta.itemName,
          recognizedAuthor: meta.author
        }
      };
    }

    case 'stock.batchSubmit': {
      const batchRes = executeBatchStockWorkflowV3(authUser, {
        cellCode: payload.cellCode,
        batchId: payload.batchId,
        items: payload.items,
        clientRequestId: clientRequestId
      });
      invalidateReportCache_();
      return {
        message: `成功寫入 ${batchRes.count} 筆盤點紀錄`,
        data: batchRes
      };
    }

    case 'stock.correct': {
      const correctRes = correctRecordByLogId(authUser, {
        logId: payload.logId,
        newQty: payload.newQty,
        newItemName: payload.newItemName
      });
      invalidateReportCache_();
      return {
        message: `已更正紀錄 ${correctRes.logId}`,
        data: correctRes
      };
    }

    case 'stock.void':
    case 'stock.delete': {
      // 統一導向軟作廢（絕不實體刪除 STOCKTAKE_LOG 列）
      const voidRes = voidRecordByLogId(authUser, {
        logId: payload.logId
      });
      invalidateReportCache_();
      return {
        message: voidRes.alreadyVoided
          ? `紀錄 ${voidRes.logId} 先前已作廢`
          : `已作廢紀錄 ${voidRes.logId}${voidRes.stockUpdated ? ' 並還原庫存' : ''}`,
        data: voidRes
      };
    }

    // ==================== 盤點進度與統計報表 ====================
    case 'report.summary': {
      const reportRes = getInventoryReportSummary(authUser, {
        siteCode: payload.siteCode,
        forceRefresh: payload.forceRefresh
      });
      return {
        message: reportRes.cached ? '取得盤點報表成功（快取）' : '盤點報表計算完成',
        data: reportRes
      };
    }

    // ==================== 管理員維護端點（僅限 admin） ====================
    case 'admin.healthCheck': {
      if (!isAdminRole_(authUser)) {
        throw createAppError(ERR_CODE.FORBIDDEN, '僅限系統管理員 (admin) 執行此操作');
      }
      const report = runDataHealthCheck();
      return {
        message: '資料健檢完成（唯讀）',
        data: report
      };
    }

    case 'admin.ensureSchema': {
      if (!isAdminRole_(authUser)) {
        throw createAppError(ERR_CODE.FORBIDDEN, '僅限系統管理員 (admin) 執行此操作');
      }
      const schemaRes = ensureV3Schema();
      return {
        message: 'Schema 增量初始化完成',
        data: schemaRes
      };
    }

    default:
      throw createAppError(ERR_CODE.VALIDATION_ERROR, `未知的 API action: ${action}`);
  }
}
