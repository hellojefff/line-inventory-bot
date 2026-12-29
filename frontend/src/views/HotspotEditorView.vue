<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import { useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { useLocationTreeStore } from '@/stores/locationTree';
import { useVisualMapStore } from '@/stores/visualMap';
import { resolvePublicAssetUrl } from '@/utils/assetUrl';
import type {
  CellHotspot,
  FloorplanHotspot,
  HotspotBoardConfig,
  LocationVisualMapConfig,
  SpaceVisualConfig,
  ZoneVisualConfig
} from '@/types/api';

const router = useRouter();
const authStore = useAuthStore();
const treeStore = useLocationTreeStore();
const visualMapStore = useVisualMapStore();

const canAccess = computed(
  () => authStore.user?.role === 'ADMIN' || import.meta.env.DEV
);

// 可編輯之深拷貝設定資料（優先載入本機草稿，否則載入打包正式版）
const mapData = ref<LocationVisualMapConfig>(
  JSON.parse(JSON.stringify(visualMapStore.visualMap)) as LocationVisualMapConfig
);

let suppressAutoSave = false;
watch(
  mapData,
  (val) => {
    if (suppressAutoSave) return;
    visualMapStore.saveDraft(val);
  },
  { deep: true }
);

function resetToBundled() {
  suppressAutoSave = true;
  visualMapStore.clearDraft();
  mapData.value = visualMapStore.getBundledCopy();
  selectedHotspotIndex.value = null;
  onSpaceChange();
  window.setTimeout(() => {
    suppressAutoSave = false;
  }, 0);
  showToast('info', '已還原為線上正式版熱區設定。');
}

type EditorMode = 'zoneBoard' | 'floorplan';
const mode = ref<EditorMode>('zoneBoard');

const spaceKeys = computed(() => Object.keys(mapData.value.spaces));
const selectedSpaceId = ref(spaceKeys.value[0] || 'DA-004');
const selectedZoneId = ref('');
const selectedBoardId = ref('');
const uploadedPreviewUrl = ref('');

// 初始化預設選取
const initSpace = mapData.value.spaces[selectedSpaceId.value];
if (initSpace && initSpace.zones.length > 0) {
  selectedZoneId.value = initSpace.zones[0].zoneId;
  selectedBoardId.value = initSpace.zones[0].hotspotBoards[0]?.boardId || '';
}

const currentSpace = computed<SpaceVisualConfig | null>(
  () => mapData.value.spaces[selectedSpaceId.value] || null
);

const currentZone = computed<ZoneVisualConfig | null>(() => {
  if (!currentSpace.value) return null;
  return currentSpace.value.zones.find((z) => z.zoneId === selectedZoneId.value) || null;
});

const currentBoard = computed<HotspotBoardConfig | null>(() => {
  if (!currentZone.value) return null;
  return (
    currentZone.value.hotspotBoards.find((b) => b.boardId === selectedBoardId.value) ||
    null
  );
});

const spaceZoneOptions = computed(() => {
  const fromTree = treeStore.getZones(selectedSpaceId.value);
  if (fromTree.length > 0) return fromTree;
  return (currentSpace.value?.zones || []).map((z) => ({
    zoneId: z.zoneId,
    zoneName: z.zoneName
  }));
});

const zoneCells = computed(() => {
  if (!selectedZoneId.value) return [];
  return treeStore.getZoneCells(selectedZoneId.value);
});

const boundCellSet = computed(() => {
  const set = new Set<string>();
  (currentZone.value?.hotspotBoards || []).forEach((b) => {
    b.hotspots.forEach((h) => {
      if (h.cellCode) set.add(h.cellCode);
    });
  });
  return set;
});

const activeImageSrc = computed(() => {
  if (uploadedPreviewUrl.value) return uploadedPreviewUrl.value;
  if (mode.value === 'floorplan') {
    return resolvePublicAssetUrl(currentSpace.value?.floorplanImage || '');
  }
  return resolvePublicAssetUrl(currentBoard.value?.image || '');
});

const selectedHotspotIndex = ref<number | null>(null);

const activeHotspots = computed<Array<FloorplanHotspot | CellHotspot>>(() => {
  if (mode.value === 'floorplan') {
    return currentSpace.value?.floorplanHotspots || [];
  }
  return currentBoard.value?.hotspots || [];
});

const selectedFloorplanHotspot = computed<FloorplanHotspot | null>(() => {
  if (mode.value !== 'floorplan' || selectedHotspotIndex.value === null) return null;
  return currentSpace.value?.floorplanHotspots?.[selectedHotspotIndex.value] || null;
});

const selectedCellHotspot = computed<CellHotspot | null>(() => {
  if (mode.value !== 'zoneBoard' || selectedHotspotIndex.value === null) return null;
  return currentBoard.value?.hotspots?.[selectedHotspotIndex.value] || null;
});

const toastMsg = ref('');
const toastType = ref<'success' | 'error' | 'info'>('info');

function showToast(type: 'success' | 'error' | 'info', msg: string) {
  toastType.value = type;
  toastMsg.value = msg;
  window.setTimeout(() => {
    if (toastMsg.value === msg) toastMsg.value = '';
  }, 4000);
}

function onSpaceChange() {
  uploadedPreviewUrl.value = '';
  selectedHotspotIndex.value = null;
  const sp = currentSpace.value;
  if (sp && sp.zones.length > 0) {
    selectedZoneId.value = sp.zones[0].zoneId;
    selectedBoardId.value = sp.zones[0].hotspotBoards[0]?.boardId || '';
  } else {
    selectedZoneId.value = '';
    selectedBoardId.value = '';
  }
}

function onZoneChange() {
  uploadedPreviewUrl.value = '';
  selectedHotspotIndex.value = null;
  selectedBoardId.value = currentZone.value?.hotspotBoards[0]?.boardId || '';
}

function onBoardChange() {
  uploadedPreviewUrl.value = '';
  selectedHotspotIndex.value = null;
}

function addNewBoard() {
  if (!currentZone.value) return;
  const idx = currentZone.value.hotspotBoards.length + 1;
  const boardId = `${currentZone.value.zoneId.toLowerCase()}-b${idx}`;
  currentZone.value.hotspotBoards.push({
    boardId,
    title: `正面照 ${idx}`,
    image: currentZone.value.coverImage || '',
    hotspots: []
  });
  selectedBoardId.value = boardId;
  selectedHotspotIndex.value = null;
  showToast('info', `已新增板面「正面照 ${idx}」，可修改圖片路徑或上傳預覽。`);
}

function onLocalImageUpload(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  if (uploadedPreviewUrl.value) {
    URL.revokeObjectURL(uploadedPreviewUrl.value);
  }
  uploadedPreviewUrl.value = URL.createObjectURL(file);
  showToast(
    'info',
    `已載入本機預覽圖（${file.name}）。提醒：匯出前請確認 JSON 內的 image 路徑已對應轉檔後的 WebP。`
  );
}

// ==================== Pointer 拖拉畫框 / 移動 / 縮放 ====================
const stageRef = ref<HTMLDivElement | null>(null);

type DragAction =
  | { kind: 'pendingCreate'; startX: number; startY: number }
  | { kind: 'create'; startX: number; startY: number; index: number }
  | { kind: 'move'; startX: number; startY: number; index: number; orig: { x: number; y: number; w: number; h: number } }
  | { kind: 'resize'; corner: 'nw' | 'ne' | 'sw' | 'se'; startX: number; startY: number; index: number; orig: { x: number; y: number; w: number; h: number } };

const DRAG_CREATE_THRESHOLD = 1.2;

const dragState = ref<DragAction | null>(null);

function handleKeyDown(e: KeyboardEvent) {
  if (e.key === 'Escape' && selectedHotspotIndex.value !== null) {
    selectedHotspotIndex.value = null;
  }
}

onMounted(() => {
  window.addEventListener('keydown', handleKeyDown);
});

onUnmounted(() => {
  window.removeEventListener('keydown', handleKeyDown);
});

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}

