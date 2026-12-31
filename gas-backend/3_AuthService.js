/**
 * 模組 3：志工實名驗證、三層 RBAC 與 Session Token 服務 (gas-backend/3_AuthService.js)
 * 說明：
 *  - 三層角色：volunteer（一般志工）/ manager（法師／據點負責人）/ admin（系統管理員）
 *  - 支援姓名 + 手機末4碼（同名撞碼改驗10碼）首次綁定，以及人員快速切換 + PIN 驗證（auth.verifyPin）
 *  - 欄位向下相容：角色欄相容 ['role', '角色']、PIN 欄相容 ['pin', 'PIN', 'PIN碼', '安全碼']、據點欄相容 ['site', '所屬據點', '據點']
 */

const USER_SESSIONS_SHEET_NAME = 'USER_SESSIONS';
const USER_SESSIONS_HEADERS = ['TOKEN', '人員編號', '人員姓名', '裝置說明', '建立時間', '到期時間', '狀態'];

function getOrCreateUserSessionsSheet_(ss) {
  let sheet = ss.getSheetByName(USER_SESSIONS_SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(USER_SESSIONS_SHEET_NAME);
    sheet.getRange(1, 1, 1, USER_SESSIONS_HEADERS.length).setValues([USER_SESSIONS_HEADERS]);
  } else {
    ensureColumnsOnSheet_(sheet, USER_SESSIONS_HEADERS);
  }
  return sheet;
}

function isUserDisabledFlag_(val) {
  if (val === true) return true;
  if (val === null || val === undefined) return false;
  const s = val.toString().trim().toUpperCase();
  return s === 'Y' || s === 'YES' || s === 'TRUE' || s === '1' || s === '停用';
}

function normalizeUserRole_(val) {
  if (!val) return 'volunteer';
  const s = val.toString().trim().toUpperCase();
  if (s === 'ADMIN' || s === '管理員' || s === '系統管理員') return 'admin';
  if (
    s === 'MANAGER' ||
    s === '法師' ||
    s === '據點負責人' ||
    s === '負責人' ||
    s === '主管'
  ) {
    return 'manager';
  }
  return 'volunteer';
}

function isAdminRole_(user) {
  return !!(user && normalizeUserRole_(user.role) === 'admin');
}

function isManagerOrAdminRole_(user) {
  if (!user) return false;
  const r = normalizeUserRole_(user.role);
  return r === 'manager' || r === 'admin';
}

function getColIdxAny_(colMap, aliases) {
  for (let i = 0; i < aliases.length; i++) {
    const key = aliases[i];
    if (colMap[key] !== undefined) return colMap[key];
  }
  return undefined;
}

function readRowValueAny_(row, colMap, aliases) {
  for (let i = 0; i < aliases.length; i++) {
    const idx = colMap[aliases[i]];
    if (idx !== undefined && row[idx] !== null && row[idx] !== undefined) {
      const s = row[idx].toString().trim();
      if (s !== '') return s;
    }
  }
  return '';
}

function normalizePin_(raw) {
  if (raw === null || raw === undefined) return '';
  return raw.toString().trim().replace(/\s+/g, '');
}

function inferUserSiteName_(rawSite, dept, title) {
  const s = (rawSite || '').toString().trim();
  const upper = s.toUpperCase();
  if (upper === 'DA' || s === '大安' || s === '大安覺風') return '大安覺風';
  if (upper === 'BT' || s === '北投' || s === '北投覺風') return '北投覺風';
  if (upper === 'HC' || s === '新竹' || s === '永修' || s === '新竹永修精舍') return '新竹永修精舍';
  if (s) return s;

  const combined = `${dept || ''} ${title || ''}`;
  if (combined.includes('北投')) return '北投覺風';
  if (combined.includes('新竹') || combined.includes('永修')) return '新竹永修精舍';
  return '大安覺風';
}

function formatTaipeiIso_(date) {
  return Utilities.formatDate(date, 'GMT+8', "yyyy-MM-dd'T'HH:mm:ss'+08:00'");
}

function generateSessionToken_() {
  return 'st_' + Utilities.getUuid().replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 8);
}

