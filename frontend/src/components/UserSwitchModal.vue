<script setup lang="ts">
import { ref, computed, watch, nextTick } from 'vue';
import { ApiClientError } from '@/api/client';
import { useAuthStore, getRoleLabel } from '@/stores/auth';
import type { SwitchableUserItem } from '@/types/api';

const props = defineProps<{
  open: boolean;
}>();

const emit = defineEmits<{
  close: [];
  switched: [user: { userId: string; name: string; role: string }];
  fullLogout: [];
}>();

const authStore = useAuthStore();

const users = ref<SwitchableUserItem[]>([]);
const loadingList = ref(false);
const listError = ref('');
const searchKeyword = ref('');

const selectedTarget = ref<SwitchableUserItem | null>(null);
const pinInput = ref('');
const pinInputRef = ref<HTMLInputElement | null>(null);
const switching = ref(false);
const switchError = ref('');

const filteredUsers = computed(() => {
  const kw = searchKeyword.value.trim().toLowerCase();
  if (!kw) return users.value;
  return users.value.filter(
    (u) =>
      u.name.toLowerCase().includes(kw) ||
      u.userId.toLowerCase().includes(kw) ||
      u.dept.toLowerCase().includes(kw) ||
      u.siteName.toLowerCase().includes(kw)
  );
});

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      selectedTarget.value = null;
      pinInput.value = '';
      switchError.value = '';
      searchKeyword.value = '';
      void loadUsers();
    }
  }
);

async function loadUsers() {
  loadingList.value = true;
  listError.value = '';
  try {
    users.value = await authStore.fetchSwitchableUsers();
  } catch (err) {
    listError.value =
      err instanceof ApiClientError ? err.message : '無法取得人員清單，請稍後再試。';
  } finally {
    loadingList.value = false;
  }
}

async function handlePickUser(target: SwitchableUserItem) {
  switchError.value = '';

  // 若就是目前登入者且非管理角色，直接關閉
  if (target.userId === authStore.user?.userId && !target.requiresPin) {
    emit('close');
    return;
  }

  // volunteer 免輸入 PIN 碼直接切換
  if (!target.requiresPin) {
    switching.value = true;
    try {
      const res = await authStore.verifyPinAndSwitch({
        userId: target.userId,
        name: target.name
      });
      emit('switched', {
        userId: res.user.userId,
        name: res.user.name,
        role: res.user.role
      });
      emit('close');
    } catch (err) {
      switchError.value =
        err instanceof ApiClientError ? err.message : '切換人員失敗，請重試。';
    } finally {
      switching.value = false;
    }
    return;
  }

  // manager / admin 進入 PIN 碼驗證畫面
  selectedTarget.value = target;
  pinInput.value = '';
  switchError.value = '';
  void nextTick(() => {
    pinInputRef.value?.focus();
  });
}

async function submitPinSwitch() {
  const target = selectedTarget.value;
  if (!target) return;
  const cleanPin = pinInput.value.trim();
  if (!/^\d{4,6}$/.test(cleanPin)) {
    switchError.value = '請輸入 4～6 碼數字 PIN 碼。';
    return;
  }

  switching.value = true;
  switchError.value = '';
  try {
    const res = await authStore.verifyPinAndSwitch(
      { userId: target.userId, name: target.name },
      cleanPin
    );
    emit('switched', {
      userId: res.user.userId,
      name: res.user.name,
      role: res.user.role
    });
    emit('close');
  } catch (err) {
    switchError.value =
      err instanceof ApiClientError ? err.message : 'PIN 碼驗證失敗，請重試。';
  } finally {
    switching.value = false;
  }
}

function roleBadgeClass(role: string): string {
  if (role === 'admin') return 'badge-admin';
  if (role === 'manager') return 'badge-manager';
  return 'badge-green';
}
</script>

