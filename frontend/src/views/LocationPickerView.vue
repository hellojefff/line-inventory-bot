<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { callGasApi, ApiClientError } from '@/api/client';
import { useAuthStore } from '@/stores/auth';
import { useStocktakeStore } from '@/stores/stocktake';
import { useLocationTreeStore } from '@/stores/locationTree';
import { useVisualMapStore } from '@/stores/visualMap';
import { resolvePublicAssetUrl } from '@/utils/assetUrl';
import FloorplanNav from '@/components/FloorplanNav.vue';
import HotspotBoardViewer from '@/components/HotspotBoardViewer.vue';
import ElevationGridFallback from '@/components/ElevationGridFallback.vue';
import type {
  AmbiguousShortCodeData,
  LocationInfo,
  SpaceVisualConfig,
  ZoneVisualConfig
} from '@/types/api';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const stocktakeStore = useStocktakeStore();
const treeStore = useLocationTreeStore();
const visualMapStore = useVisualMapStore();

const pickerCardRef = ref<HTMLElement | null>(null);

const currentCellCode = computed(() => {
  const qCell = typeof route.query.cell === 'string' ? route.query.cell.trim() : '';
  return qCell || stocktakeStore.currentLocation?.cellCode || '';
});

const visualMap = computed(() => visualMapStore.visualMap);
const isAdminOrDev = computed(
  () => authStore.user?.role === 'ADMIN' || import.meta.env.DEV
);

// 短碼快查
const shortCodeInput = ref('');
const resolving = ref(false);
const shortCodeError = ref('');
const ambiguousCandidates = ref<LocationInfo[]>([]);

// 步驟狀態（1~3 靜態秒開；4 平面圖＋大圖卡；5+6 合併熱區/模擬立面圖）
type PickerStep = 'sites' | 'floors' | 'spaces' | 'zones' | 'cells';
const step = ref<PickerStep>('sites');
const selectedSite = ref('');
const selectedFloor = ref('');
const selectedLoc = ref<{ locId: string; spaceName: string } | null>(null);
const selectedZone = ref<{ zoneId: string; zoneName: string } | null>(null);

const showRefs = ref(false);
const cellViewMode = ref<'hotspot' | 'grid'>('hotspot');
const refBoardIdx = ref(0);
const syncSuccessMsg = ref('');

const sites = computed(() => treeStore.getSites());
const floors = computed(() =>
  selectedSite.value ? treeStore.getFloors(selectedSite.value) : []
);
const spaces = computed(() =>
  selectedSite.value && selectedFloor.value
    ? treeStore.getSpaces(selectedSite.value, selectedFloor.value)
    : []
);
const zones = computed(() =>
  selectedLoc.value ? treeStore.getZones(selectedLoc.value.locId) : []
);

const currentSpaceVisual = computed<SpaceVisualConfig | null>(() => {
  if (!selectedLoc.value) return null;
  return visualMap.value.spaces[selectedLoc.value.locId] || null;
});

const hasFloorplan = computed(
  () =>
    Boolean(currentSpaceVisual.value?.floorplanImage) &&
    Boolean(currentSpaceVisual.value?.floorplanHotspots?.length)
);

const currentZoneVisual = computed<ZoneVisualConfig | null>(() => {
  if (!selectedZone.value || !currentSpaceVisual.value) return null;
  return (
    currentSpaceVisual.value.zones.find((z) => z.zoneId === selectedZone.value?.zoneId) ||
    null
  );
});

const boardsWithHotspots = computed(() =>
  (currentZoneVisual.value?.hotspotBoards || []).filter(
    (b) => Array.isArray(b.hotspots) && b.hotspots.length > 0
  )
);

const previewOnlyBoards = computed(
  () => currentZoneVisual.value?.hotspotBoards || []
);

const activePreviewBoard = computed(
  () => previewOnlyBoards.value[refBoardIdx.value] || null
);

const stepTitle = computed(() => {
  if (step.value === 'sites') return '第 1 步：選擇據點';
  if (step.value === 'floors') return '第 2 步：選擇樓層';
  if (step.value === 'spaces') return '第 3 步：選擇空間';
  if (step.value === 'zones') return `第 4 步：${selectedLoc.value?.spaceName || '選擇區域'}`;
  return `第 5 步：${selectedZone.value?.zoneName || '選擇格位'}`;
});