function normalizeTwPhone_(raw) {
  if (raw === null || raw === undefined) return '';
  const digits = raw.toString().replace(/[^0-9]/g, '');
  if (/^9\d{8}$/.test(digits)) {
    return '0' + digits;
  }
  return digits;
}

function parseUserMasterRow_(row, colMap) {
  const userIdIdx = colMap['人員編號'];
  const nameIdx = colMap['人員姓名'];
  const phoneIdx = colMap['手機號碼'];
  const deptIdx = colMap['隸屬組織/部門'];
  const titleIdx = colMap['職稱/身份'];
  const disabledIdx = colMap['停用註記'];

  const userId = userIdIdx !== undefined && row[userIdIdx] ? row[userIdIdx].toString().trim() : '';
  const name = nameIdx !== undefined && row[nameIdx] ? row[nameIdx].toString().trim() : '';
  const dbPhone = phoneIdx !== undefined && row[phoneIdx] ? normalizeTwPhone_(row[phoneIdx]) : '';
  const dept = deptIdx !== undefined && row[deptIdx] ? row[deptIdx].toString().trim() : '基本志工';
  const title = titleIdx !== undefined && row[titleIdx] ? row[titleIdx].toString().trim() : '志工';
  const disabled = disabledIdx !== undefined ? isUserDisabledFlag_(row[disabledIdx]) : false;

  const rawRole = readRowValueAny_(row, colMap, ['role', 'ROLE', '角色']);
  const role = normalizeUserRole_(rawRole);

  const rawPin = readRowValueAny_(row, colMap, ['pin', 'PIN', 'PIN碼', '安全碼']);
  const pin = normalizePin_(rawPin);

  const rawSite = readRowValueAny_(row, colMap, ['site', 'SITE', '所屬據點', '據點']);
  const siteName = inferUserSiteName_(rawSite, dept, title);

  return {
    userId: userId,
    name: name,
    dbPhone: dbPhone,
    dept: dept,
    title: title,
    disabled: disabled,
    role: role,
    pin: pin,
    siteName: siteName
  };
}

function revokeTokenOnSheet_(ss, token) {
  const cleanToken = token ? token.toString().trim() : '';
  if (!cleanToken) return false;
  const sessionSheet = ss.getSheetByName(USER_SESSIONS_SHEET_NAME);
  if (!sessionSheet) return false;
  const data = sessionSheet.getDataRange().getValues();
  if (data.length <= 1) return false;
  const colMap = getSheetColumnIndexes(data[0]);
  const tokenIdx = colMap['TOKEN'];
  const statusIdx = colMap['狀態'];
  if (tokenIdx === undefined || statusIdx === undefined) return false;

  for (let i = data.length - 1; i >= 1; i--) {
    const rowToken = data[i][tokenIdx] ? data[i][tokenIdx].toString().trim() : '';
    if (rowToken === cleanToken) {
      sessionSheet.getRange(i + 1, statusIdx + 1).setValue('REVOKED');
      return true;
    }
  }
  return false;
}

function createUserSessionRow_(ss, target, deviceLabel) {
  const sessionSheet = getOrCreateUserSessionsSheet_(ss);
  const sessionHeaders = sessionSheet.getRange(1, 1, 1, sessionSheet.getLastColumn()).getValues()[0];
  const sCol = getSheetColumnIndexes(sessionHeaders);

  const now = new Date();
  const ttlDays = CONFIG.SESSION_TTL_DAYS || 180;
  const expiresDate = new Date(now.getTime() + ttlDays * 24 * 60 * 60 * 1000);
  const token = generateSessionToken_();
  const createdAtIso = formatTaipeiIso_(now);
  const expiresAtIso = formatTaipeiIso_(expiresDate);

  const newRow = new Array(sessionHeaders.length).fill('');
  if (sCol['TOKEN'] !== undefined) newRow[sCol['TOKEN']] = token;
  if (sCol['人員編號'] !== undefined) newRow[sCol['人員編號']] = target.userId;
  if (sCol['人員姓名'] !== undefined) newRow[sCol['人員姓名']] = target.name;
  if (sCol['裝置說明'] !== undefined) newRow[sCol['裝置說明']] = deviceLabel || '';
  if (sCol['建立時間'] !== undefined) newRow[sCol['建立時間']] = createdAtIso;
  if (sCol['到期時間'] !== undefined) newRow[sCol['到期時間']] = expiresAtIso;
  if (sCol['狀態'] !== undefined) newRow[sCol['狀態']] = 'ACTIVE';

  sessionSheet.appendRow(newRow);

  return {
    token: token,
    expiresAt: expiresAtIso,
    role: target.role,
    user: {
      userId: target.userId,
      name: target.name,
      dept: target.dept,
      title: target.title,
      role: target.role,
      siteName: target.siteName
    }
  };
}

