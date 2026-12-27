<script setup lang="ts">
import { ref, onMounted, computed } from 'vue';
import { useRouter } from 'vue-router';
import { callGasApi, ApiClientError } from '@/api/client';
import { useStocktakeStore } from '@/stores/stocktake';
import type {
  AmbiguousShortCodeData,
  LocationInfo,
  LocationTreeItem,
  LocationTreeLevel,
  LocationTreeResponseData
} from '@/types/api';

const router = useRouter();
const stocktakeStore = useStocktakeStore();

// 短碼快查
const shortCodeInput = ref('');
const resolving = ref(false);
const shortCodeError = ref('');
const ambiguousCandidates = ref<LocationInfo[]>([]);

// 五層階層選單狀態
const loadingTree = ref(false);
const treeError = ref('');
const currentLevel = ref<LocationTreeLevel>('sites');
const selectedSite = ref('');
const selectedFloor = ref('');
const selectedLoc = ref<{ locId: string; label: string } | null>(null);
const selectedZone = ref<{ zoneId: string; label: string } | null>(null);
const selectedBox = ref<{ boxId: string; label: string } | null>(null);
const items = ref<LocationTreeItem[]>([]);

const levelTitleMap: Record<LocationTreeLevel, string> = {
  sites: '第 1 步：選擇據點',
  floors: '第 2 步：選擇樓層',
  spaces: '第 3 步：選擇空間',
  zones: '第 4 步：選擇區域',
  boxes: '第 5 步：選擇櫃位',
  shelves: '第 6 步：選擇層格'
};

const breadcrumb = computed(() => {
  const parts: string[] = [];
  if (selectedSite.value) parts.push(selectedSite.value);
  if (selectedFloor.value) parts.push(selectedFloor.value);
  if (selectedLoc.value) parts.push(selectedLoc.value.label);
  if (selectedZone.value) parts.push(selectedZone.value.label);
  if (selectedBox.value) parts.push(selectedBox.value.label);
  return parts.join(' ＞ ');
});

async function handleShortCodeLookup() {
  const code = shortCodeInput.value.trim();
  if (!code) {
    shortCodeError.value = '請輸入層板短碼（例如 B3-S1）。';
    return;
  }
  resolving.value = true;
  shortCodeError.value = '';
  ambiguousCandidates.value = [];
  try {
    const res = await callGasApi<LocationInfo>('loc.resolve', { shortCode: code });
    stocktakeStore.setLocation(res.data);
    await router.push({ path: '/stocktake', query: { cell: res.data.cellCode } });
  } catch (err) {
    if (err instanceof ApiClientError && err.code === 'AMBIGUOUS_SHORT_CODE') {
      const data = err.data as unknown as AmbiguousShortCodeData;
      ambiguousCandidates.value = Array.isArray(data.candidates) ? data.candidates : [];
      shortCodeError.value = '多個據點／空間有相同短碼，請點選您眼前的位置：';
    } else if (err instanceof ApiClientError) {
      shortCodeError.value = err.message;
    } else {
      shortCodeError.value = '查詢失敗，請確認網路後再試一次。';
    }
  } finally {
    resolving.value = false;
  }
}

async function pickResolvedLocation(loc: LocationInfo) {
  stocktakeStore.setLocation(loc);
  await router.push({ path: '/stocktake', query: { cell: loc.cellCode } });
}

async function loadLevel(level: LocationTreeLevel, payload: Record<string, unknown>) {
  loadingTree.value = true;
  treeError.value = '';
  try {
    const res = await callGasApi<LocationTreeResponseData>('loc.tree', {
      level,
      ...payload
    });
    currentLevel.value = level;
    items.value = res.data.items || [];
  } catch (err) {
    treeError.value =
      err instanceof ApiClientError ? err.message : '載入儲位清單失敗，請稍後重試。';
  } finally {
    loadingTree.value = false;
  }
}