function getPointerPct(e: PointerEvent): { x: number; y: number } {
  const rect = stageRef.value!.getBoundingClientRect();
  return {
    x: clamp(((e.clientX - rect.left) / rect.width) * 100, 0, 100),
    y: clamp(((e.clientY - rect.top) / rect.height) * 100, 0, 100)
  };
}

function onStagePointerDown(e: PointerEvent) {
  if (!stageRef.value || !activeImageSrc.value) return;
  if (e.target !== stageRef.value && !(e.target as HTMLElement).classList.contains('editor-img')) {
    return;
  }
  e.preventDefault();
  stageRef.value.setPointerCapture(e.pointerId);
  const pt = getPointerPct(e);
  // 僅先進入 pendingCreate，避免在空白處單點時誤建空白框並觸發草稿異動
  dragState.value = { kind: 'pendingCreate', startX: pt.x, startY: pt.y };
}

function onBoxPointerDown(e: PointerEvent, index: number) {
  e.stopPropagation();
  e.preventDefault();
  if (!stageRef.value) return;
  stageRef.value.setPointerCapture(e.pointerId);
  selectedHotspotIndex.value = index;
  const pt = getPointerPct(e);
  const target = activeHotspots.value[index];
  if (!target) return;
  dragState.value = {
    kind: 'move',
    startX: pt.x,
    startY: pt.y,
    index,
    orig: { x: target.x, y: target.y, w: target.w, h: target.h }
  };
}