<template>
  <div v-if="open" class="modal-overlay" role="dialog" aria-modal="true" @click.self="emit('close')">
    <div class="modal-panel switch-panel">
      <!-- 步驟 2：輸入 4~6 碼 PIN 碼（manager / admin） -->
      <template v-if="selectedTarget">
        <h3 class="section-title">🔒 輸入 PIN 碼驗證身分</h3>
        <div class="target-summary">
          <div class="target-name">
            {{ selectedTarget.name }}
            <span class="badge" :class="roleBadgeClass(selectedTarget.role)">
              {{ getRoleLabel(selectedTarget.role) }}
            </span>
          </div>
          <div class="target-meta">
            {{ selectedTarget.dept }} ｜ {{ selectedTarget.siteName }}
          </div>
        </div>

        <div v-if="!selectedTarget.pinConfigured" class="alert alert-warn">
          ⚠️ 此帳號尚未在 Google Sheets <code>USER_MASTER</code> 設定 <code>pin</code> 欄位，請管理員先補填後再切換。
        </div>

        <div v-if="switchError" class="alert alert-error">{{ switchError }}</div>

        <form @submit.prevent="submitPinSwitch">
          <div class="field">
            <label class="field-label" for="switchPinInput">請輸入 4～6 碼 PIN 碼</label>
            <input
              id="switchPinInput"
              ref="pinInputRef"
              v-model="pinInput"
              type="password"
              inputmode="numeric"
              maxlength="6"
              autocomplete="off"
              class="input pin-input mono"
              placeholder="••••"
              :disabled="switching"
            />
          </div>

          <div class="btn-row">
            <button
              type="button"
              class="btn btn-outline flex-1"
              :disabled="switching"
              @click="selectedTarget = null; switchError = ''"
            >
              ↩️ 重選人員
            </button>
            <button
              type="submit"
              class="btn btn-primary flex-1"
              :disabled="switching || !selectedTarget.pinConfigured"
            >
              {{ switching ? '驗證中...' : '確認切換' }}
            </button>
          </div>
        </form>
      </template>

      <!-- 步驟 1：選擇人員 -->
      <template v-else>
        <div class="panel-header">
          <div>
            <h3 class="section-title mb-0">👤 切換操作人員</h3>
            <div class="panel-sub">
              目前：<strong>{{ authStore.user?.name || '志工' }}</strong>（{{ getRoleLabel(authStore.role) }}）
            </div>
          </div>
          <button
            type="button"
            class="btn btn-outline close-btn"
            aria-label="關閉"
            @click="emit('close')"
          >
            關閉
          </button>
        </div>

        <p class="hint-text">
          一般志工<strong>點選姓名即可直接切換</strong>；負責人與管理員需輸入 PIN 碼驗證。
        </p>

        <div class="field">
          <input
            v-model="searchKeyword"
            type="text"
            class="input"
            placeholder="🔍 搜尋姓名、部門或據點..."
          />
        </div>

        <div v-if="listError" class="alert alert-error">{{ listError }}</div>
        <div v-if="switchError" class="alert alert-error">{{ switchError }}</div>

        <div v-if="loadingList" class="alert alert-info">⏳ 載入人員清單中...</div>

        <div v-else-if="filteredUsers.length === 0" class="alert alert-warn">
          找不到符合條件的人員。
        </div>

        <div v-else class="user-list">
          <button
            v-for="u in filteredUsers"
            :key="u.userId || u.name"
            type="button"
            class="user-row"
            :class="{ current: u.userId === authStore.user?.userId }"
            :disabled="switching"
            @click="handlePickUser(u)"
          >
            <div class="user-main">
              <div class="user-name-line">
                <span class="user-name">{{ u.name }}</span>
                <span class="badge" :class="roleBadgeClass(u.role)">
                  {{ getRoleLabel(u.role) }}
                </span>
                <span v-if="u.userId === authStore.user?.userId" class="badge badge-gray">
                  目前
                </span>
              </div>
              <div class="user-meta">
                {{ u.dept }} ｜ {{ u.siteName }}
                <span v-if="u.requiresPin" class="pin-tag">🔒 需 PIN 碼</span>
              </div>
            </div>
            <span class="row-arrow">›</span>
          </button>
        </div>

        <div class="divider" />

        <button
          type="button"
          class="btn btn-outline btn-block"
          :disabled="switching"
          @click="emit('fullLogout')"
        >
          🚪 登出並改用手動輸入姓名／手機綁定
        </button>
      </template>
    </div>
  </div>
</template>

<style scoped>
.switch-panel {
  max-width: 520px;
}

.panel-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 8px;
}

.mb-0 {
  margin-bottom: 2px;
}

.panel-sub {
  font-size: 15px;
  color: var(--text-muted);
}

.close-btn {
  min-height: 44px;
  padding: 6px 12px;
  font-size: 15px;
  flex-shrink: 0;
}

.hint-text {
  font-size: 15px;
  color: var(--text-muted);
  margin-bottom: 10px;
}

.user-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 46vh;
  overflow-y: auto;
  padding-right: 2px;
}

.user-row {
  width: 100%;
  min-height: 62px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border);
  background: var(--surface);
  text-align: left;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.user-row:hover:not(:disabled),
.user-row:focus-visible {
  border-color: var(--primary-bright);
  background: var(--primary-soft);
}

.user-row.current {
  border-color: var(--primary-bright);
  background: var(--primary-soft);
}

.user-main {
  flex: 1;
  min-width: 0;
}

.user-name-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.user-name {
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
}

.user-meta {
  margin-top: 3px;
  font-size: 14px;
  color: var(--text-muted);
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}

.pin-tag {
  color: #b45309;
  font-weight: 700;
}

.row-arrow {
  font-size: 24px;
  font-weight: 800;
  color: var(--primary);
  flex-shrink: 0;
}

.target-summary {
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--primary-border);
  background: var(--primary-soft);
  margin-bottom: 14px;
}

.target-name {
  font-size: 20px;
  font-weight: 800;
  color: var(--primary);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.target-meta {
  font-size: 15px;
  color: var(--text-muted);
  margin-top: 4px;
}

.pin-input {
  text-align: center;
  font-size: 26px;
  font-weight: 800;
  letter-spacing: 0.35em;
}

.flex-1 {
  flex: 1;
}

.badge-manager {
  background: #fef3c7;
  color: #92400e;
  border-color: #fcd34d;
}

.badge-admin {
  background: #dbeafe;
  color: #1e40af;
  border-color: #93c5fd;
}
</style>