/**
 * 實名一次綁定並簽發長效 Session Token
 * @param {{name: string, phone: string, pin?: string, deviceLabel?: string}} payload
 */
function bindVolunteerSession(payload) {
  const inputName = payload && payload.name ? payload.name.toString().trim() : '';
  const inputPhoneRaw = payload && payload.phone ? payload.phone.toString().trim() : '';
  const inputPin = payload && payload.pin ? normalizePin_(payload.pin) : '';
  const deviceLabel = payload && payload.deviceLabel ? payload.deviceLabel.toString().trim().slice(0, 100) : '';

  const cleanName = inputName.replace(/\s+/g, '');
  const cleanPhone = normalizeTwPhone_(inputPhoneRaw);

  if (!cleanName) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請輸入您的姓名');
  }
  if (cleanPhone.length < 4) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請輸入手機號碼末 4 碼或完整 10 碼');
  }

  return withSpreadsheet(ss => {
    const userSheet = ss.getSheetByName('USER_MASTER');
    if (!userSheet) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 USER_MASTER 資料表');
    }

    const data = userSheet.getDataRange().getValues();
    if (data.length <= 1) {
      throw createAppError(ERR_CODE.USER_NOT_FOUND, '人員主檔尚無資料，請聯繫管理員');
    }

    const colMap = getSheetColumnIndexes(data[0]);
    const userIdIdx = colMap['人員編號'];
    const nameIdx = colMap['人員姓名'];
    const phoneIdx = colMap['手機號碼'];

    if (userIdIdx === undefined || nameIdx === undefined || phoneIdx === undefined) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, 'USER_MASTER 缺少必要欄位（人員編號 / 人員姓名 / 手機號碼）');
    }

    const sameNameRows = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[nameIdx]) continue;
      const dbName = row[nameIdx].toString().replace(/\s+/g, '');
      if (dbName === cleanName) {
        sameNameRows.push(parseUserMasterRow_(row, colMap));
      }
    }

    if (sameNameRows.length === 0) {
      throw createAppError(ERR_CODE.USER_NOT_FOUND, `找不到名為「${inputName}」的志工資料，請確認姓名是否正確`);
    }

    const matchedPhones = sameNameRows.filter(u =>
      u.dbPhone && (u.dbPhone === cleanPhone || (cleanPhone.length < 10 && u.dbPhone.endsWith(cleanPhone)))
    );

    if (matchedPhones.length === 0) {
      throw createAppError(ERR_CODE.PHONE_MISMATCH, '手機號碼與後台登記資料不符，請重新確認');
    }

    let target = null;
    if (matchedPhones.length > 1) {
      if (cleanPhone.length < 10) {
        throw createAppError(ERR_CODE.NEED_FULL_PHONE, '系統有同名且末 4 碼相同的志工，請輸入完整 10 碼手機號碼');
      }
      const exactMatches = matchedPhones.filter(u => u.dbPhone === cleanPhone);
      if (exactMatches.length === 1) {
        target = exactMatches[0];
      } else {
        throw createAppError(ERR_CODE.PHONE_MISMATCH, '多筆資料手機完全重複，請洽管理員核對人員主檔');
      }
    } else {
      target = matchedPhones[0];
    }

    if (target.disabled) {
      throw createAppError(ERR_CODE.USER_DISABLED, '帳號已停用，請洽管理員');
    }

    // manager / admin 且表內已有設定 PIN 時，首次綁定亦要求 PIN 驗證
    if ((target.role === 'manager' || target.role === 'admin') && target.pin) {
      if (!inputPin) {
        throw createAppError(ERR_CODE.NEED_PIN, '此帳號具管理／負責人權限，請輸入 4～6 碼 PIN 碼');
      }
      if (inputPin !== target.pin) {
        throw createAppError(ERR_CODE.PIN_MISMATCH, 'PIN 碼錯誤，請重新確認後再試');
      }
    }

    return createUserSessionRow_(ss, target, deviceLabel);
  }, true);
}