function onCornerPointerDown(
  e: PointerEvent,
  index: number,
  corner: 'nw' | 'ne' | 'sw' | 'se'
) {
  e.stopPropagation();
  e.preventDefault();
  if (!stageRef.value) return;
  stageRef.value.setPointerCapture(e.pointerId);
  selectedHotspotIndex.value = index;
  const pt = getPointerPct(e);
  const target = activeHotspots.value[index];
  if (!target) return;
  dragState.value = {
    kind: 'resize',
    corner,
    startX: pt.x,
    startY: pt.y,
    index,
    orig: { x: target.x, y: target.y, w: target.w, h: target.h }
  };
}

function onStagePointerMove(e: PointerEvent) {
  if (!dragState.value || !stageRef.value) return;
  const pt = getPointerPct(e);
  let st = dragState.value;

  if (st.kind === 'pendingCreate') {
    if (
      Math.abs(pt.x - st.startX) < DRAG_CREATE_THRESHOLD &&
      Math.abs(pt.y - st.startY) < DRAG_CREATE_THRESHOLD
    ) {
      return;
    }
    if (mode.value === 'floorplan') {
      if (!currentSpace.value) return;
      if (!currentSpace.value.floorplanHotspots) {
        currentSpace.value.floorplanHotspots = [];
      }
      const newHs: FloorplanHotspot = {
        id: `fp-${Date.now()}`,
        label: '新區域熱區',
        zoneIds: [],
        x: round1(st.startX),
        y: round1(st.startY),
        w: 0,
        h: 0
      };
      currentSpace.value.floorplanHotspots.push(newHs);
      const idx = currentSpace.value.floorplanHotspots.length - 1;
      selectedHotspotIndex.value = idx;
      st = { kind: 'create', startX: st.startX, startY: st.startY, index: idx };
      dragState.value = st;
    } else {
      if (!currentBoard.value) return;
      const newHs: CellHotspot = {
        id: `hs-${Date.now()}`,
        cellCode: '',
        shortCode: '',
        label: '未綁定',
        x: round1(st.startX),
        y: round1(st.startY),
        w: 0,
        h: 0
      };
      currentBoard.value.hotspots.push(newHs);
      const idx = currentBoard.value.hotspots.length - 1;
      selectedHotspotIndex.value = idx;
      st = { kind: 'create', startX: st.startX, startY: st.startY, index: idx };
      dragState.value = st;
    }
  }

  const target = activeHotspots.value[st.index];
  if (!target) return;

  if (st.kind === 'create') {
    const x1 = Math.min(st.startX, pt.x);
    const y1 = Math.min(st.startY, pt.y);
    const x2 = Math.max(st.startX, pt.x);
    const y2 = Math.max(st.startY, pt.y);
    target.x = round1(x1);
    target.y = round1(y1);
    target.w = round1(x2 - x1);
    target.h = round1(y2 - y1);
  } else if (st.kind === 'move') {
    const dx = pt.x - st.startX;
    const dy = pt.y - st.startY;
    target.x = round1(clamp(st.orig.x + dx, 0, 100 - st.orig.w));
    target.y = round1(clamp(st.orig.y + dy, 0, 100 - st.orig.h));
  } else if (st.kind === 'resize') {
    const { orig, corner } = st;
    let left = orig.x;
    let top = orig.y;
    let right = orig.x + orig.w;
    let bottom = orig.y + orig.h;
    if (corner.includes('w')) left = clamp(pt.x, 0, right - 2);
    if (corner.includes('e')) right = clamp(pt.x, left + 2, 100);
    if (corner.includes('n')) top = clamp(pt.y, 0, bottom - 2);
    if (corner.includes('s')) bottom = clamp(pt.y, top + 2, 100);
    target.x = round1(left);
    target.y = round1(top);
    target.w = round1(right - left);
    target.h = round1(bottom - top);
  }
}

