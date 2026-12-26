/**
 * 模組 3B：過渡期 LINE 控制與導航分流控制器 (gas-backend/3_Controllers.js)
 * 說明：僅供過渡期 LINE 備援使用；PWA 端改由 Vue Router 與 Pinia 管理導航。
 *       已移除 getLastRow 刪列依賴，改走 voidRecordByLogId 軟作廢。
 */

function isSystemControlCommand(msg) {
  const commands = [
    CMD.NEXT_SKU_SAME_CELL,
    CMD.CHANGE_SHELF_SAME_BOX,
    CMD.CHANGE_BOX_SAME_ROOM,
    CMD.CHANGE_SITE,
    CMD.RETRY_SEARCH_SKU,
    CMD.EXIT_STOCKTAKE,
    CMD.START_CORRECTION,
    CMD.CORRECT_NAME,
    CMD.CORRECT_QTY,
    CMD.DELETE_LAST_LOG,
    CMD.TRIGGER_PHOTO_INBOUND
  ];
  return commands.includes(msg);
}

function handleSystemCommand(replyToken, lineUid, session, userMessage, userName, userId) {
  const cache = CacheService.getUserCache();
  const effectiveUserId = userId || session.userId || '';

  if (userMessage === CMD.TRIGGER_PHOTO_INBOUND) {
    replyFlexInboundPromptCard(replyToken, userName);
    return;
  }

  if (userMessage === CMD.NEXT_SKU_SAME_CELL) {
    session.state = STATE.INPUT_SKU;
    cache.put(lineUid, JSON.stringify(session), 1800);

    const launchUrl = buildStocktakeLaunchUrl_(
      session.cellCode || '',
      effectiveUserId,
      userName || '',
      session.shelfName || '',
      session.boxName || '',
      session.spaceName || ''
    );
    replyFlexSearchPromptCard(replyToken, session.spaceName, session.boxName, session.shelfName, session.cellCode, false, launchUrl);
    return;
  }

  if (userMessage === CMD.CHANGE_SHELF_SAME_BOX) {
    const shelves = parseShelvesFromBox(session.zoneId || '', session.boxId || '');
    if (shelves.length === 0) {
      replyTextMessage(replyToken, '⚠️ 查無該櫃子的層格明細，請重新選擇櫃位。');
      return;
    }
    session.state = STATE.CHOOSE_CELL;
    cache.put(lineUid, JSON.stringify(session), 1800);
    const shelfItems = shelves.map(s => ({ title: `📍 ${s.name}`, desc: `格位：${s.short_code}`, value: s.cell_code }));
    replyFlexMenuCard(replyToken, '🚪 選擇盤點層格', `已鎖定櫃體：【${session.boxName || '目前櫃子'}】\n請點選您要盤點的【分層】：`, shelfItems, `↩️ 返回 [${session.zoneName || '櫃位分區'}]`);
    return;
  }

  if (userMessage === CMD.CHANGE_BOX_SAME_ROOM) {
    const zones = getZonesByLocation(session.locId || '');
    if (zones.length === 0) {
      replyTextMessage(replyToken, '⚠️ 查無該空間的其他櫃位，請重新選擇據點。');
      return;
    }
    session.state = STATE.CHOOSE_ZONE;
    cache.put(lineUid, JSON.stringify(session), 1800);
    const zoneItems = zones.map(z => ({ title: z.zone_name, desc: z.zone_name, value: z.zone_id }));
    replyFlexMenuCard(replyToken, '🗄️ 選擇同空間其他櫃位', `目前所在空間：【${session.spaceName || '空間'}】\n請點選要盤點的【櫃位/區域】：`, zoneItems, `↩️ 返回 [${session.floorName || '空間清單'}]`);
    return;
  }

  if (userMessage === CMD.CHANGE_SITE) {
    const sites = getAllSites();
    session.state = STATE.CHOOSE_SITE;
    cache.put(lineUid, JSON.stringify(session), 1800);
    const siteItems = sites.map(s => ({ title: s, desc: '點擊進入此據點', value: s }));
    replyFlexMenuCard(replyToken, '🙏 選擇新盤點據點', `${userName} 您好，請點選您要前往的【據點】：`, siteItems, null);
    return;
  }

  if (userMessage === CMD.RETRY_SEARCH_SKU) {
    session.state = STATE.INPUT_SKU;
    cache.put(lineUid, JSON.stringify(session), 1200);

    const launchUrl = buildStocktakeLaunchUrl_(
      session.cellCode || '',
      effectiveUserId,
      userName || '',
      session.shelfName || '',
      session.boxName || '',
      session.spaceName || ''
    );
    replyFlexSearchPromptCard(replyToken, session.spaceName, session.boxName, session.shelfName, session.cellCode, true, launchUrl);
    return;
  }

  if (userMessage === CMD.START_CORRECTION) {
    replyFlexCorrectionMenu(replyToken, session.lastItemName, session.lastQty);
    return;
  }

  if (userMessage === CMD.CORRECT_NAME) {
    session.state = STATE.CORRECT_ITEM_NAME;
    cache.put(lineUid, JSON.stringify(session), 1200);
    replyTextMessage(replyToken, `📝 請在對話框中直接輸入【正確的物品名稱】：\n(原名稱：${session.lastItemName})`);
    return;
  }

  if (userMessage === CMD.CORRECT_QTY) {
    session.state = STATE.CORRECT_QTY;
    cache.put(lineUid, JSON.stringify(session), 1200);
    replyTextMessage(replyToken, `🔢 請在對話框中直接輸入【正確的實清數量數字】：\n(原數量：${session.lastQty})`);
    return;
  }

  if (userMessage === CMD.DELETE_LAST_LOG) {
    if (!session.lastLogId) {
      replyTextMessage(replyToken, '⚠️ 找不到上一筆盤點流水編號，無法作廢。請使用新版 PWA 進行操作。');
      return;
    }
    try {
      const authUser = { userId: effectiveUserId, name: userName, role: 'VOLUNTEER' };
      voidRecordByLogId(authUser, { logId: session.lastLogId });
      session.state = STATE.INPUT_SKU;
      const voidedName = session.lastItemName;
      delete session.lastLogId;
      cache.put(lineUid, JSON.stringify(session), 1200);
      replyTextMessage(replyToken, `🗑️ 已將剛才【${voidedName}】的盤點紀錄標記作廢並安全還原庫存！\n\n您現在可以重新搜尋該格位的物資：`);
    } catch (err) {
      replyTextMessage(replyToken, `❌ 作廢失敗：${err.message}`);
    }
  }
}