/**
 * 取得可切換之啟用人員脫敏清單（嚴禁回傳手機、Email、LINE_UID、pin）
 */
function listSwitchableUsers() {
  return withSpreadsheet(ss => {
    const userSheet = ss.getSheetByName('USER_MASTER');
    if (!userSheet) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 USER_MASTER 資料表');
    }

    const data = userSheet.getDataRange().getValues();
    if (data.length <= 1) {
      return { users: [] };
    }

    const colMap = getSheetColumnIndexes(data[0]);
    const users = [];
    for (let i = 1; i < data.length; i++) {
      const parsed = parseUserMasterRow_(data[i], colMap);
      if (!parsed.name || parsed.disabled) continue;
      users.push({
        userId: parsed.userId,
        name: parsed.name,
        dept: parsed.dept,
        title: parsed.title,
        role: parsed.role,
        siteName: parsed.siteName,
        requiresPin: parsed.role === 'manager' || parsed.role === 'admin',
        pinConfigured: !!parsed.pin
      });
    }

    return { users: users };
  }, false);
}

/**
 * 人員切換 / PIN 碼驗證並核發新 Session Token（auth.verifyPin）
 * - volunteer：免輸入 PIN，點選姓名直接簽發 Session
 * - manager / admin：必須通過試算表 pin 欄比對
 * @param {{userId?: string, name?: string, pin?: string, deviceLabel?: string}} payload
 * @param {string=} currentToken 選填，切換成功時順帶撤銷舊 Token
 */
function verifyPinAndIssueSession(payload, currentToken) {
  const targetUserId = payload && payload.userId ? payload.userId.toString().trim() : '';
  const targetName = payload && payload.name ? payload.name.toString().trim() : '';
  const cleanName = targetName.replace(/\s+/g, '');
  const inputPin = payload && payload.pin ? normalizePin_(payload.pin) : '';
  const deviceLabel = payload && payload.deviceLabel ? payload.deviceLabel.toString().trim().slice(0, 100) : '';

  if (!targetUserId && !cleanName) {
    throw createAppError(ERR_CODE.VALIDATION_ERROR, '請指定要切換的人員編號或姓名');
  }

  return withSpreadsheet(ss => {
    const userSheet = ss.getSheetByName('USER_MASTER');
    if (!userSheet) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 USER_MASTER 資料表');
    }

    const data = userSheet.getDataRange().getValues();
    if (data.length <= 1) {
      throw createAppError(ERR_CODE.USER_NOT_FOUND, '人員主檔尚無資料，請聯繫管理員');
    }

    const colMap = getSheetColumnIndexes(data[0]);
    const matched = [];
    for (let i = 1; i < data.length; i++) {
      const parsed = parseUserMasterRow_(data[i], colMap);
      if (!parsed.name && !parsed.userId) continue;
      if (targetUserId && parsed.userId === targetUserId) {
        matched.push(parsed);
      } else if (!targetUserId && cleanName && parsed.name.replace(/\s+/g, '') === cleanName) {
        matched.push(parsed);
      }
    }

    if (matched.length === 0) {
      throw createAppError(ERR_CODE.USER_NOT_FOUND, `找不到人員「${targetName || targetUserId}」`);
    }

    const target = matched[0];
    if (target.disabled) {
      throw createAppError(ERR_CODE.USER_DISABLED, '帳號已停用，請洽管理員');
    }

    if (target.role === 'manager' || target.role === 'admin') {
      if (!target.pin) {
        throw createAppError(
          ERR_CODE.PIN_NOT_CONFIGURED,
          '此帳號尚未在試算表設定 PIN 碼，請管理員先於 USER_MASTER 補填 pin 欄位'
        );
      }
      if (!inputPin) {
        throw createAppError(ERR_CODE.NEED_PIN, '請輸入 4～6 碼 PIN 碼以驗證身分');
      }
      if (inputPin !== target.pin) {
        throw createAppError(ERR_CODE.PIN_MISMATCH, 'PIN 碼錯誤，請重新確認後再試');
      }
    }

    if (currentToken) {
      revokeTokenOnSheet_(ss, currentToken);
    }

    return createUserSessionRow_(ss, target, deviceLabel);
  }, true);
}