function onStagePointerUp(e: PointerEvent) {
  if (!dragState.value) return;
  const st = dragState.value;
  if (stageRef.value?.hasPointerCapture(e.pointerId)) {
    stageRef.value.releasePointerCapture(e.pointerId);
  }
  if (st.kind === 'pendingCreate') {
    // 單點空白處未拖拉：取消選取，不新增空白框
    selectedHotspotIndex.value = null;
  } else if (st.kind === 'create') {
    const target = activeHotspots.value[st.index];
    if (target && (target.w < 1.5 || target.h < 1.5)) {
      removeHotspot(st.index);
    }
  }
  dragState.value = null;
}

function removeHotspot(index: number) {
  if (mode.value === 'floorplan') {
    currentSpace.value?.floorplanHotspots?.splice(index, 1);
  } else {
    currentBoard.value?.hotspots.splice(index, 1);
  }
  selectedHotspotIndex.value = null;
}

function toggleZoneBinding(zoneId: string) {
  const hs = selectedFloorplanHotspot.value;
  if (!hs) return;
  const idx = hs.zoneIds.indexOf(zoneId);
  if (idx >= 0) {
    hs.zoneIds.splice(idx, 1);
  } else {
    hs.zoneIds.push(zoneId);
  }
}

function onCellCodePicked(cellCode: string) {
  const hs = selectedCellHotspot.value;
  if (!hs) return;
  hs.cellCode = cellCode;
  const info = zoneCells.value.find((c) => c.cellCode === cellCode);
  if (info) {
    hs.shortCode = info.shortCode;
    hs.label = info.shortCode;
  }
}

// ==================== 匯出 / 複製 / 匯入 JSON ====================
const exportJsonText = computed(() => {
  const out: LocationVisualMapConfig = {
    ...mapData.value,
    version: new Date().toISOString().slice(0, 10)
  };
  return JSON.stringify(out, null, 2);
});

async function copyJson() {
  try {
    await navigator.clipboard.writeText(exportJsonText.value);
    showToast('success', '✅ 已複製完整 JSON！請貼回 frontend/src/assets/location-visual-map.json。');
  } catch {
    showToast('error', '瀏覽器不支援自動複製，請改用「下載 JSON」。');
  }
}

