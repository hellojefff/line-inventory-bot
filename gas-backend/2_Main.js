/**
 * 模組 2：主程式進入點與過渡期 LINE Webhook 備援 (gas-backend/2_Main.js)
 * 版本：v3.0
 * 說明：
 *  - doGet() 不再渲染舊 Index.html，改為健康檢查 JSON 或導向新 PWA 網址
 *  - doPost() 依請求自動分流：含 action 走 2_ApiRouter.js；含 events 走過渡期 LINE 備援
 *  - 已徹底拔除所有寫死之據點名稱與 getLastRow() 更正/刪除邏輯
 */

function buildStocktakeLaunchUrl_(cellCode, userId, userName, shelf, box, space) {
  const pwaBase = getConfiguredPwaBaseUrl();
  if (pwaBase) {
    return `${pwaBase}/#/stocktake?cell=${encodeURIComponent(cellCode || '')}`;
  }
  const webAppBase = getConfiguredWebAppUrl();
  if (!webAppBase) return '';
  return `${webAppBase}?mode=stocktake` +
    `&cell=${encodeURIComponent(cellCode || '')}` +
    `&uid=${encodeURIComponent(userId || '')}` +
    `&name=${encodeURIComponent(userName || '')}` +
    `&shelf=${encodeURIComponent(shelf || '')}` +
    `&box=${encodeURIComponent(box || '')}` +
    `&space=${encodeURIComponent(space || '')}`;
}

function buildInboundLaunchUrl_() {
  const pwaBase = getConfiguredPwaBaseUrl();
  if (pwaBase) {
    return `${pwaBase}/#/inbound`;
  }
  return getConfiguredWebAppUrl();
}