/**
 * 校驗 Session Token 並即時檢查 USER_MASTER 停用狀態與最新角色
 */
function verifySessionToken(token) {
  const cleanToken = token ? token.toString().trim() : '';
  if (!cleanToken) {
    throw createAppError(ERR_CODE.UNAUTHORIZED, '尚未登入或缺少驗證憑證，請重新綁定');
  }

  return withSpreadsheet(ss => {
    const sessionSheet = ss.getSheetByName(USER_SESSIONS_SHEET_NAME);
    if (!sessionSheet) {
      throw createAppError(ERR_CODE.UNAUTHORIZED, '登入狀態已失效，請重新綁定');
    }

    const sData = sessionSheet.getDataRange().getValues();
    if (sData.length <= 1) {
      throw createAppError(ERR_CODE.UNAUTHORIZED, '登入狀態已失效，請重新綁定');
    }

    const sCol = getSheetColumnIndexes(sData[0]);
    const tokenIdx = sCol['TOKEN'];
    const uidIdx = sCol['人員編號'];
    const expIdx = sCol['到期時間'];
    const statusIdx = sCol['狀態'];

    if (tokenIdx === undefined || uidIdx === undefined) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, 'USER_SESSIONS 工作表欄位結構異常');
    }

    let matchedSession = null;
    for (let i = sData.length - 1; i >= 1; i--) {
      const rowToken = sData[i][tokenIdx] ? sData[i][tokenIdx].toString().trim() : '';
      if (rowToken === cleanToken) {
        matchedSession = {
          userId: sData[i][uidIdx] ? sData[i][uidIdx].toString().trim() : '',
          expiresAt: expIdx !== undefined ? sData[i][expIdx] : '',
          status: statusIdx !== undefined && sData[i][statusIdx] ? sData[i][statusIdx].toString().trim().toUpperCase() : 'ACTIVE'
        };
        break;
      }
    }

    if (!matchedSession || matchedSession.status !== 'ACTIVE') {
      throw createAppError(ERR_CODE.UNAUTHORIZED, '登入憑證無效或已登出，請重新綁定');
    }

    if (matchedSession.expiresAt) {
      const expTime = matchedSession.expiresAt instanceof Date
        ? matchedSession.expiresAt.getTime()
        : new Date(matchedSession.expiresAt.toString()).getTime();
      if (!isNaN(expTime) && Date.now() > expTime) {
        throw createAppError(ERR_CODE.UNAUTHORIZED, '登入憑證已過期，請重新綁定');
      }
    }

    const userSheet = ss.getSheetByName('USER_MASTER');
    if (!userSheet) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, '找不到 USER_MASTER 資料表');
    }
    const uData = userSheet.getDataRange().getValues();
    const uCol = getSheetColumnIndexes(uData[0]);
    const uIdIdx = uCol['人員編號'];

    for (let i = 1; i < uData.length; i++) {
      const rowUid = uData[i][uIdIdx] ? uData[i][uIdIdx].toString().trim() : '';
      if (rowUid === matchedSession.userId) {
        const parsed = parseUserMasterRow_(uData[i], uCol);
        if (parsed.disabled) {
          throw createAppError(ERR_CODE.USER_DISABLED, '帳號已停用，請洽管理員');
        }
        return {
          token: cleanToken,
          userId: parsed.userId,
          name: parsed.name || parsed.userId,
          dept: parsed.dept,
          title: parsed.title,
          role: parsed.role,
          siteName: parsed.siteName
        };
      }
    }

    throw createAppError(ERR_CODE.UNAUTHORIZED, '找不到對應的志工帳號，請重新綁定');
  }, false);
}

/**
 * 撤銷 Session Token（切換人員 / 登出）
 */
function revokeSessionToken(token) {
  const cleanToken = token ? token.toString().trim() : '';
  if (!cleanToken) {
    throw createAppError(ERR_CODE.UNAUTHORIZED, '缺少驗證憑證');
  }

  return withSpreadsheet(ss => {
    const revoked = revokeTokenOnSheet_(ss, cleanToken);
    return { revoked: revoked };
  }, true);
}
