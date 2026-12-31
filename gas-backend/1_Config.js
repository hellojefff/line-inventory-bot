/**
 * 模組 1：全域設定與系統常數 (gas-backend/1_Config.js)
 * 版本：v3.0
 * 說明：集中管理環境變數、錯誤碼字典、Gemini 候選模型與過渡期 LINE 常數。
 *       已移除舊版全域別名，各模組請統一透過 CONFIG / ERR_CODE / UI / CMD / STATE 存取。
 */

const scriptProperties = PropertiesService.getScriptProperties();

// ==================== 1. 核心配置 ====================
const CONFIG = {
  SPREADSHEET_ID: scriptProperties.getProperty('SPREADSHEET_ID') || '13J32Ewv0PVL8o6hEoJUCuK2Ur5pBEnHO90tdG7XxtC8',
  LINE_ACCESS_TOKEN: scriptProperties.getProperty('LINE_ACCESS_TOKEN') || '',
  GEMINI_API_KEY: scriptProperties.getProperty('GEMINI_API_KEY') || '',
  INBOUND_IMG_FOLDER_ID: scriptProperties.getProperty('INBOUND_IMG_FOLDER_ID') || '',
  WEB_APP_URL: (scriptProperties.getProperty('WEB_APP_URL') || '').replace(/\/+$/, ''),
  PWA_BASE_URL: (scriptProperties.getProperty('PWA_BASE_URL') || '').replace(/\/+$/, ''),
  GEMINI_MODELS: [
    'gemini-flash-lite-latest',
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash'
  ],
  SESSION_TTL_DAYS: 180,
  IDEMPOTENCY_TTL_SEC: 120,
  REPORT_CACHE_TTL_SEC: 240,
  LOCK_TIMEOUT_MS: 10000
};

// ==================== 2. 統一 API 錯誤碼字典 ====================
const ERR_CODE = {
  OK: 'OK',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  USER_DISABLED: 'USER_DISABLED',
  NEED_FULL_PHONE: 'NEED_FULL_PHONE',
  NEED_PIN: 'NEED_PIN',
  PIN_MISMATCH: 'PIN_MISMATCH',
  PIN_NOT_CONFIGURED: 'PIN_NOT_CONFIGURED',
  USER_NOT_FOUND: 'USER_NOT_FOUND',
  PHONE_MISMATCH: 'PHONE_MISMATCH',
  AMBIGUOUS_SHORT_CODE: 'AMBIGUOUS_SHORT_CODE',
  LOC_NOT_FOUND: 'LOC_NOT_FOUND',
  SKU_NOT_FOUND: 'SKU_NOT_FOUND',
  LOG_NOT_FOUND: 'LOG_NOT_FOUND',
  LOG_FORBIDDEN: 'LOG_FORBIDDEN',
  LOCK_TIMEOUT: 'LOCK_TIMEOUT',
  AI_UNAVAILABLE: 'AI_UNAVAILABLE',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
};

// ==================== 3. 標準應用錯誤建構器 ====================
function createAppError(code, message, data) {
  const err = new Error(message || code);
  err.code = code || ERR_CODE.INTERNAL_ERROR;
  err.data = data || {};
  return err;
}

// ==================== 4. 視覺與圖示資源配置（過渡期 LINE 備援） ====================
const UI = {
  BTN_BACK_PREFIX: '↩️ 返回',
  MONK_IMG_URL: 'https://raw.githubusercontent.com/hellojefff/line-inventory-bot/main/assets/monk_stocktake.png',
  FINISH_IMG_URL: 'https://raw.githubusercontent.com/hellojefff/line-inventory-bot/main/assets/finish.png'
};

// ==================== 5. 系統控制指令常數（過渡期 LINE 備援） ====================
const CMD = {
  TRIGGER_PHOTO_INBOUND: 'CMD_TRIGGER_PHOTO_INBOUND',
  NEXT_SKU_SAME_CELL: 'CMD_NEXT_SKU_SAME_CELL',
  CHANGE_SHELF_SAME_BOX: 'CMD_CHANGE_SHELF_SAME_BOX',
  CHANGE_BOX_SAME_ROOM: 'CMD_CHANGE_BOX_SAME_ROOM',
  CHANGE_SITE: 'CMD_CHANGE_SITE',
  RETRY_SEARCH_SKU: 'CMD_RETRY_SEARCH_SKU',
  EXIT_STOCKTAKE: 'CMD_EXIT_STOCKTAKE',
  START_CORRECTION: 'CMD_START_CORRECTION',
  CORRECT_NAME: 'CMD_CORRECT_NAME',
  CORRECT_QTY: 'CMD_CORRECT_QTY',
  DELETE_LAST_LOG: 'CMD_DELETE_LAST_LOG'
};

// ==================== 6. 盤點流程狀態常數（過渡期 LINE 備援） ====================
const STATE = {
  LAUNCHER: 'STATE_LAUNCHER',
  BINDING_NAME: 'STATE_BINDING_NAME',
  BINDING_PHONE: 'STATE_BINDING_PHONE',
  CHOOSE_SITE: 'STATE_CHOOSE_SITE',
  CHOOSE_FLOOR: 'STATE_CHOOSE_FLOOR',
  CHOOSE_LOC: 'STATE_CHOOSE_LOC',
  CHOOSE_ZONE: 'STATE_CHOOSE_ZONE',
  CHOOSE_BOX: 'STATE_CHOOSE_BOX',
  CHOOSE_CELL: 'STATE_CHOOSE_CELL',
  INPUT_SKU: 'STATE_INPUT_SKU',
  INPUT_QTY: 'STATE_INPUT_QTY',
  CORRECT_ITEM_NAME: 'STATE_CORRECT_ITEM_NAME',
  CORRECT_QTY: 'STATE_CORRECT_QTY',
  POST_STOCKTAKE: 'STATE_POST_STOCKTAKE'
};

// ==================== 7. 安全屬性取值工具 ====================
function getConfiguredWebAppUrl() {
  return CONFIG.WEB_APP_URL || PropertiesService.getScriptProperties().getProperty('WEB_APP_URL') || '';
}

function getConfiguredPwaBaseUrl() {
  const raw = CONFIG.PWA_BASE_URL || PropertiesService.getScriptProperties().getProperty('PWA_BASE_URL') || '';
  return raw.replace(/\/+$/, '');
}