const breadcrumb = computed(() => {
  const parts: string[] = [];
  if (selectedSite.value) parts.push(selectedSite.value);
  if (selectedFloor.value) parts.push(selectedFloor.value);
  if (selectedLoc.value) parts.push(selectedLoc.value.spaceName);
  if (selectedZone.value) parts.push(selectedZone.value.zoneName);
  return parts.join(' ＞ ');
});

const browsingCapsuleText = computed(() => {
  if (step.value === 'sites') return '尚未選擇格位（請選擇據點）';
  if (step.value === 'floors') return `${selectedSite.value}（選擇樓層）`;
  if (step.value === 'spaces') return `${selectedSite.value} ＞ ${selectedFloor.value}（選擇空間）`;
  if (step.value === 'zones') {
    return `${selectedSite.value} ＞ ${selectedFloor.value} ＞ ${selectedLoc.value?.spaceName || ''}（選擇區域）`;
  }
  return `${selectedSite.value} ＞ ${selectedFloor.value} ＞ ${selectedLoc.value?.spaceName || ''} ＞ ${selectedZone.value?.zoneName || ''}（請點選格位）`;
});

watch(
  browsingCapsuleText,
  (val) => {
    stocktakeStore.setBrowsingLabel(val);
  },
  { immediate: true }
);

onUnmounted(() => {
  stocktakeStore.setBrowsingLabel('');
});

function getZoneCoverImage(zoneId: string): string {
  const z = currentSpaceVisual.value?.zones.find((item) => item.zoneId === zoneId);
  return z?.coverImage ? resolvePublicAssetUrl(z.coverImage) : '';
}

function getZoneBoxCount(zoneId: string): number {
  return treeStore.getBoxes(zoneId).length;
}

function getZoneHasHotspots(zoneId: string): boolean {
  const z = currentSpaceVisual.value?.zones.find((item) => item.zoneId === zoneId);
  return Boolean(z?.hotspotBoards.some((b) => b.hotspots && b.hotspots.length > 0));
}

async function handleManualSync() {
  syncSuccessMsg.value = '';
  const ok = await treeStore.syncFromServer();
  if (ok) {
    syncSuccessMsg.value = '✅ 已同步最新儲位資料！';
    window.setTimeout(() => {
      syncSuccessMsg.value = '';
    }, 3500);
  }
}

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

function selectSite(siteName: string) {
  selectedSite.value = siteName;
  selectedFloor.value = '';
  selectedLoc.value = null;
  selectedZone.value = null;
  step.value = 'floors';
}

function selectFloor(floorName: string) {
  selectedFloor.value = floorName;
  selectedLoc.value = null;
  selectedZone.value = null;
  step.value = 'spaces';
}

function selectSpace(locId: string, spaceName: string) {
  selectedLoc.value = { locId, spaceName };
  selectedZone.value = null;
  showRefs.value = false;
  step.value = 'zones';
}

function selectZone(zoneId: string, fallbackZoneName?: string) {
  const matched = zones.value.find((z) => z.zoneId === zoneId);
  const visual = currentSpaceVisual.value?.zones.find((z) => z.zoneId === zoneId);
  selectedZone.value = {
    zoneId,
    zoneName: matched?.zoneName || visual?.zoneName || fallbackZoneName || zoneId
  };
  refBoardIdx.value = 0;
  cellViewMode.value = getZoneHasHotspots(zoneId) ? 'hotspot' : 'grid';
  step.value = 'cells';
}

function resolveHierarchyForCell(cellCode: string): LocationInfo | null {
  const target = cellCode.trim().toUpperCase();
  if (!target) return null;

  const cur = stocktakeStore.currentLocation;
  if (
    cur &&
    cur.cellCode.toUpperCase() === target &&
    cur.siteName &&
    cur.floorName &&
    cur.locId &&
    cur.zoneId
  ) {
    return cur;
  }

  const localCell = treeStore.findCell(cellCode);
  if (localCell) return localCell;

  const hashIdx = cellCode.indexOf('#');
  if (hashIdx > 0) {
    const zoneId = cellCode.slice(0, hashIdx).trim();
    const zoneFallback = treeStore.getZoneCells(zoneId)[0];
    if (zoneFallback) return zoneFallback;
  }

  return null;
}