async function selectItem(item: LocationTreeItem) {
  if (currentLevel.value === 'sites') {
    selectedSite.value = item.value;
    selectedFloor.value = '';
    selectedLoc.value = null;
    selectedZone.value = null;
    selectedBox.value = null;
    await loadLevel('floors', { siteName: item.value });
    return;
  }
  if (currentLevel.value === 'floors') {
    selectedFloor.value = item.value;
    selectedLoc.value = null;
    selectedZone.value = null;
    selectedBox.value = null;
    await loadLevel('spaces', { siteName: selectedSite.value, floorName: item.value });
    return;
  }
  if (currentLevel.value === 'spaces') {
    const locId = item.locId || item.value;
    selectedLoc.value = { locId, label: item.spaceName || item.label };
    selectedZone.value = null;
    selectedBox.value = null;
    await loadLevel('zones', { locId });
    return;
  }
  if (currentLevel.value === 'zones') {
    const zoneId = item.zoneId || item.value;
    selectedZone.value = { zoneId, label: item.zoneName || item.label };
    selectedBox.value = null;
    await loadLevel('boxes', { zoneId });
    return;
  }
  if (currentLevel.value === 'boxes') {
    const boxId = item.boxId || item.value;
    selectedBox.value = { boxId, label: item.label };
    await loadLevel('shelves', { zoneId: selectedZone.value?.zoneId || '', boxId });
    return;
  }
  if (currentLevel.value === 'shelves') {
    const cellCode = item.cellCode || item.value;
    await router.push({ path: '/stocktake', query: { cell: cellCode } });
  }
}

async function goBack() {
  if (currentLevel.value === 'shelves') {
    selectedBox.value = null;
    await loadLevel('boxes', { zoneId: selectedZone.value?.zoneId || '' });
  } else if (currentLevel.value === 'boxes') {
    selectedZone.value = null;
    await loadLevel('zones', { locId: selectedLoc.value?.locId || '' });
  } else if (currentLevel.value === 'zones') {
    selectedLoc.value = null;
    await loadLevel('spaces', { siteName: selectedSite.value, floorName: selectedFloor.value });
  } else if (currentLevel.value === 'spaces') {
    selectedFloor.value = '';
    await loadLevel('floors', { siteName: selectedSite.value });
  } else if (currentLevel.value === 'floors') {
    selectedSite.value = '';
    await loadLevel('sites', {});
  }
}

async function retryCurrentLevel() {
  if (currentLevel.value === 'sites') await loadLevel('sites', {});
  else if (currentLevel.value === 'floors') await loadLevel('floors', { siteName: selectedSite.value });
  else if (currentLevel.value === 'spaces') {
    await loadLevel('spaces', { siteName: selectedSite.value, floorName: selectedFloor.value });
  } else if (currentLevel.value === 'zones') {
    await loadLevel('zones', { locId: selectedLoc.value?.locId || '' });
  } else if (currentLevel.value === 'boxes') {
    await loadLevel('boxes', { zoneId: selectedZone.value?.zoneId || '' });
  } else if (currentLevel.value === 'shelves') {
    await loadLevel('shelves', {
      zoneId: selectedZone.value?.zoneId || '',
      boxId: selectedBox.value?.boxId || ''
    });
  }
}

onMounted(() => {
  void loadLevel('sites', {});
});
</script>