function escapeHtmlAttr_(str) {
  return (str || '').toString()
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

// ==================== 1. Web App (doGet) 與雙軌入口 (doPost) ====================

function doGet(e) {
  const params = (e && e.parameter) ? e.parameter : {};
  const pwaBase = getConfiguredPwaBaseUrl();

  if (pwaBase && (params.cell || params.mode)) {
    const targetRoute = params.mode === 'inbound'
      ? `${pwaBase}/#/inbound`
      : `${pwaBase}/#/stocktake${params.cell ? '?cell=' + encodeURIComponent(params.cell) : ''}`;
    const safeUrl = escapeHtmlAttr_(targetRoute);
    const html = `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0;url=${safeUrl}"><title>前往覺風盤點 PWA</title></head><body style="font-family:sans-serif;padding:24px;text-align:center;"><p style="font-size:18px;">正在前往覺風盤點新版網頁...</p><p><a href="${safeUrl}" style="display:inline-block;padding:12px 20px;background:#166534;color:#fff;border-radius:8px;text-decoration:none;font-size:16px;">點此立即開啟</a></p></body></html>`;
    return HtmlService.createHtmlOutput(html)
      .setTitle('覺風物資盤點系統')
      .addMetaTag('viewport', 'width=device-width, initial-scale=1.0');
  }

  return jsonResponse_(true, ERR_CODE.OK, '覺風物資管理與盤點系統 API v3.0 運作中', {
    service: 'juefeng-inventory-api',
    version: '3.0.0',
    pwaConfigured: !!pwaBase
  });
}

function doPost(e) {
  if (!e || !e.postData || !e.postData.contents) {
    return jsonResponse_(false, ERR_CODE.VALIDATION_ERROR, '請求內容為空', {});
  }

  let postData = null;
  try {
    postData = JSON.parse(e.postData.contents);
  } catch (parseErr) {
    return jsonResponse_(false, ERR_CODE.VALIDATION_ERROR, '請求 JSON 格式錯誤', {});
  }

  // 新軌：統一 JSON API（PWA）
  if (postData && typeof postData.action === 'string' && postData.action.trim() !== '') {
    return handleApiRequest(postData);
  }

  // 舊軌：LINE Webhook（過渡期備援）
  try {
    const events = postData && postData.events;
    if (Array.isArray(events) && events.length > 0) {
      const event = events[0];

      if (event.replyToken === '00000000000000000000000000000000' || event.replyToken === 'ffffffffffffffffffffffffffffffff') {
        return HtmlService.createHtmlOutput('OK');
      }

      if (event.deliveryContext && event.deliveryContext.isRedelivery === true) {
        return HtmlService.createHtmlOutput('OK');
      }

      if (event.message && event.message.id) {
        const cache = CacheService.getUserCache();
        const msgKey = 'PROCESSED_MSG_' + event.message.id;
        if (cache.get(msgKey)) {
          return HtmlService.createHtmlOutput('OK');
        }
        cache.put(msgKey, '1', 60);
      }

      writeDebugLog(e.postData.contents);

      if (event.type === 'message' && event.message) {
        if (event.message.type === 'text') {
          handleLineMessage(event);
        } else if (event.message.type === 'image') {
          handleLineImageMessage(event);
        }
      }
    }
  } catch (error) {
    writeDebugLog('doPost LINE 備援執行錯誤: ' + error.message);
  }

  return HtmlService.createHtmlOutput('OK');
}

// ==================== 2. 過渡期 LINE 影像與文字處理 ====================

function fetchLineImageBlob_(messageId) {
  const token = CONFIG.LINE_ACCESS_TOKEN || PropertiesService.getScriptProperties().getProperty('LINE_ACCESS_TOKEN') || '';
  if (!token) {
    throw new Error('系統未設定 LINE_ACCESS_TOKEN 指令碼屬性');
  }
  const url = `https://api-data.line.me/v2/bot/message/${messageId}/content`;
  const response = UrlFetchApp.fetch(url, {
    method: 'get',
    headers: { Authorization: 'Bearer ' + token },
    muteHttpExceptions: true
  });
  if (response.getResponseCode() !== 200) {
    throw new Error(`無法取得 LINE 圖片內容 (HTTP ${response.getResponseCode()})`);
  }
  return response.getBlob();
}

function handleLineImageMessage(event) {
  const replyToken = event.replyToken;
  const lineUid = event.source.userId;
  const messageId = event.message.id;

  const currentVolunteer = getVolunteerByLineUid(lineUid);
  if (!currentVolunteer) {
    replyTextMessage(replyToken, '🙏 您好！請先完成志工身份綁定，再進行盤點作業。');
    return;
  }

  const myUserId = currentVolunteer['人員編號'];
  const myName = currentVolunteer['人員姓名'];
  const cachedSession = LineSessionManager.get(lineUid) || {};

  try {
    const blob = fetchLineImageBlob_(messageId);
    const base64Data = Utilities.base64Encode(blob.getBytes());
    const mimeType = blob.getContentType();

    const recognizedCode = aiRecognizeShelfLabel(base64Data, mimeType);
    if (!recognizedCode) {
      replyTextMessage(replyToken, '⚠️ 未能在照片中看清櫃位標籤貼紙（例如 B3-S1 或 B5-S3）。\n\n💡 請靠近一點、對焦清楚層板邊緣的標籤重新拍照！');
      return;
    }

    let targetShelf;
    try {
      targetShelf = resolveLocation({
        shortCode: recognizedCode,
        preferredSite: cachedSession.siteName || cachedSession.locId || cachedSession.zoneId || ''
      });
    } catch (locErr) {
      if (locErr && locErr.code === ERR_CODE.AMBIGUOUS_SHORT_CODE) {
        const lines = (locErr.data.candidates || []).map(c => `• ${c.displayTitle}`).join('\n');
        replyTextMessage(replyToken, `⚠️ 辨識到短碼【${recognizedCode}】，但跨據點有重複：\n${lines}\n\n請改用 QR Code 掃碼或新版 PWA 選擇據點！`);
        return;
      }
      replyTextMessage(replyToken, `⚠️ 辨識到標籤【${recognizedCode}】，但在系統層格配置中找不到對應儲位。`);
      return;
    }

    const fullLocName = [targetShelf.siteName, targetShelf.floorName, targetShelf.spaceName].filter(Boolean).join(' ') || targetShelf.zoneName;
    cachedSession.state = STATE.INPUT_SKU;
    cachedSession.userId = myUserId;
    cachedSession.cellCode = targetShelf.cellCode;
    cachedSession.siteName = targetShelf.siteName;
    cachedSession.floorName = targetShelf.floorName;
    cachedSession.spaceName = targetShelf.spaceName;
    cachedSession.zoneId = targetShelf.zoneId;
    cachedSession.zoneName = targetShelf.zoneName;
    cachedSession.boxId = targetShelf.boxId;
    cachedSession.boxName = targetShelf.boxName;
    cachedSession.shelfName = targetShelf.shelfName;
    LineSessionManager.save(lineUid, cachedSession, 3600);

    const launchUrl = buildStocktakeLaunchUrl_(
      targetShelf.cellCode,
      myUserId,
      myName,
      targetShelf.displayTitle,
      targetShelf.boxName,
      fullLocName
    );
    replyFlexSearchPromptCard(
      replyToken,
      fullLocName,
      targetShelf.boxName,
      `【${targetShelf.shortCode}】${targetShelf.shelfName}`,
      targetShelf.cellCode,
      false,
      launchUrl
    );
  } catch (err) {
    writeDebugLog('handleLineImageMessage 錯誤: ' + err.message);
    replyTextMessage(replyToken, '❌ 圖片辨識處理異常，請稍後重試或改用新版 PWA。');
  }
}

function replyFlexStocktakeLauncher(replyToken, userName) {
  const pwaBase = getConfiguredPwaBaseUrl();
  const primaryUri = pwaBase ? `${pwaBase}/#/stocktake` : 'https://line.me/R/nv/QRCodeReader';
  const primaryLabel = pwaBase ? '🚀 開啟新版覺風盤點 PWA' : '📷 開啟相機 掃描 QR Code';

  const flexContents = {
    type: 'bubble',
    header: {
      type: 'box',
      layout: 'vertical',
      backgroundColor: '#ECFDF5',
      contents: [
        { type: 'text', text: '⚡ 覺風極速盤點中心', weight: 'bold', size: 'xl', color: '#065F46' },
        { type: 'text', text: `${userName} 您好，請選擇盤點方式：`, size: 'sm', color: '#047857', margin: 'xs' }
      ]
    },
    body: {
      type: 'box',
      layout: 'vertical',
      spacing: 'md',
      contents: [
        {
          type: 'box',
          layout: 'vertical',
          backgroundColor: '#F0FDF4',
          borderColor: '#16A34A',
          borderWidth: '1.5px',
          cornerRadius: 'md',
          paddingAll: 'md',
          contents: [
            { type: 'text', text: '🌟 方式一：掃描 QR Code / 新版 PWA', weight: 'bold', size: 'md', color: '#15803D' },
            { type: 'text', text: '對準層板上的 QR Code 掃描即可直達盤點，支援批次拍照與精準更正！', size: 'xs', color: '#4B5563', margin: 'xs', wrap: true },
            {
              type: 'button',
              style: 'primary',
              color: '#16A34A',
              height: 'sm',
              margin: 'sm',
              action: { type: 'uri', label: primaryLabel, uri: primaryUri }
            }
          ]
        },
        {
          type: 'box',
          layout: 'vertical',
          backgroundColor: '#FEFCE8',
          borderColor: '#CA8A04',
          borderWidth: '1px',
          cornerRadius: 'md',
          paddingAll: 'md',
          contents: [
            { type: 'text', text: '⚡ 方式二：快拍貼紙 / 輸入短碼', weight: 'bold', size: 'sm', color: '#854D0E' },
            { type: 'text', text: '傳送層板標籤照片或在對話框輸入代碼（如 B3-S1）快速定位。', size: 'xs', color: '#713F12', margin: 'xs', wrap: true }
          ]
        },
        {
          type: 'box',
          layout: 'vertical',
          backgroundColor: '#F3F4F6',
          cornerRadius: 'md',
          paddingAll: 'md',
          contents: [
            { type: 'text', text: '🗂️ 方式三：手動選櫃 (備援)', weight: 'bold', size: 'sm', color: '#374151' },
            {
              type: 'button',
              style: 'secondary',
              height: 'sm',
              margin: 'sm',
              action: { type: 'message', label: '🗂️ 手動選擇據點與空間', text: '手動選櫃盤點' }
            }
          ]
        }
      ]
    },
    footer: {
      type: 'box',
      layout: 'vertical',
      contents: [
        { type: 'button', style: 'secondary', height: 'md', action: { type: 'message', label: '🚪 結束盤點 (回主選單)', text: '結束盤點' } }
      ]
    }
  };

  sendToLine({
    replyToken: replyToken,
    messages: [{ type: 'flex', altText: '⚡ 覺風極速盤點中心', contents: flexContents }]
  });
}

// ==================== 3. 過渡期 LINE Session 與狀態機 ====================

const LineSessionManager = {
  get: function (userId) {
    const raw = CacheService.getUserCache().get(userId);
    return raw ? JSON.parse(raw) : null;
  },
  save: function (userId, sessionObj, ttl) {
    CacheService.getUserCache().put(userId, JSON.stringify(sessionObj), ttl || 1200);
  },
  clear: function (userId) {
    CacheService.getUserCache().remove(userId);
  }
};

const LineStateHandlers = {
  STATE_LAUNCHER: function (ctx) {
    if (ctx.userMessage === '手動選櫃盤點' || ctx.userMessage === '手動選擇據點與空間') {
      startManualSiteSelection(ctx.replyToken, ctx.lineUid, ctx.userName);
      return;
    }
    replyFlexStocktakeLauncher(ctx.replyToken, ctx.userName);
  },

  STATE_CHOOSE_SITE: function (ctx) {
    const selectedSite = ctx.userMessage;
    const floors = getFloorsBySite(selectedSite);
    if (floors.length === 0) {
      const sites = getAllSites();
      const menuItems = sites.map(s => ({ title: s, desc: '點擊進入此據點', value: s }));
      replyFlexMenuCard(ctx.replyToken, '⚠️ 查無樓層', `找不到「${selectedSite}」底下的樓層配置，請重新選擇據點：`, menuItems, null);
      return;
    }
    ctx.session.state = STATE.CHOOSE_FLOOR;
    ctx.session.siteName = selectedSite;
    LineSessionManager.save(ctx.lineUid, ctx.session);
    const floorItems = floors.map(f => ({ title: f, desc: `${selectedSite} ${f}`, value: f }));
    replyFlexMenuCard(ctx.replyToken, '🏛️ 選擇所在樓層', `已選擇據點：${selectedSite}\n請點選所在【樓層】：`, floorItems, '↩️ 返回 [選擇據點]');
  },

  STATE_CHOOSE_FLOOR: function (ctx) {
    const selectedFloor = ctx.userMessage;
    const details = getDetailsBySiteAndFloor(ctx.session.siteName, selectedFloor);
    if (details.length === 0) {
      const floorsInSite = getFloorsBySite(ctx.session.siteName || '');
      const floorItems = floorsInSite.map(f => ({ title: f, desc: `${ctx.session.siteName} ${f}`, value: f }));
      replyFlexMenuCard(ctx.replyToken, '⚠️ 查無空間', `找不到「${ctx.session.siteName} ${selectedFloor}」的空間配置，請重新選擇樓層：`, floorItems, '↩️ 返回 [選擇據點]');
      return;
    }
    ctx.session.state = STATE.CHOOSE_LOC;
    ctx.session.floorName = selectedFloor;
    LineSessionManager.save(ctx.lineUid, ctx.session);
    const spaceItems = details.map(d => ({ title: d.space_name, desc: `${ctx.session.siteName} ${selectedFloor} - ${d.space_name}`, value: d.loc_id }));
    replyFlexMenuCard(ctx.replyToken, '🏢 選擇具體空間', `已選擇：${ctx.session.siteName} ${selectedFloor}\n請點選具體【空間/展示區】：`, spaceItems, `↩️ 返回 [${ctx.session.siteName} 樓層]`);
  },

  STATE_CHOOSE_LOC: function (ctx) {
    const locId = ctx.userMessage.toUpperCase();
    const zones = getZonesByLocation(locId);
    const currentLocInfo = getLocationInfoById(locId);
    const spaceName = currentLocInfo ? currentLocInfo.space_name : locId;
    if (zones.length === 0) {
      const currentDetails = getDetailsBySiteAndFloor(ctx.session.siteName || '', ctx.session.floorName || '');
      const spaceItems = currentDetails.map(d => ({ title: d.space_name, desc: d.space_name, value: d.loc_id }));
      replyFlexMenuCard(ctx.replyToken, '⚠️ 查無櫃位', `找不到「${spaceName}」下的櫃位明細。請重新點選：`, spaceItems, `↩️ 返回 [${ctx.session.siteName} 樓層]`);
      return;
    }
    ctx.session.state = STATE.CHOOSE_ZONE;
    ctx.session.locId = locId;
    ctx.session.spaceName = spaceName;
    LineSessionManager.save(ctx.lineUid, ctx.session);
    const zoneItems = zones.map(z => ({ title: z.zone_name, desc: `${spaceName} - ${z.zone_name}`, value: z.zone_id }));
    replyFlexMenuCard(ctx.replyToken, '🗄️ 選擇櫃位區域', `已鎖定空間：【${spaceName}】！\n請點選下方區域：`, zoneItems, `↩️ 返回 [${ctx.session.floorName || '樓層空間'}]`);
  },

  STATE_CHOOSE_ZONE: function (ctx) {
    const zoneId = ctx.userMessage.toUpperCase();
    const boxes = parseBoxesFromZone(zoneId);
    const zoneName = getZoneNameById(zoneId);
    if (boxes.length === 0) {
      const currentZones = getZonesByLocation(ctx.session.locId || '');
      const zoneItems = currentZones.map(z => ({ title: z.zone_name, desc: z.zone_name, value: z.zone_id }));
      replyFlexMenuCard(ctx.replyToken, '❌ 查無櫃子', `找不到「${zoneName}」的空間配置。請重新點選：`, zoneItems, `↩️ 返回 [${ctx.session.spaceName || '空間清單'}]`);
      return;
    }
    ctx.session.state = STATE.CHOOSE_BOX;
    ctx.session.zoneId = zoneId;
    ctx.session.zoneName = zoneName;
    LineSessionManager.save(ctx.lineUid, ctx.session);
    const boxItems = boxes.map(b => ({ title: b.display_label, desc: `點擊進入 ${b.display_label}`, value: b.display_label }));
    replyFlexMenuCard(ctx.replyToken, '🗃️ 選擇盤點櫃子', `已鎖定分區：【${zoneName}】\n請點選櫃子：`, boxItems, `↩️ 返回 [${ctx.session.spaceName || '空間清單'}]`);
  },

  STATE_CHOOSE_BOX: function (ctx) {
    const selectedBoxStr = ctx.userMessage;
    const selectedBoxId = selectedBoxStr.split('-')[0].toUpperCase().trim();
    const shelves = parseShelvesFromBox(ctx.session.zoneId, selectedBoxId);
    if (shelves.length === 0) {
      const boxes = parseBoxesFromZone(ctx.session.zoneId);
      const boxItems = boxes.map(b => ({ title: b.display_label, desc: b.display_label, value: b.display_label }));
      replyFlexMenuCard(ctx.replyToken, '❌ 查無層格', '找不到該櫃子配置，請重新選擇櫃子：', boxItems, `↩️ 返回 [${ctx.session.zoneName || '櫃位分區'}]`);
      return;
    }
    ctx.session.state = STATE.CHOOSE_CELL;
    ctx.session.boxId = selectedBoxId;
    ctx.session.boxName = selectedBoxStr;
    LineSessionManager.save(ctx.lineUid, ctx.session);
    const shelfItems = shelves.map(s => ({ title: `📍 [${s.short_code}] ${s.name}`, desc: `格位：${s.short_code}`, value: s.cell_code }));
    replyFlexMenuCard(ctx.replyToken, '🚪 選擇盤點層格', `已對齊櫃體：【${selectedBoxStr}】\n請點選具體【層格】：`, shelfItems, `↩️ 返回 [${ctx.session.zoneName || '櫃位分區'}]`);
  },

  STATE_CHOOSE_CELL: function (ctx) {
    const cellCode = ctx.userMessage.toUpperCase().trim();
    let resolved;
    try {
      resolved = resolveLocation({ cellCode: cellCode });
    } catch (err) {
      const validShelves = parseShelvesFromBox(ctx.session.zoneId, ctx.session.boxId);
      if (validShelves.length > 0) {
        const shelfItems = validShelves.map(s => ({ title: `📍 [${s.short_code}] ${s.name}`, desc: `格位：${s.short_code}`, value: s.cell_code }));
        replyFlexMenuCard(ctx.replyToken, '⚠️ 請重新點選', '未能識別層格，請點選下方大按鈕：', shelfItems, `↩️ 返回 [${ctx.session.boxName || '櫃子清單'}]`);
      } else {
        replyTextMessage(ctx.replyToken, '❌ 系統狀態中斷，請重新輸入【開始盤點】。');
      }
      return;
    }

    const fullLocName = [resolved.siteName, resolved.floorName, resolved.spaceName].filter(Boolean).join(' ') || resolved.zoneName;
    ctx.session.state = STATE.INPUT_SKU;
    ctx.session.userId = ctx.userId;
    ctx.session.cellCode = resolved.cellCode;
    ctx.session.siteName = resolved.siteName;
    ctx.session.floorName = resolved.floorName;
    ctx.session.spaceName = resolved.spaceName;
    ctx.session.zoneId = resolved.zoneId;
    ctx.session.zoneName = resolved.zoneName;
    ctx.session.boxId = resolved.boxId;
    ctx.session.boxName = resolved.boxName;
    ctx.session.shelfName = resolved.shelfName;
    LineSessionManager.save(ctx.lineUid, ctx.session);

    const launchUrl = buildStocktakeLaunchUrl_(
      resolved.cellCode,
      ctx.userId,
      ctx.userName,
      resolved.displayTitle,
      resolved.boxName,
      fullLocName
    );
    replyFlexSearchPromptCard(
      ctx.replyToken,
      fullLocName,
      resolved.boxName,
      `【${resolved.shortCode}】${resolved.shelfName}`,
      resolved.cellCode,
      false,
      launchUrl
    );
  },

  STATE_INPUT_SKU: function (ctx) {
    const skus = findSKU(ctx.userMessage, '', '', 6);
    ctx.session.pendingItemName = ctx.userMessage;

    if (skus.length === 0) {
      replyFlexInboundPromptCard(ctx.replyToken, ctx.userName);
      return;
    }
    if (skus.length > 1) {
      LineSessionManager.save(ctx.lineUid, ctx.session);
      replyFlexSkuVerticalList(ctx.replyToken, skus);
      return;
    }

    const targetSku = skus[0];
    ctx.session.state = STATE.INPUT_QTY;
    ctx.session.skuId = (targetSku['品項編號'] || targetSku['sku_id'] || '').toString().trim();
    ctx.session.itemName = (targetSku['物品名稱'] || targetSku['品名'] || '').toString().trim();
    LineSessionManager.save(ctx.lineUid, ctx.session);

    replyFlexConfirmSingleSkuCard(ctx.replyToken, targetSku, ctx.userName);
  },

  STATE_INPUT_QTY: function (ctx) {
    if (ctx.userMessage === ctx.session.skuId) {
      replyTextMessage(ctx.replyToken, '請在對話框中直接輸入本次盤點的【實清數量】數字（例如：5）：');
      return;
    }
    const qty = parseInt(ctx.userMessage, 10);
    if (isNaN(qty) || qty < 0) {
      replyTextMessage(ctx.replyToken, '❌ 數量格式不正確，請輸入大於或等於 0 的純數字。');
      return;
    }

    try {
      const authUser = { userId: ctx.userId, name: ctx.userName, role: 'VOLUNTEER' };
      const res = executeBatchStockWorkflowV3(authUser, {
        cellCode: ctx.session.cellCode,
        items: [{ skuId: ctx.session.skuId, itemName: ctx.session.itemName, qty: qty }]
      });
      const rec = res.records[0];

      ctx.session.state = STATE.POST_STOCKTAKE;
      ctx.session.lastLogId = rec.logId;
      ctx.session.lastSkuId = rec.skuId;
      ctx.session.lastItemName = rec.itemName;
      ctx.session.lastQty = qty;
      LineSessionManager.save(ctx.lineUid, ctx.session, 1800);

      const fullLoc = `${ctx.session.siteName || ''} ${ctx.session.floorName || ''} ${ctx.session.spaceName || ''} - ${ctx.session.boxName || ''} (${ctx.session.shelfName || ''})`.trim();
      replyFlexPostStocktakeCard(ctx.replyToken, ctx.userName, fullLoc, ctx.session.cellCode, rec.itemName, qty, ctx.session.boxName);
    } catch (err) {
      replyTextMessage(ctx.replyToken, `❌ 寫入失敗：${err.message}`);
    }
  },

  STATE_CORRECT_ITEM_NAME: function (ctx) {
    const newCorrectName = ctx.userMessage.trim();
    if (!ctx.session.lastLogId) {
      replyTextMessage(ctx.replyToken, '⚠️ 找不到上一筆盤點流水編號，請重新盤點或使用新版 PWA 更正。');
      return;
    }
    try {
      const authUser = { userId: ctx.userId, name: ctx.userName, role: 'VOLUNTEER' };
      correctRecordByLogId(authUser, { logId: ctx.session.lastLogId, newItemName: newCorrectName });
      ctx.session.lastItemName = newCorrectName;
      ctx.session.itemName = newCorrectName;
      ctx.session.state = STATE.POST_STOCKTAKE;
      LineSessionManager.save(ctx.lineUid, ctx.session, 1800);

      const locText = `${ctx.session.siteName || ''} ${ctx.session.floorName || ''} ${ctx.session.spaceName || ''} - ${ctx.session.boxName || ''} (${ctx.session.shelfName || ''})`.trim();
      replyCorrectionSuccessWithMonk(ctx.replyToken, ctx.userName, locText, ctx.session.cellCode, newCorrectName, ctx.session.lastQty, ctx.session.boxName, `品項名稱已更新為【${newCorrectName}】！`);
    } catch (err) {
      replyTextMessage(ctx.replyToken, `❌ 更正失敗：${err.message}`);
    }
  },

  STATE_CORRECT_QTY: function (ctx) {
    const newCorrectQty = parseInt(ctx.userMessage, 10);
    if (isNaN(newCorrectQty) || newCorrectQty < 0) {
      replyTextMessage(ctx.replyToken, '❌ 請輸入大於或等於 0 的有效數量數字：');
      return;
    }
    if (!ctx.session.lastLogId) {
      replyTextMessage(ctx.replyToken, '⚠️ 找不到上一筆盤點流水編號，請重新盤點或使用新版 PWA 更正。');
      return;
    }
    try {
      const authUser = { userId: ctx.userId, name: ctx.userName, role: 'VOLUNTEER' };
      correctRecordByLogId(authUser, { logId: ctx.session.lastLogId, newQty: newCorrectQty });
      ctx.session.lastQty = newCorrectQty;
      ctx.session.state = STATE.POST_STOCKTAKE;
      LineSessionManager.save(ctx.lineUid, ctx.session, 1800);

      const locText = `${ctx.session.siteName || ''} ${ctx.session.floorName || ''} ${ctx.session.spaceName || ''} - ${ctx.session.boxName || ''} (${ctx.session.shelfName || ''})`.trim();
      // 已修復舊版漏傳 itemName 參數錯位 Bug
      replyCorrectionSuccessWithMonk(ctx.replyToken, ctx.userName, locText, ctx.session.cellCode, ctx.session.lastItemName, newCorrectQty, ctx.session.boxName, `實清數量已更正為【${newCorrectQty} 本/套】！`);
    } catch (err) {
      replyTextMessage(ctx.replyToken, `❌ 更正失敗：${err.message}`);
    }
  },

  STATE_POST_STOCKTAKE: function (ctx) {
    handleSystemCommand(ctx.replyToken, ctx.lineUid, ctx.session, ctx.userMessage, ctx.userName, ctx.userId);
  }
};

function handleLineMessage(event) {
  const replyToken = event.replyToken;
  const lineUid = event.source.userId;
  const userMessage = event.message.text.trim();

  const cachedSession = LineSessionManager.get(lineUid);
  const currentVolunteer = getVolunteerByLineUid(lineUid);

  if (!currentVolunteer) {
    if (cachedSession) {
      if (cachedSession.state === STATE.BINDING_NAME) {
        cachedSession.state = STATE.BINDING_PHONE;
        cachedSession.inputName = userMessage;
        LineSessionManager.save(lineUid, cachedSession);
        replyTextMessage(replyToken, `📝 已收到姓名：${userMessage}\n\n第二步：請輸入您在建檔時登記的【手機號碼】末 4 碼（或完整 10 碼）：`);
        return;
      }
      if (cachedSession.state === STATE.BINDING_PHONE) {
        processDualBinding(replyToken, lineUid, cachedSession.inputName, userMessage);
        return;
      }
    }
    LineSessionManager.save(lineUid, { state: STATE.BINDING_NAME });
    replyTextMessage(replyToken, '🙏 您好！歡迎使用「覺風物資管理系統」。\n\n第一步：請輸入您的【人員姓名】：');
    return;
  }

  const myUserId = currentVolunteer['人員編號'];
  const myName = currentVolunteer['人員姓名'];
  const myDept = currentVolunteer['隸屬組織/部門'] || '基本志工';
  const myTitle = currentVolunteer['職稱/身份'] || '志工';

  if (userMessage === '綁定身份') {
    replyTextMessage(replyToken, `💡 ${myName} 您好，您已完成志工身份認證！\n編號：[${myUserId}]\n單位：${myDept}\n職稱：${myTitle}`);
    return;
  }

  if (userMessage === '盤點說明' || userMessage === '說明' || userMessage.toLowerCase() === 'help') {
    replyFlexManualCard(replyToken, myName);
    return;
  }

  if (userMessage === '結束盤點' || userMessage === CMD.EXIT_STOCKTAKE) {
    LineSessionManager.clear(lineUid);
    replyExitStocktakeWithImage(replyToken, myName);
    return;
  }

  if (userMessage === '拍照入庫' || userMessage === CMD.TRIGGER_PHOTO_INBOUND) {
    replyFlexInboundPromptCard(replyToken, myName);
    return;
  }

  if (userMessage.startsWith(UI.BTN_BACK_PREFIX)) {
    if (cachedSession && cachedSession.state !== STATE.LAUNCHER) {
      handleGoBack(replyToken, lineUid, cachedSession, myName);
    } else {
      replyFlexStocktakeLauncher(replyToken, myName);
    }
    return;
  }

  if (isSystemControlCommand(userMessage)) {
    if (cachedSession) {
      handleSystemCommand(replyToken, lineUid, cachedSession, userMessage, myName, myUserId);
    } else {
      replyFlexStocktakeLauncher(replyToken, myName);
    }
    return;
  }

  if (userMessage === '開始盤點' || userMessage === CMD.CHANGE_SITE) {
    LineSessionManager.save(lineUid, { state: STATE.LAUNCHER, userId: myUserId });
    replyFlexStocktakeLauncher(replyToken, myName);
    return;
  }

  if (userMessage === '手動選櫃盤點' || userMessage === '手動選擇據點與空間') {
    startManualSiteSelection(replyToken, lineUid, myName);
    return;
  }

  const manualTagMatch = userMessage.match(/^B(\d{1,2})[-_/\s]?([SD5])(\d{1,2})$/i);
  if (manualTagMatch) {
    const formattedTag = normalizeShortCodeInput_(userMessage);
    try {
      const targetShelf = resolveLocation({
        shortCode: formattedTag,
        preferredSite: cachedSession ? (cachedSession.siteName || cachedSession.locId || cachedSession.zoneId || '') : ''
      });
      const activeSession = cachedSession || {};
      const fullLocName = [targetShelf.siteName, targetShelf.floorName, targetShelf.spaceName].filter(Boolean).join(' ') || targetShelf.zoneName;

      activeSession.state = STATE.INPUT_SKU;
      activeSession.userId = myUserId;
      activeSession.cellCode = targetShelf.cellCode;
      activeSession.siteName = targetShelf.siteName;
      activeSession.floorName = targetShelf.floorName;
      activeSession.spaceName = targetShelf.spaceName;
      activeSession.zoneId = targetShelf.zoneId;
      activeSession.zoneName = targetShelf.zoneName;
      activeSession.boxId = targetShelf.boxId;
      activeSession.boxName = targetShelf.boxName;
      activeSession.shelfName = targetShelf.shelfName;
      LineSessionManager.save(lineUid, activeSession, 3600);

      const launchUrl = buildStocktakeLaunchUrl_(
        targetShelf.cellCode,
        myUserId,
        myName,
        targetShelf.displayTitle,
        targetShelf.boxName,
        fullLocName
      );
      replyFlexSearchPromptCard(
        replyToken,
        fullLocName,
        targetShelf.boxName,
        `【${targetShelf.shortCode}】${targetShelf.shelfName}`,
        targetShelf.cellCode,
        false,
        launchUrl
      );
      return;
    } catch (locErr) {
      if (locErr && locErr.code === ERR_CODE.AMBIGUOUS_SHORT_CODE) {
        const lines = (locErr.data.candidates || []).map(c => `• ${c.displayTitle}`).join('\n');
        replyTextMessage(replyToken, `⚠️ 短碼【${formattedTag}】跨據點有重複：\n${lines}\n\n請改用 QR Code 掃碼或新版 PWA 選擇據點！`);
        return;
      }
    }
  }

  if (!cachedSession) {
    const skus = findSKU(userMessage, '', '', 3);
    if (skus.length > 0) {
      replyTextMessage(replyToken, `🔍 找到物資【${skus[0]['物品名稱']}】，但您尚未選定盤點格位。請先掃描 QR Code 或輸入層架代碼（如 B3-S1）！`);
    } else {
      replyFlexStocktakeLauncher(replyToken, myName);
    }
    return;
  }

  const handler = LineStateHandlers[cachedSession.state];
  if (handler) {
    handler({
      replyToken: replyToken,
      lineUid: lineUid,
      userMessage: userMessage,
      session: cachedSession,
      userId: myUserId,
      userName: myName
    });
  } else {
    writeDebugLog(`未知的 LINE Session 狀態: ${cachedSession.state}`);
    replyFlexStocktakeLauncher(replyToken, myName);
  }
}

function startManualSiteSelection(replyToken, lineUid, myName) {
  const sites = getAllSites();
  if (sites.length === 0) {
    replyTextMessage(replyToken, '⚠️ 系統後台 LOC_MASTER 尚未設定任何據點，請先聯繫管理員建檔。');
    return;
  }
  LineSessionManager.save(lineUid, { state: STATE.CHOOSE_SITE });
  const menuItems = sites.map(site => ({ title: site, desc: '點擊進入此據點', value: site }));
  replyFlexMenuCard(replyToken, '🙏 選擇盤點據點', `${myName} 您好，請點選您所在的【據點】：`, menuItems, null);
}