function locateToCellZone(cellCode: string, scrollToPicker: boolean) {
  if (!cellCode) return;
  const loc = resolveHierarchyForCell(cellCode);
  if (!loc) return;

  selectedSite.value = loc.siteName;
  selectedFloor.value = loc.floorName;
  selectedLoc.value = { locId: loc.locId, spaceName: loc.spaceName };
  showRefs.value = false;
  selectZone(loc.zoneId, loc.zoneName);

  if (scrollToPicker) {
    void nextTick(() => {
      pickerCardRef.value?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
}

onMounted(() => {
  if (currentCellCode.value) {
    locateToCellZone(currentCellCode.value, Boolean(route.query.cell));
  }
});

watch(
  () => route.query.cell,
  (newCell) => {
    if (typeof newCell === 'string' && newCell.trim()) {
      locateToCellZone(newCell.trim(), true);
    }
  }
);

async function selectCell(cellCode: string) {
  const localCell = treeStore.findCell(cellCode);
  if (localCell) {
    stocktakeStore.setLocation(localCell);
  }
  await router.push({ path: '/stocktake', query: { cell: cellCode } });
}

function goBack() {
  if (step.value === 'cells') {
    selectedZone.value = null;
    step.value = 'zones';
  } else if (step.value === 'zones') {
    selectedLoc.value = null;
    step.value = 'spaces';
  } else if (step.value === 'spaces') {
    selectedFloor.value = '';
    step.value = 'floors';
  } else if (step.value === 'floors') {
    selectedSite.value = '';
    step.value = 'sites';
  }
}
</script>

<template>
  <div>
    <!-- 短碼快速定位卡片 -->
    <section class="card">
      <h1 class="page-title">⚡ 輸入層板短碼快查</h1>
      <p class="page-desc">
        可直接用手機相機掃描書架 QR Code 直達；或輸入短碼（例如 <strong class="mono">B3-S1</strong>）。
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

    <!-- 靜態優先儲位導覽卡片 -->
    <section ref="pickerCardRef" class="card picker-card">
      <div class="sync-header">
        <div>
          <h2 class="section-title mb-0">{{ stepTitle }}</h2>
          <div class="sync-meta">上次同步：{{ treeStore.lastSyncedLabel }}</div>
        </div>
        <div class="sync-actions">
          <button
            type="button"
            class="btn btn-outline-green sync-btn"
            :disabled="treeStore.syncing"
            @click="handleManualSync"
          >
            {{ treeStore.syncing ? '同步中...' : '🔄 同步儲位' }}
          </button>
          <button
            v-if="isAdminOrDev"
            type="button"
            class="btn btn-outline-blue editor-btn"
            @click="router.push('/admin/hotspot-editor')"
          >
            🛠️ 熱區編輯
          </button>
        </div>
      </div>

      <div v-if="syncSuccessMsg" class="alert alert-success">{{ syncSuccessMsg }}</div>
      <div v-if="treeStore.syncError" class="alert alert-error">{{ treeStore.syncError }}</div>

      <div v-if="step !== 'sites'" class="nav-row">
        <button type="button" class="btn btn-outline back-btn" @click="goBack">
          ↩️ 返回上一層
        </button>
      </div>

      <div v-if="breadcrumb" class="breadcrumb-box">
        {{ breadcrumb }}
      </div>

      <!-- 第 1 步：據點（秒開） -->
      <div v-if="step === 'sites'" class="btn-stack">
        <button
          v-for="s in sites"
          :key="s"
          type="button"
          class="loc-option"
          @click="selectSite(s)"
        >
          <div class="loc-option-title">🏛️ {{ s }}</div>
        </button>
      </div>

      <!-- 第 2 步：樓層（秒開） -->
      <div v-else-if="step === 'floors'" class="btn-stack">
        <div v-if="floors.length === 0" class="alert alert-warn">
          此據點尚無樓層設定，請按右上角「🔄 同步儲位」或返回上一層。
        </div>
        <button
          v-for="f in floors"
          :key="f"
          type="button"
          class="loc-option"
          @click="selectFloor(f)"
        >
          <div class="loc-option-title">🏢 {{ f }}</div>
        </button>
      </div>

      <!-- 第 3 步：空間（秒開） -->
      <div v-else-if="step === 'spaces'" class="btn-stack">
        <div v-if="spaces.length === 0" class="alert alert-warn">
          此樓層尚無空間設定。
        </div>
        <button
          v-for="sp in spaces"
          :key="sp.locId"
          type="button"
          class="loc-option"
          @click="selectSpace(sp.locId, sp.spaceName)"
        >
          <div class="loc-option-title">{{ sp.spaceName }}</div>
          <div class="loc-option-sub">
            <span class="mono">{{ sp.locId }}</span>
            <span v-if="visualMap.spaces[sp.locId]" class="visual-tag">
              🗺️ 含實景視覺導覽
            </span>
          </div>
        </button>
      </div>

      <!-- 第 4 步：平面熱區導覽 ＋ 大張實景區域卡片 -->
      <div v-else-if="step === 'zones'">
        <div v-if="zones.length === 0" class="alert alert-warn">
          此空間目前尚未在 SUB_ZONE_DETAIL 建立分區與櫃位配置。
        </div>

        <template v-else>
          <div v-if="hasFloorplan && currentSpaceVisual" class="fp-section">
            <h3 class="sub-heading">🗺️ 空間平面熱區導覽</h3>
            <FloorplanNav
              :space-name="selectedLoc?.spaceName || ''"
              :floorplan-image="currentSpaceVisual.floorplanImage!"
              :hotspots="currentSpaceVisual.floorplanHotspots!"
              :zone-visuals="currentSpaceVisual.zones"
              @select-zone="selectZone"
            />
          </div>

          <h3 class="sub-heading">📷 選擇區域（大圖點選）</h3>
          <div class="zone-grid">
            <button
              v-for="z in zones"
              :key="z.zoneId"
              type="button"
              class="zone-card"
              @click="selectZone(z.zoneId)"
            >
              <img
                v-if="getZoneCoverImage(z.zoneId)"
                :src="getZoneCoverImage(z.zoneId)"
                :alt="z.zoneName"
                class="zone-cover"
              />
              <div v-else class="zone-cover zone-cover-empty">
                🗄️
              </div>
              <div class="zone-card-body">
                <div class="zone-card-title">{{ z.zoneName }}</div>
                <div class="zone-card-meta">
                  <span class="mono">{{ z.zoneId }}</span>
                  <span>｜ {{ getZoneBoxCount(z.zoneId) }} 櫃</span>
                  <span v-if="getZoneHasHotspots(z.zoneId)" class="badge badge-green">
                    可點圖選格
                  </span>
                </div>
              </div>
            </button>
          </div>

          <!-- 參考全景照片（可展開） -->
          <div
            v-if="currentSpaceVisual?.referenceImages?.length"
            class="ref-section"
          >
            <button
              type="button"
              class="btn btn-outline btn-block"
              @click="showRefs = !showRefs"
            >
              {{ showRefs ? '▲ 收合參考全景照' : `📷 展開空間參考全景照（${currentSpaceVisual.referenceImages.length} 張）` }}
            </button>
            <div v-if="showRefs" class="ref-grid">
              <a
                v-for="rf in currentSpaceVisual.referenceImages"
                :key="rf.image"
                :href="resolvePublicAssetUrl(rf.image)"
                target="_blank"
                rel="noopener noreferrer"
                class="ref-item"
              >
                <img
                  :src="resolvePublicAssetUrl(rf.image)"
                  :alt="rf.title"
                  class="ref-img"
                />
                <div class="ref-caption">{{ rf.title }}</div>
              </a>
            </div>
          </div>
        </template>
      </div>

      <!-- 第 5＋6 步合併：實景正面熱區（模式 A）＋ 立面模擬格位圖（模式 B） -->
      <div v-else-if="step === 'cells' && selectedZone">
        <!-- 有已標記的熱區框時，提供模式 A / 模式 B 切換 -->
        <div v-if="boardsWithHotspots.length > 0" class="btn-row mode-switch">
          <button
            type="button"
            class="btn flex-1"
            :class="cellViewMode === 'hotspot' ? 'btn-dark-green' : 'btn-outline'"
            @click="cellViewMode = 'hotspot'"
          >
            📷 實景熱區點選
          </button>
          <button
            type="button"
            class="btn flex-1"
            :class="cellViewMode === 'grid' ? 'btn-dark-green' : 'btn-outline'"
            @click="cellViewMode = 'grid'"
          >
            📊 立面模擬格位圖
          </button>
        </div>

        <!-- 模式 A：實景照片＋百分比熱區 -->
        <HotspotBoardViewer
          v-if="boardsWithHotspots.length > 0 && cellViewMode === 'hotspot'"
          :boards="boardsWithHotspots"
          :active-cell-code="currentCellCode"
          @select-cell="selectCell"
        />

        <!-- 模式 B：降級立面模擬格位圖（若尚無熱區但有正面照，先顯示參考照供對照） -->
        <template v-else>
          <div v-if="boardsWithHotspots.length === 0 && previewOnlyBoards.length > 0" class="ref-board-box">
            <div class="alert alert-info">
              目前尚未在此區域正面照拉框設定熱區，先為您顯示<strong>實景參考照</strong>與<strong>立面模擬格位圖</strong>。
              <span v-if="isAdminOrDev">
                （可前往「🛠️ 熱區編輯」框選格位）
              </span>
            </div>

            <div v-if="previewOnlyBoards.length > 1" class="btn-row board-tabs">
              <button
                v-for="(b, idx) in previewOnlyBoards"
                :key="b.boardId"
                type="button"
                class="btn flex-1"
                :class="idx === refBoardIdx ? 'btn-dark-green' : 'btn-outline'"
                @click="refBoardIdx = idx"
              >
                {{ b.title }}
              </button>
            </div>

            <img
              v-if="activePreviewBoard"
              :src="resolvePublicAssetUrl(activePreviewBoard.image)"
              :alt="activePreviewBoard.title"
              class="ref-board-img"
            />
          </div>

          <h3 class="sub-heading">📊 立面模擬格位圖（點擊直接盤點）</h3>
          <ElevationGridFallback
            :zone-id="selectedZone.zoneId"
            @select-cell="selectCell"
          />
        </template>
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

.sync-header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}

.mb-0 {
  margin-bottom: 2px;
}

.sync-meta {
  font-size: 14px;
  color: var(--text-muted);
  font-weight: 600;
}

.sync-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sync-btn,
.editor-btn {
  min-height: 48px;
  padding: 8px 12px;
  font-size: 15px;
}

.nav-row {
  margin-bottom: 10px;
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
  margin-bottom: 14px;
}

.sub-heading {
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
  margin: 14px 0 10px;
}

.fp-section {
  margin-bottom: 18px;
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
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.visual-tag {
  background: #dcfce7;
  color: var(--primary);
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 700;
}

.loc-option-code {
  font-size: 14px;
  color: #64748b;
}

.zone-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.zone-card {
  width: 100%;
  border: 2px solid var(--border);
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--surface);
  text-align: left;
  cursor: pointer;
  padding: 0;
}

.zone-card:hover,
.zone-card:focus-visible {
  border-color: var(--primary-bright);
}

.zone-cover {
  display: block;
  width: 100%;
  height: 190px;
  object-fit: cover;
  background: #e2e8f0;
}

.zone-cover-empty {
  height: 100px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 36px;
}

.zone-card-body {
  padding: 12px 14px;
}

.zone-card-title {
  font-size: 19px;
  font-weight: 800;
  color: var(--primary);
}

.zone-card-meta {
  margin-top: 4px;
  font-size: 15px;
  color: var(--text-muted);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.ref-section {
  margin-top: 16px;
}

.ref-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  margin-top: 12px;
}

.ref-item {
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
  text-decoration: none;
  color: var(--text);
  background: var(--surface);
}

.ref-img {
  display: block;
  width: 100%;
  height: 120px;
  object-fit: cover;
}

.ref-caption {
  padding: 6px 8px;
  font-size: 13px;
  font-weight: 600;
  text-align: center;
}

.mode-switch {
  margin-bottom: 12px;
}

.flex-1 {
  flex: 1;
}

.ref-board-box {
  margin-bottom: 14px;
}

.board-tabs {
  margin-bottom: 10px;
}

.ref-board-img {
  display: block;
  width: 100%;
  height: auto;
  border-radius: var(--radius-sm);
  border: 1.5px solid #cbd5e1;
}

.picker-card {
  scroll-margin-top: 175px;
}
</style>
