import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { callGasApi, ApiClientError, TOKEN_STORAGE_KEY } from '@/api/client';
import type {
  BindResponseData,
  ListUsersResponseData,
  MeResponseData,
  SwitchableUserItem,
  UserInfo,
  UserRole,
  VerifyPinResponseData
} from '@/types/api';

const USER_STORAGE_KEY = 'jf_v3_user';
const EXPIRES_STORAGE_KEY = 'jf_v3_expires_at';

export function normalizeRole(raw: unknown): UserRole {
  if (typeof raw !== 'string') return 'volunteer';
  const s = raw.trim().toUpperCase();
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

export function getRoleLabel(role: UserRole): string {
  if (role === 'admin') return '管理員';
  if (role === 'manager') return '負責人';
  return '志工';
}

function normalizeUserInfo(raw: UserInfo): UserInfo {
  return {
    ...raw,
    role: normalizeRole(raw.role)
  };
}

function readStoredUser(): UserInfo | null {
  try {
    const raw = localStorage.getItem(USER_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserInfo;
    return normalizeUserInfo(parsed);
  } catch {
    return null;
  }
}

/**
 * 身分與 RBAC 狀態管理（僅使用 localStorage，絕不使用 IndexedDB）
 */
export const useAuthStore = defineStore('auth', () => {
  const token = ref<string | null>(localStorage.getItem(TOKEN_STORAGE_KEY));
  const user = ref<UserInfo | null>(readStoredUser());
  const expiresAt = ref<string | null>(localStorage.getItem(EXPIRES_STORAGE_KEY));
  const initialized = ref(false);
  const authNotice = ref('');
  const permissionNotice = ref('');

  const isAuthenticated = computed(() => Boolean(token.value && user.value));
  const role = computed<UserRole>(() => normalizeRole(user.value?.role));
  const isAdmin = computed(() => role.value === 'admin');
  const isManagerOrAdmin = computed(
    () => role.value === 'manager' || role.value === 'admin'
  );
  const canSwitchSite = computed(() => isManagerOrAdmin.value);
  const canExportCsv = computed(() => isManagerOrAdmin.value);
  const canEditHotspots = computed(() => isAdmin.value);

  function setPermissionNotice(msg: string) {
    permissionNotice.value = msg;
  }

  function clearPermissionNotice() {
    permissionNotice.value = '';
  }

  function persistSession(newToken: string, newUser: UserInfo, newExpiresAt?: string) {
    const normalized = normalizeUserInfo(newUser);
    token.value = newToken;
    user.value = normalized;
    localStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(normalized));
    if (newExpiresAt) {
      expiresAt.value = newExpiresAt;
      localStorage.setItem(EXPIRES_STORAGE_KEY, newExpiresAt);
    }
    authNotice.value = '';
    permissionNotice.value = '';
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

  async function bind(name: string, phone: string, pin?: string): Promise<BindResponseData> {
    const deviceLabel = navigator.userAgent.slice(0, 80);
    const payload: Record<string, unknown> = { name, phone, deviceLabel };
    if (pin) payload.pin = pin;
    const res = await callGasApi<BindResponseData>('auth.bind', payload, {
      tokenOverride: null,
      skipAuthRedirect: true
    });
    persistSession(res.data.token, res.data.user, res.data.expiresAt);
    initialized.value = true;
    return res.data;
  }

  async function fetchSwitchableUsers(): Promise<SwitchableUserItem[]> {
    const res = await callGasApi<ListUsersResponseData>('auth.listUsers', {});
    return Array.isArray(res.data.users)
      ? res.data.users.map((u) => ({ ...u, role: normalizeRole(u.role) }))
      : [];
  }

  async function verifyPinAndSwitch(
    target: { userId?: string; name: string },
    pin?: string
  ): Promise<VerifyPinResponseData> {
    const deviceLabel = navigator.userAgent.slice(0, 80);
    const payload: Record<string, unknown> = {
      name: target.name,
      deviceLabel
    };
    if (target.userId) payload.userId = target.userId;
    if (pin !== undefined) payload.pin = pin;

    const res = await callGasApi<VerifyPinResponseData>('auth.verifyPin', payload, {
      tokenOverride: token.value,
      skipAuthRedirect: true
    });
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
      const normalized = normalizeUserInfo(res.data.user);
      user.value = normalized;
      localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(normalized));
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
    permissionNotice,
    isAuthenticated,
    role,
    isAdmin,
    isManagerOrAdmin,
    canSwitchSite,
    canExportCsv,
    canEditHotspots,
    setPermissionNotice,
    clearPermissionNotice,
    bind,
    fetchSwitchableUsers,
    verifyPinAndSwitch,
    verifySession,
    logout,
    clearLocalAuth
  };
});
