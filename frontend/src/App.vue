<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { useRoute } from 'vue-router';
import { registerSW } from 'virtual:pwa-register';
import TopStatusBar from '@/components/TopStatusBar.vue';

const route = useRoute();
const showTopBar = computed(() => !route.meta.public);

const updateAvailable = ref(false);
const updating = ref(false);

let updateSW: ((reloadPage?: boolean) => Promise<void>) | null = null;
let swRegistration: ServiceWorkerRegistration | undefined;
let checkTimer: number | null = null;

function handleVisibilityChange() {
  if (document.visibilityState === 'visible' && navigator.onLine && swRegistration) {
    void swRegistration.update();
  }
}

function handleControllerChange() {
  updateAvailable.value = true;
}

onMounted(() => {
  if (!('serviceWorker' in navigator)) return;

  const hadController = Boolean(navigator.serviceWorker.controller);

  updateSW = registerSW({
    immediate: true,
    onNeedRefresh() {
      updateAvailable.value = true;
    },
    onRegisteredSW(_swUrl, registration) {
      swRegistration = registration;
      document.addEventListener('visibilitychange', handleVisibilityChange);
      if (registration) {
        checkTimer = window.setInterval(() => {
          if (navigator.onLine) {
            void registration.update();
          }
        }, 10 * 60 * 1000);
      }
    }
  });

  if (hadController) {
    navigator.serviceWorker.addEventListener('controllerchange', handleControllerChange);
  }
});

onUnmounted(() => {
  document.removeEventListener('visibilitychange', handleVisibilityChange);
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.removeEventListener('controllerchange', handleControllerChange);
  }
  if (checkTimer !== null) {
    window.clearInterval(checkTimer);
    checkTimer = null;
  }
});

async function applyUpdate() {
  if (updating.value) return;
  updating.value = true;
  try {
    if (updateSW) {
      await updateSW(true);
    }
  } finally {
    window.location.reload();
  }
}
</script>

<template>
  <div class="app-shell">
    <div v-if="updateAvailable" class="update-banner" role="alert">
      <button
        type="button"
        class="update-banner-btn"
        :disabled="updating"
        @click="applyUpdate"
      >
        {{ updating ? '⏳ 正在更新至最新版本...' : '✨ 發現系統新版本，點此立即更新' }}
      </button>
    </div>

    <TopStatusBar v-if="showTopBar" />
    <main class="page-container">
      <router-view />
    </main>
  </div>
</template>

<style scoped>
.update-banner {
  position: sticky;
  top: 0;
  z-index: 200;
  background: #fef3c7;
  border-bottom: 2px solid #f59e0b;
  padding: 8px 12px;
}

.update-banner-btn {
  width: 100%;
  max-width: 600px;
  min-height: 48px;
  margin: 0 auto;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 2px solid #b45309;
  border-radius: 10px;
  background: #f59e0b;
  color: #ffffff;
  font-size: 17px;
  font-weight: 800;
  padding: 8px 14px;
  cursor: pointer;
  box-shadow: 0 2px 8px rgba(180, 83, 9, 0.25);
}

.update-banner-btn:disabled {
  opacity: 0.7;
  cursor: not-allowed;
}
</style>