function downloadJson() {
  const blob = new Blob([exportJsonText.value], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'location-visual-map.json';
  a.click();
  URL.revokeObjectURL(url);
  showToast('success', '✅ 已下載 location-visual-map.json！請覆蓋至 frontend/src/assets/。');
}

function onImportJsonFile(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || '')) as LocationVisualMapConfig;
      if (!parsed || typeof parsed.spaces !== 'object') {
        throw new Error('缺少 spaces 欄位');
      }
      mapData.value = parsed;
      selectedHotspotIndex.value = null;
      onSpaceChange();
      showToast('success', '✅ 已成功匯入 JSON 設定！');
    } catch (err) {
      showToast('error', `❌ 匯入失敗：${err instanceof Error ? err.message : '格式錯誤'}`);
    }
  };
  reader.readAsText(file, 'utf-8');
}
</script>

<template>
  <div>
    <!-- 無權限攔截 -->
    <section v-if="!canAccess" class="card">
      <h1 class="page-title">🔒 需要管理員權限</h1>
      <div class="alert alert-error">
        熱區框選工具僅限管理員（<code>ADMIN</code>）或本機開發環境使用。
      </div>
      <button
        type="button"
        class="btn btn-primary btn-block"
        @click="router.push('/locations')"
      >
        返回選擇格位
      </button>
    </section>

    <template v-else>
      <section class="card">
        <div class="editor-head">
          <div>
            <h1 class="page-title">🛠️ 管理員熱區框選工具</h1>
            <p class="page-desc">
              在照片上<strong>拖拉畫出矩形框</strong>，綁定 <code>cellCode</code> 或區域後，一鍵匯出覆蓋至
              <code class="mono">frontend/src/assets/location-visual-map.json</code>。
            </p>
          </div>
          <button
            type="button"
            class="btn btn-outline"
            @click="router.push('/locations')"
          >
            ↩️ 返回導覽
          </button>
        </div>

        <div v-if="toastMsg" class="alert" :class="`alert-${toastType}`">
          {{ toastMsg }}
        </div>

        <div class="alert" :class="visualMapStore.hasDraft ? 'alert-warn' : 'alert-info'">
          <span v-if="visualMapStore.hasDraft">
            💾 已自動暫存<strong>本機草稿預覽</strong>，點「↩️ 返回導覽」即可立即實測剛拉好的框；若要發布給所有志工，請點「⬇️ 下載 JSON」覆蓋至專案後重新部署。
          </span>
          <span v-else>
            目前顯示線上正式版（版本 <code class="mono">{{ visualMapStore.bundledVersion }}</code>）。開始拉框後會自動暫存至本機瀏覽器，返回「選擇格位」即可立刻測試。
          </span>
        </div>

        <!-- 編輯模式切換 -->
        <div class="btn-row mb-12">
          <button
            type="button"
            class="btn flex-1"
            :class="mode === 'zoneBoard' ? 'btn-dark-green' : 'btn-outline'"
            @click="mode = 'zoneBoard'; selectedHotspotIndex = null; uploadedPreviewUrl = ''"
          >
            📷 區域正面照熱區（綁定格位）
          </button>
          <button
            type="button"
            class="btn flex-1"
            :class="mode === 'floorplan' ? 'btn-dark-green' : 'btn-outline'"
            @click="mode = 'floorplan'; selectedHotspotIndex = null; uploadedPreviewUrl = ''"
          >
            🗺️ 空間平面圖熱區（綁定區域）
          </button>
        </div>

        <!-- 目標選擇 -->
        <div class="control-grid">
          <div class="field mb-0">
            <label class="field-label" for="edSpace">空間代碼</label>
            <select
              id="edSpace"
              v-model="selectedSpaceId"
              class="select"
              @change="onSpaceChange"
            >
              <option v-for="sk in spaceKeys" :key="sk" :value="sk">
                {{ sk }} {{ mapData.spaces[sk]?.spaceName || '' }}
              </option>
            </select>
          </div>

          <template v-if="mode === 'zoneBoard' && currentSpace">
            <div class="field mb-0">
              <label class="field-label" for="edZone">區域</label>
              <select
                id="edZone"
                v-model="selectedZoneId"
                class="select"
                @change="onZoneChange"
              >
                <option
                  v-for="z in currentSpace.zones"
                  :key="z.zoneId"
                  :value="z.zoneId"
                >
                  {{ z.zoneName }} ({{ z.zoneId }})
                </option>
              </select>
            </div>

            <div v-if="currentZone" class="field mb-0">
              <label class="field-label" for="edBoard">照片板面</label>
              <div class="board-select-row">
                <select
                  id="edBoard"
                  v-model="selectedBoardId"
                  class="select"
                  @change="onBoardChange"
                >
                  <option
                    v-for="b in currentZone.hotspotBoards"
                    :key="b.boardId"
                    :value="b.boardId"
                  >
                    {{ b.title }}（{{ b.hotspots.length }} 框）
                  </option>
                </select>
                <button
                  type="button"
                  class="btn btn-outline-green"
                  @click="addNewBoard"
                >
                  ＋板面
                </button>
              </div>
            </div>
          </template>
        </div>

        <div v-if="mode === 'zoneBoard'" class="progress-bar-info">
          本區標記進度：<strong>{{ boundCellSet.size }} / {{ zoneCells.length }}</strong> 格已綁定
        </div>

        <div class="btn-row mt-12">
          <label class="btn btn-outline">
            📂 上傳本機圖片預覽
            <input
              type="file"
              accept="image/*"
              class="sr-only-input"
              @change="onLocalImageUpload"
            />
          </label>
          <button type="button" class="btn btn-primary" @click="copyJson">
            📋 複製完整 JSON
          </button>
          <button type="button" class="btn btn-outline-blue" @click="downloadJson">
            ⬇️ 下載 JSON
          </button>
          <label class="btn btn-outline-warn">
            📥 匯入 JSON
            <input
              type="file"
              accept="application/json,.json"
              class="sr-only-input"
              @change="onImportJsonFile"
            />
          </label>
          <button
            v-if="visualMapStore.hasDraft"
            type="button"
            class="btn btn-outline"
            @click="resetToBundled"
          >
            🔄 還原為線上正式版
          </button>
        </div>
      </section>

      <!-- 畫布區 -->
      <section class="card">
        <p class="page-desc">
          💡 在空白處<strong>按住拖拉</strong>可新增熱區；點擊既有方框可<strong>拖曳移動</strong>，拖曳四個白點可<strong>縮放大小</strong>。
        </p>

        <div
          v-if="activeImageSrc"
          ref="stageRef"
          class="editor-stage"
          @pointerdown="onStagePointerDown"
          @pointermove="onStagePointerMove"
          @pointerup="onStagePointerUp"
          @pointercancel="onStagePointerUp"
        >
          <img
            :src="activeImageSrc"
            alt="編輯底圖"
            class="editor-img"
            draggable="false"
          />

          <div
            v-for="(hs, idx) in activeHotspots"
            :key="(hs as any).id || `${idx}`"
            class="editor-box"
            :class="{ selected: idx === selectedHotspotIndex }"
            :style="{
              left: `${hs.x}%`,
              top: `${hs.y}%`,
              width: `${hs.w}%`,
              height: `${hs.h}%`
            }"
            @pointerdown="(e) => onBoxPointerDown(e, idx)"
          >
            <span class="editor-box-label">
              {{ hs.label || ('cellCode' in hs ? hs.shortCode : '') || `框 ${idx + 1}` }}
            </span>

            <template v-if="idx === selectedHotspotIndex">
              <span class="handle nw" @pointerdown="(e) => onCornerPointerDown(e, idx, 'nw')" />
              <span class="handle ne" @pointerdown="(e) => onCornerPointerDown(e, idx, 'ne')" />
              <span class="handle sw" @pointerdown="(e) => onCornerPointerDown(e, idx, 'sw')" />
              <span class="handle se" @pointerdown="(e) => onCornerPointerDown(e, idx, 'se')" />
            </template>
          </div>
        </div>
        <div v-else class="alert alert-warn">目前尚未設定底圖，請上傳或設定圖片路徑。</div>
      </section>

      <!-- 選取熱區屬性面板 -->
      <section v-if="selectedFloorplanHotspot" class="card">
        <div class="prop-header">
          <h2 class="section-title mb-0">編輯平面圖熱區 #{{ (selectedHotspotIndex ?? 0) + 1 }}</h2>
          <div class="prop-actions">
            <button
              type="button"
              class="btn btn-outline"
              @click="selectedHotspotIndex = null"
            >
              取消選取
            </button>
            <button
              type="button"
              class="btn btn-danger-outline"
              @click="removeHotspot(selectedHotspotIndex!)"
            >
              🗑️ 刪除框
            </button>
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="fpLabel">顯示名稱</label>
          <input
            id="fpLabel"
            v-model="selectedFloorplanHotspot.label"
            type="text"
            class="input"
          />
        </div>

        <div class="field">
          <span class="field-label">綁定區域（可複選，例如右側書架同時綁 Z01＋Z03）</span>
          <div class="zone-check-list">
            <label
              v-for="z in spaceZoneOptions"
              :key="z.zoneId"
              class="zone-check-item"
            >
              <input
                type="checkbox"
                :checked="selectedFloorplanHotspot.zoneIds.includes(z.zoneId)"
                @change="toggleZoneBinding(z.zoneId)"
              />
              <span>{{ z.zoneName }}（<span class="mono">{{ z.zoneId }}</span>）</span>
            </label>
          </div>
        </div>

        <div class="coord-grid">
          <div class="field mb-0">
            <label class="field-label">X (%)</label>
            <input v-model.number="selectedFloorplanHotspot.x" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">Y (%)</label>
            <input v-model.number="selectedFloorplanHotspot.y" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">W (%)</label>
            <input v-model.number="selectedFloorplanHotspot.w" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">H (%)</label>
            <input v-model.number="selectedFloorplanHotspot.h" type="number" step="0.1" class="input" />
          </div>
        </div>
      </section>

      <section v-if="selectedCellHotspot" class="card">
        <div class="prop-header">
          <h2 class="section-title mb-0">編輯層格熱區 #{{ (selectedHotspotIndex ?? 0) + 1 }}</h2>
          <div class="prop-actions">
            <button
              type="button"
              class="btn btn-outline"
              @click="selectedHotspotIndex = null"
            >
              取消選取
            </button>
            <button
              type="button"
              class="btn btn-danger-outline"
              @click="removeHotspot(selectedHotspotIndex!)"
            >
              🗑️ 刪除框
            </button>
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="cellSelect">綁定格位（cellCode）</label>
          <select
            id="cellSelect"
            :value="selectedCellHotspot.cellCode"
            class="select"
            @change="onCellCodePicked(($event.target as HTMLSelectElement).value)"
          >
            <option value="">-- 請選擇格位 --</option>
            <option
              v-for="c in zoneCells"
              :key="c.cellCode"
              :value="c.cellCode"
            >
              {{ boundCellSet.has(c.cellCode) ? '✅ ' : '' }}[{{ c.shortCode }}] {{ c.shelfName }} ({{ c.cellCode }})
            </option>
          </select>
        </div>

        <div class="field">
          <label class="field-label" for="hsLabel">熱區顯示標籤</label>
          <input
            id="hsLabel"
            v-model="selectedCellHotspot.label"
            type="text"
            class="input"
            placeholder="例如：B1-S1"
          />
        </div>

        <div class="coord-grid">
          <div class="field mb-0">
            <label class="field-label">X (%)</label>
            <input v-model.number="selectedCellHotspot.x" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">Y (%)</label>
            <input v-model.number="selectedCellHotspot.y" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">W (%)</label>
            <input v-model.number="selectedCellHotspot.w" type="number" step="0.1" class="input" />
          </div>
          <div class="field mb-0">
            <label class="field-label">H (%)</label>
            <input v-model.number="selectedCellHotspot.h" type="number" step="0.1" class="input" />
          </div>
        </div>
      </section>

      <!-- 既有熱區清單快捷選取 -->
      <section v-if="activeHotspots.length > 0" class="card">
        <h2 class="section-title">目前畫面熱區清單（{{ activeHotspots.length }}）</h2>
        <div class="hs-chip-list">
          <button
            v-for="(hs, idx) in activeHotspots"
            :key="`chip-${idx}`"
            type="button"
            class="btn"
            :class="idx === selectedHotspotIndex ? 'btn-dark-green' : 'btn-outline'"
            @click="selectedHotspotIndex = selectedHotspotIndex === idx ? null : idx"
          >
            #{{ idx + 1 }} {{ hs.label || ('cellCode' in hs ? hs.shortCode : '') || '未命名' }}
          </button>
        </div>
      </section>
    </template>
  </div>