function handleGoBack(replyToken, lineUid, session, userName) {
  const cache = CacheService.getUserCache();

  switch (session.state) {
    case STATE.INPUT_SKU: {
      const currentBoxShelves = parseShelvesFromBox(session.zoneId || '', session.boxId || '');
      session.state = STATE.CHOOSE_CELL;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const currentShelfItems = currentBoxShelves.map(s => ({ title: `📍 ${s.name}`, desc: `格位：${s.short_code}`, value: s.cell_code }));
      replyFlexMenuCard(replyToken, '🚪 選擇盤點層格', `已返回櫃體：【${session.boxName || '目前櫃子'}】\n請重新點選【層格】：`, currentShelfItems, `↩️ 返回 [${session.zoneName || '櫃位分區'}]`);
      break;
    }
    case STATE.CHOOSE_FLOOR: {
      const sites = getAllSites();
      session.state = STATE.CHOOSE_SITE;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const siteItems = sites.map(s => ({ title: s, desc: '點擊進入此據點', value: s }));
      replyFlexMenuCard(replyToken, '↩️ 已返回據點選單', '請重新選擇【據點】：', siteItems, null);
      break;
    }
    case STATE.CHOOSE_LOC: {
      const floors = getFloorsBySite(session.siteName || '');
      session.state = STATE.CHOOSE_FLOOR;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const floorItems = floors.map(f => ({ title: f, desc: `${session.siteName} ${f}`, value: f }));
      replyFlexMenuCard(replyToken, '↩️ 已返回樓層選單', `請重新選擇【${session.siteName}】的樓層：`, floorItems, '↩️ 返回 [選擇據點]');
      break;
    }
    case STATE.CHOOSE_ZONE: {
      const details = getDetailsBySiteAndFloor(session.siteName || '', session.floorName || '');
      session.state = STATE.CHOOSE_LOC;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const spaceItems = details.map(d => ({ title: d.space_name, desc: d.space_name, value: d.loc_id }));
      replyFlexMenuCard(replyToken, '↩️ 已返回空間選單', '請重新選擇【空間/展示區】：', spaceItems, `↩️ 返回 [${session.siteName} 樓層]`);
      break;
    }
    case STATE.CHOOSE_BOX: {
      const zones = getZonesByLocation(session.locId || '');
      session.state = STATE.CHOOSE_ZONE;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const zoneItems = zones.map(z => ({ title: z.zone_name, desc: z.zone_name, value: z.zone_id }));
      replyFlexMenuCard(replyToken, '↩️ 已返回櫃位選單', `請重新選擇【${session.spaceName || '空間'}】的櫃位區域：`, zoneItems, `↩️ 返回 [${session.floorName || '空間清單'}]`);
      break;
    }
    case STATE.CHOOSE_CELL: {
      const boxes = parseBoxesFromZone(session.zoneId || '');
      session.state = STATE.CHOOSE_BOX;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const boxItems = boxes.map(b => ({ title: b.display_label, desc: b.display_label, value: b.display_label }));
      replyFlexMenuCard(replyToken, '↩️ 已返回櫃子選單', `請重新選擇【${session.zoneName || '分區'}】的櫃子：`, boxItems, `↩️ 返回 [${session.spaceName || '空間清單'}]`);
      break;
    }
    default: {
      const defaultSites = getAllSites();
      session.state = STATE.CHOOSE_SITE;
      cache.put(lineUid, JSON.stringify(session), 1200);
      const defaultItems = defaultSites.map(s => ({ title: s, desc: '點擊進入此據點', value: s }));
      replyFlexMenuCard(replyToken, '🙏 選擇盤點據點', `${userName} 您好，請選擇您所在的【據點】：`, defaultItems, null);
      break;
    }
  }
}
