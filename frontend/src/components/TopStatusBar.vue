<script setup lang="ts">
import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore, getRoleLabel } from '@/stores/auth';
import { useStocktakeStore } from '@/stores/stocktake';
import UserSwitchModal from './UserSwitchModal.vue';
import ConfirmModal from './ConfirmModal.vue';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const stocktakeStore = useStocktakeStore();

const showUserSwitchModal = ref(false);
const showLogoutConfirm = ref(false);
const loggingOut = ref(false);

const locationLabel = computed(() => {
  if (route.path === '/locations' && stocktakeStore.browsingLabel) {
    return stocktakeStore.browsingLabel;
  }
  const loc = stocktakeStore.currentLocation;
  if (!loc) return '尚未選擇格位（點此選櫃）';
  return loc.displayTitle || `[${loc.shortCode}] ${loc.siteName} ${loc.spaceName} ${loc.shelfName}`;
});

const roleBadgeText = computed(() => {
  if (authStore.role === 'admin') return '管理員';
  if (authStore.role === 'manager') return '負責人';
  return '';
});

const reportsTabLabel = computed(() =>
  authStore.isManagerOrAdmin ? '📊 統計報表' : '📊 盤點進度'
);

function handleUserSwitched(switchedUser: { userId: string; name: string; role: string }) {
  stocktakeStore.clearLastBatch();
  if (switchedUser.role !== 'admin' && route.path === '/admin/hotspot-editor') {
    authStore.setPermissionNotice(
      'ℹ️ 已切換為非管理員身分，已返回選擇格位頁。'
    );
    void router.replace('/locations');
  }
}

function handleRequestFullLogout() {
  showUserSwitchModal.value = false;
  showLogoutConfirm.value = true;
}

async function handleConfirmLogout() {
  loggingOut.value = true;
  try {
    await authStore.logout();
    stocktakeStore.setLocation(null);
    stocktakeStore.setBrowsingLabel('');
    stocktakeStore.clearLastBatch();
    showLogoutConfirm.value = false;
    await router.replace('/bind');
  } finally {
    loggingOut.value = false;
  }
}

function goLocations() {
  router.push('/locations');
}

function goStocktake() {
  const cell = stocktakeStore.currentLocation?.cellCode;
  if (cell) {
    router.push({ path: '/stocktake', query: { cell } });
  } else {
    router.push('/stocktake');
  }
}

function goInbound() {
  router.push('/inbound');
}

function goReports() {
  router.push('/reports');
}
</script>

<template>
  <header class="top-bar">
    <div class="top-bar-inner" :class="{ wide: route.path === '/reports' }">
      <div class="capsule-row">
        <div class="capsule capsule-user">
          <div class="capsule-user-left">
            <span class="capsule-text">👤 {{ authStore.user?.name || '志工' }}</span>
            <span
              v-if="roleBadgeText"
              class="role-chip"
              :class="authStore.role === 'admin' ? 'chip-admin' : 'chip-manager'"
            >
              {{ getRoleLabel(authStore.role) }}
            </span>
          </div>
          <button
            type="button"
            class="capsule-switch-btn"
            @click="showUserSwitchModal = true"
          >
            切換
          </button>
        </div>

        <button
          type="button"
          class="capsule capsule-loc"
          @click="goLocations"
        >
          <span class="capsule-loc-text">📍 {{ locationLabel }}</span>
        </button>
      </div>

      <nav class="nav-tabs" aria-label="主要功能">
        <button
          type="button"
          class="nav-tab"
          :class="{ active: route.path === '/stocktake' }"
          @click="goStocktake"
        >
          📸 批次盤點
        </button>
        <button
          type="button"
          class="nav-tab"
          :class="{ active: route.path === '/locations' }"
          @click="goLocations"
        >
          🗂️ 選擇格位
        </button>
        <button
          type="button"
          class="nav-tab"
          :class="{ active: route.path === '/inbound' }"
          @click="goInbound"
        >
          📦 雙照建檔
        </button>
        <button
          type="button"
          class="nav-tab"
          :class="{ active: route.path === '/reports' }"
          @click="goReports"
        >
          {{ reportsTabLabel }}
        </button>
      </nav>
    </div>

    <UserSwitchModal
      :open="showUserSwitchModal"
      @close="showUserSwitchModal = false"
      @switched="handleUserSwitched"
      @full-logout="handleRequestFullLogout"
    />

    <ConfirmModal
      :open="showLogoutConfirm"
      title="確認登出並重新綁定？"
      :message="`目前登入身分：${authStore.user?.name || '志工'}（${authStore.user?.userId || ''}）。登出後需重新輸入姓名與手機末 4 碼。`"
      confirm-text="確定登出"
      cancel-text="取消"
      :loading="loggingOut"
      @confirm="handleConfirmLogout"
      @cancel="showLogoutConfirm = false"
    />
  </header>
</template>

<style scoped>
.top-bar {
  position: sticky;
  top: 0;
  z-index: 100;
  background: var(--primary);
  color: #ffffff;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.16);
}

.top-bar-inner {
  max-width: 600px;
  margin: 0 auto;
  padding: 10px 12px 10px;
}

.top-bar-inner.wide {
  max-width: 1080px;
}

.capsule-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}

.capsule {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: rgba(255, 255, 255, 0.16);
  border: 1px solid rgba(255, 255, 255, 0.3);
  border-radius: 999px;
  padding: 6px 10px 6px 14px;
  color: #ffffff;
  font-size: 16px;
  font-weight: 700;
  min-height: 48px;
}

.capsule-user-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.capsule-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.role-chip {
  flex-shrink: 0;
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 800;
  line-height: 1.3;
}

.chip-manager {
  background: #fef3c7;
  color: #92400e;
}

.chip-admin {
  background: #dbeafe;
  color: #1e40af;
}

.capsule-switch-btn {
  flex-shrink: 0;
  min-height: 36px;
  padding: 4px 12px;
  border-radius: 999px;
  border: 1px solid #ffffff;
  background: #ffffff;
  color: var(--primary);
  font-size: 15px;
  font-weight: 800;
  cursor: pointer;
}

.capsule-loc {
  width: 100%;
  text-align: left;
  cursor: pointer;
  background: #f0fdf4;
  color: var(--primary);
  border-color: #86efac;
  padding: 8px 14px;
}

.capsule-loc-text {
  font-size: 16px;
  font-weight: 700;
  line-height: 1.3;
  word-break: break-word;
}

.nav-tabs {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

@media (min-width: 520px) {
  .nav-tabs {
    grid-template-columns: repeat(4, 1fr);
    gap: 10px;
  }
}

.nav-tab {
  min-height: 48px;
  border-radius: 10px;
  border: 1.5px solid rgba(255, 255, 255, 0.35);
  background: rgba(255, 255, 255, 0.12);
  color: #ffffff;
  font-size: 16px;
  font-weight: 700;
  cursor: pointer;
  padding: 6px 6px;
  white-space: nowrap;
}

.nav-tab.active {
  background: #ffffff;
  color: var(--primary);
  border-color: #ffffff;
}
</style>