</template>

<style scoped>
.editor-head {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.mb-12 {
  margin-bottom: 12px;
}

.mt-12 {
  margin-top: 12px;
}

.mb-0 {
  margin-bottom: 0;
}

.flex-1 {
  flex: 1;
}

.control-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
}

.board-select-row {
  display: flex;
  gap: 8px;
}

.progress-bar-info {
  margin-top: 12px;
  padding: 10px 12px;
  background: var(--primary-soft);
  border: 1px solid var(--primary-border);
  border-radius: 8px;
  color: var(--primary);
  font-size: 16px;
}

.editor-stage {
  position: relative;
  width: 100%;
  border: 2px solid #475569;
  border-radius: var(--radius-sm);
  overflow: hidden;
  touch-action: none;
  user-select: none;
  cursor: crosshair;
  background: #0f172a;
}

.editor-img {
  display: block;
  width: 100%;
  height: auto;
  pointer-events: none;
}

.editor-box {
  position: absolute;
  border: 2px solid #16a34a;
  background: rgba(22, 163, 74, 0.25);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: move;
  box-sizing: border-box;
}

.editor-box.selected {
  border: 3px solid #f59e0b;
  background: rgba(245, 158, 11, 0.28);
  z-index: 10;
}

.editor-box-label {
  background: rgba(15, 23, 42, 0.85);
  color: #ffffff;
  font-size: 13px;
  font-weight: 700;
  padding: 2px 6px;
  border-radius: 4px;
  pointer-events: none;
  text-align: center;
}

.handle {
  position: absolute;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  background: #ffffff;
  border: 2.5px solid #f59e0b;
  z-index: 12;
}

.handle.nw { left: -9px; top: -9px; cursor: nwse-resize; }
.handle.ne { right: -9px; top: -9px; cursor: nesw-resize; }
.handle.sw { left: -9px; bottom: -9px; cursor: nesw-resize; }
.handle.se { right: -9px; bottom: -9px; cursor: nwse-resize; }

.prop-header {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  margin-bottom: 12px;
}

.prop-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.zone-check-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.zone-check-item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  min-height: 48px;
  border-radius: 8px;
  border: 1.5px solid var(--border);
  background: var(--surface-subtle);
  cursor: pointer;
  font-size: 16px;
}

.zone-check-item input[type="checkbox"] {
  width: 22px;
  height: 22px;
  accent-color: var(--primary-bright);
}

.coord-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
}

.hs-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
</style>