<template>
  <div>
    <!-- 短碼快速定位卡片 -->
    <section class="card">
      <h1 class="page-title">⚡ 輸入層板短碼快查</h1>
      <p class="page-desc">
        可直接用手機相機掃描書架 QR Code 直達；或在此輸入短碼（例如 <strong class="mono">B3-S1</strong>）。
      </p>

      <form class="short-form" @submit.prevent="handleShortCodeLookup">
        <input
          v-model="shortCodeInput"
          type="text"
          class="input mono"
          placeholder="例如：B3-S1、B5-S3"
          :disabled="resolving"
        />
        <button
          type="submit"
          class="btn btn-primary lookup-btn"
          :disabled="resolving"
        >
          {{ resolving ? '查詢中' : '定位' }}
        </button>
      </form>

      <div
        v-if="shortCodeError"
        class="alert"
        :class="ambiguousCandidates.length > 0 ? 'alert-warn' : 'alert-error'"
      >
        {{ shortCodeError }}
      </div>

      <div v-if="ambiguousCandidates.length > 0" class="btn-stack">
        <button
          v-for="cand in ambiguousCandidates"
          :key="cand.cellCode"
          type="button"
          class="loc-option cand-card"
          @click="pickResolvedLocation(cand)"
        >
          <div class="loc-option-title">{{ cand.displayTitle }}</div>
          <div class="loc-option-sub">
            {{ cand.zoneName }} ｜ {{ cand.boxName }}
            <span v-if="cand.defaultItem">｜ 預設：{{ cand.defaultItem }}</span>
          </div>
          <div class="loc-option-code mono">{{ cand.cellCode }}</div>
        </button>
      </div>
    </section>

    <!-- 備用五層階層選單 -->
    <section class="card">
      <div class="tree-header">
        <h2 class="section-title">{{ levelTitleMap[currentLevel] }}</h2>
        <button
          v-if="currentLevel !== 'sites'"
          type="button"
          class="btn btn-outline back-btn"
          :disabled="loadingTree"
          @click="goBack"
        >
          ↩️ 返回上一層
        </button>
      </div>

      <div v-if="breadcrumb" class="breadcrumb-box">
        {{ breadcrumb }}
      </div>

      <div v-if="treeError" class="alert alert-error">
        {{ treeError }}
        <button
          type="button"
          class="btn btn-outline btn-block retry-btn"
          @click="retryCurrentLevel"
        >
          重新載入
        </button>
      </div>

      <div v-if="loadingTree" class="loading-box">⏳ 正在載入儲位清單...</div>

      <div v-else-if="items.length === 0 && !treeError" class="alert alert-warn">
        此層級目前尚未設定子儲位資料，請返回上一層選擇其他區域。
      </div>

      <div v-else class="btn-stack">
        <button
          v-for="item in items"
          :key="item.value"
          type="button"
          class="loc-option"
          @click="selectItem(item)"
        >
          <div class="loc-option-title">{{ item.label }}</div>
          <div v-if="item.defaultItem" class="loc-option-sub">
            常態物資：{{ item.defaultItem }}
          </div>
          <div v-if="item.cellCode" class="loc-option-code mono">
            {{ item.cellCode }}
          </div>
        </button>
      </div>
    </section>
  </div>
</template>

<style scoped>
.short-form {
  display: flex;
  gap: 10px;
  margin-bottom: 12px;
}

.lookup-btn {
  flex-shrink: 0;
  min-width: 92px;
}

.tree-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.tree-header .section-title {
  margin-bottom: 0;
}

.back-btn {
  min-height: 48px;
  font-size: 16px;
}

.breadcrumb-box {
  background: var(--primary-soft);
  border: 1px solid var(--primary-border);
  color: var(--primary);
  padding: 10px 12px;
  border-radius: var(--radius-sm);
  font-size: 16px;
  font-weight: 700;
  margin-bottom: 12px;
}

.loading-box {
  padding: 20px;
  text-align: center;
  font-size: 17px;
  font-weight: 600;
  color: var(--info);
  background: var(--info-soft);
  border-radius: var(--radius-sm);
}

.loc-option {
  width: 100%;
  min-height: 58px;
  padding: 12px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--primary-bright);
  background: var(--primary-soft);
  text-align: left;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.loc-option:active {
  transform: scale(0.99);
}

.cand-card {
  border-color: #f59e0b;
  background: var(--warn-soft);
}

.loc-option-title {
  font-size: 18px;
  font-weight: 800;
  color: var(--primary);
  line-height: 1.3;
}

.cand-card .loc-option-title {
  color: #92400e;
}

.loc-option-sub {
  font-size: 15px;
  color: var(--text-muted);
}

.loc-option-code {
  font-size: 14px;
  color: #64748b;
}

.retry-btn {
  margin-top: 10px;
}
</style>
