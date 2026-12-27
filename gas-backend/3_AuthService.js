/**
 * 模組 3：志工實名驗證與 Session Token 服務 (gas-backend/3_AuthService.js)
 * 說明：脫鉤 LINE_UID 強制依賴，改採「姓名 + 手機末4碼（同名撞碼改驗10碼）」核發長效 Session Token，
 *       並支援多裝置登入（USER_SESSIONS 工作表）與管理員停用即時撤銷。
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
  if (!val) return 'VOLUNTEER';
  const s = val.toString().trim().toUpperCase();
  if (s === 'ADMIN' || s === '管理員') return 'ADMIN';
  return 'VOLUNTEER';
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

/**
 * 實名一次綁定並簽發長效 Session Token
 * @param {{name: string, phone: string, deviceLabel?: string}} payload
 */
function bindVolunteerSession(payload) {
  const inputName = payload && payload.name ? payload.name.toString().trim() : '';
  const inputPhoneRaw = payload && payload.phone ? payload.phone.toString().trim() : '';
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
    const deptIdx = colMap['隸屬組織/部門'];
    const titleIdx = colMap['職稱/身份'];
    const disabledIdx = colMap['停用註記'];
    const roleIdx = colMap['角色'];

    if (userIdIdx === undefined || nameIdx === undefined || phoneIdx === undefined) {
      throw createAppError(ERR_CODE.INTERNAL_ERROR, 'USER_MASTER 缺少必要欄位（人員編號 / 人員姓名 / 手機號碼）');
    }

    const sameNameRows = [];
    for (let i = 1; i < data.length; i++) {
      const row = data[i];
      if (!row[nameIdx]) continue;
      const dbName = row[nameIdx].toString().replace(/\s+/g, '');
      if (dbName === cleanName) {
        sameNameRows.push({
          userId: row[userIdIdx] ? row[userIdIdx].toString().trim() : '',
          name: row[nameIdx].toString().trim(),
          dbPhone: row[phoneIdx] ? normalizeTwPhone_(row[phoneIdx]) : '',
          dept: deptIdx !== undefined && row[deptIdx] ? row[deptIdx].toString().trim() : '基本志工',
          title: titleIdx !== undefined && row[titleIdx] ? row[titleIdx].toString().trim() : '志工',
          disabled: disabledIdx !== undefined ? isUserDisabledFlag_(row[disabledIdx]) : false,
          role: roleIdx !== undefined ? normalizeUserRole_(row[roleIdx]) : 'VOLUNTEER'
        });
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
    if (sCol['裝置說明'] !== undefined) newRow[sCol['裝置說明']] = deviceLabel;
    if (sCol['建立時間'] !== undefined) newRow[sCol['建立時間']] = createdAtIso;
    if (sCol['到期時間'] !== undefined) newRow[sCol['到期時間']] = expiresAtIso;
    if (sCol['狀態'] !== undefined) newRow[sCol['狀態']] = 'ACTIVE';

    sessionSheet.appendRow(newRow);

    return {
      token: token,
      expiresAt: expiresAtIso,
      user: {
        userId: target.userId,
        name: target.name,
        dept: target.dept,
        title: target.title,
        role: target.role
      }
    };
  }, true);
}

/**
 * 校驗 Session Token 並即時檢查 USER_MASTER 停用狀態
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
    const uNameIdx = uCol['人員姓名'];
    const uDeptIdx = uCol['隸屬組織/部門'];
    const uTitleIdx = uCol['職稱/身份'];
    const uDisabledIdx = uCol['停用註記'];
    const uRoleIdx = uCol['角色'];

    for (let i = 1; i < uData.length; i++) {
      const rowUid = uData[i][uIdIdx] ? uData[i][uIdIdx].toString().trim() : '';
      if (rowUid === matchedSession.userId) {
        if (uDisabledIdx !== undefined && isUserDisabledFlag_(uData[i][uDisabledIdx])) {
          throw createAppError(ERR_CODE.USER_DISABLED, '帳號已停用，請洽管理員');
        }
        return {
          token: cleanToken,
          userId: rowUid,
          name: uNameIdx !== undefined && uData[i][uNameIdx] ? uData[i][uNameIdx].toString().trim() : rowUid,
          dept: uDeptIdx !== undefined && uData[i][uDeptIdx] ? uData[i][uDeptIdx].toString().trim() : '基本志工',
          title: uTitleIdx !== undefined && uData[i][uTitleIdx] ? uData[i][uTitleIdx].toString().trim() : '志工',
          role: uRoleIdx !== undefined ? normalizeUserRole_(uData[i][uRoleIdx]) : 'VOLUNTEER'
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
    const sessionSheet = ss.getSheetByName(USER_SESSIONS_SHEET_NAME);
    if (!sessionSheet) {
      return { revoked: false };
    }
    const data = sessionSheet.getDataRange().getValues();
    if (data.length <= 1) {
      return { revoked: false };
    }
    const colMap = getSheetColumnIndexes(data[0]);
    const tokenIdx = colMap['TOKEN'];
    const statusIdx = colMap['狀態'];
    if (tokenIdx === undefined || statusIdx === undefined) {
      return { revoked: false };
    }

    let revoked = false;
    for (let i = data.length - 1; i >= 1; i--) {
      const rowToken = data[i][tokenIdx] ? data[i][tokenIdx].toString().trim() : '';
      if (rowToken === cleanToken) {
        sessionSheet.getRange(i + 1, statusIdx + 1).setValue('REVOKED');
        revoked = true;
        break;
      }
    }
    return { revoked: revoked };
  }, true);
}
