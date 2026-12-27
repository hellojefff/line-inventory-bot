import type { ApiEnvelope, ApiErrorCode } from '@/types/api';

const REQUEST_TIMEOUT_MS = 30000;

export const TOKEN_STORAGE_KEY = 'jf_v3_session_token';

const WRITE_ACTIONS = new Set([
  'sku.create',
  'stock.batchSubmit',
  'stock.correct',
  'stock.void'
]);

export class ApiClientError extends Error {
  code: ApiErrorCode;
  data: Record<string, unknown>;

  constructor(code: ApiErrorCode, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.data = data;
  }
}

type AuthInvalidHandler = (code: 'UNAUTHORIZED' | 'USER_DISABLED', message: string) => void;
let authInvalidHandler: AuthInvalidHandler | null = null;

export function setAuthInvalidHandler(handler: AuthInvalidHandler | null): void {
  authInvalidHandler = handler;
}

export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export interface CallApiOptions {
  tokenOverride?: string | null;
  clientRequestId?: string;
  skipAuthRedirect?: boolean;
  timeoutMs?: number;
}

export async function callGasApi<T>(
  action: string,
  payload: Record<string, unknown> = {},
  options: CallApiOptions = {}
): Promise<ApiEnvelope<T>> {
  const apiUrl = (import.meta.env.VITE_GAS_API_URL || '').trim();
  if (!apiUrl) {
    throw new ApiClientError(
      'CONFIG_ERROR',
      '尚未設定 API 網址（VITE_GAS_API_URL），請先在 frontend/.env 中填入 GAS 部署網址。'
    );
  }

  const token =
    options.tokenOverride !== undefined
      ? options.tokenOverride
      : action === 'auth.bind'
        ? null
        : localStorage.getItem(TOKEN_STORAGE_KEY);

  const body: Record<string, unknown> = {
    action,
    token,
    payload
  };

  if (WRITE_ACTIONS.has(action)) {
    body.clientRequestId = options.clientRequestId || generateUuid();
  }

  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);

  let response: Response;
  try {
    response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8'
      },
      body: JSON.stringify(body),
      redirect: 'follow',
      signal: controller.signal
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new ApiClientError(
        'TIMEOUT',
        '連線逾時（超過 30 秒），請確認地下室網路收訊後再按一次重試。'
      );
    }
    throw new ApiClientError(
      'NETWORK_ERROR',
      '網路連線中斷或無法連上伺服器，已保留您目前的資料，請恢復網路後再按一次重試。'
    );
  } finally {
    window.clearTimeout(timer);
  }

  if (!response.ok) {
    throw new ApiClientError(
      'NETWORK_ERROR',
      `伺服器回應異常（HTTP ${response.status}），已保留目前資料，請稍後再按一次重試。`
    );
  }

  let parsed: ApiEnvelope<T>;
  try {
    parsed = (await response.json()) as ApiEnvelope<T>;
  } catch {
    throw new ApiClientError(
      'INTERNAL_ERROR',
      '伺服器回傳格式異常，請確認 GAS 部署網址與匿名存取權限設定。'
    );
  }

  if (!parsed.ok) {
    if (
      !options.skipAuthRedirect &&
      (parsed.code === 'UNAUTHORIZED' || parsed.code === 'USER_DISABLED')
    ) {
      authInvalidHandler?.(parsed.code, parsed.message);
    }
    throw new ApiClientError(
      parsed.code,
      parsed.message || '操作未成功，請稍後再試。',
      (parsed.data || {}) as Record<string, unknown>
    );
  }

  return parsed;
}
