import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { callGasApi, ApiClientError, TOKEN_STORAGE_KEY } from '@/api/client';
import type { BindResponseData, MeResponseData, UserInfo } from '@/types/api';

const USER_STORAGE_KEY = 'jf_v3_user';
const EXPIRES_STORAGE_KEY = 'jf_v3_expires_at';

function readStoredUser(): UserInfo | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    return raw ? (JSON.parse(raw) as UserInfo) : null;
  } catch {
    return null;
  }
}

export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_STORAGE_KEY));
  const user = ref<UserInfo | null>(readStoredUser());
  const expiresAt = ref<string | null>(localStorage.getItem(EXPIRES_STORAGE_KEY));
  const initialized = ref(false);
  const authNotice = ref('');

  const isAuthenticated = computed(() => Boolean(token.value && user.value));

  function persistSession(newToken: string, newUser: UserInfo, newExpiresAt?: string) {
    token.value = newToken;
    user.value = newUser;
    localStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(newUser));
    if (newExpiresAt) {
      expiresAt.value = newExpiresAt;
      localStorage.setItem(EXPIRES_STORAGE_KEY, newExpiresAt);
    }
    authNotice.value = '';
  }

  function clearLocalAuth(notice = '') {
    token.value = null;
    user.value = null;
    expiresAt.value = null;
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(USER_STORAGE_KEY);
    localStorage.removeItem(EXPIRES_STORAGE_KEY);
    authNotice.value = notice;
  }

  async function bind(name: string, phone: string): Promise<BindResponseData> {
    const deviceLabel = navigator.userAgent.slice(0, 80);
    const res = await callGasApi<BindResponseData>(
      'auth.bind',
      { name, phone, deviceLabel },
      { tokenOverride: null, skipAuthRedirect: true }
    );
    persistSession(res.data.token, res.data.user, res.data.expiresAt);
    initialized.value = true;
    return res.data;
  }

  async function verifySession(): Promise<boolean> {
    if (!token.value) {
      initialized.value = true;
      return false;
    }
    try {
      const res = await callGasApi<MeResponseData>('auth.me', {}, { skipAuthRedirect: true });
      user.value = res.data.user;
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(res.data.user));
      initialized.value = true;
      return true;
    } catch (err) {
      initialized.value = true;
      if (err instanceof ApiClientError && (err.code === 'UNAUTHORIZED' || err.code === 'USER_DISABLED')) {
        clearLocalAuth(err.message);
        return false;
      }
      // 網路瞬斷或逾時：保留本地狀態，不誤踢使用者
      return Boolean(token.value && user.value);
    }
  }

  async function logout(): Promise<void> {
    const currentToken = token.value;
    try {
      if (currentToken) {
        await callGasApi('auth.logout', {}, { tokenOverride: currentToken, skipAuthRedirect: true });
      }
    } catch {
      // 即使登出時網路異常，仍清除本機憑證以便切換人員
    } finally {
      clearLocalAuth('已安全切換／登出，請重新綁定志工身分。');
    }
  }

  return {
    token,
    user,
    expiresAt,
    initialized,
    authNotice,
    isAuthenticated,
    bind,
    verifySession,
    logout,
    clearLocalAuth
  };
});
