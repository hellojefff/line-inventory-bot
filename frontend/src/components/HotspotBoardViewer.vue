<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { resolvePublicAssetUrl } from '@/utils/assetUrl';
import type { CellHotspot, HotspotBoardConfig } from '@/types/api';

const props = defineProps<{
  boards: HotspotBoardConfig[];
  activeCellCode?: string;
}>();

const emit = defineEmits<{
  selectCell: [cellCode: string];
}>();

function findBoardIndexForCell(boards: HotspotBoardConfig[], cellCode?: string): number {
  const target = cellCode?.trim().toUpperCase();
  if (!target) return 0;
  const idx = boards.findIndex((b) =>
    b.hotspots.some((hs) => hs.cellCode.toUpperCase() === target)
  );
  return idx >= 0 ? idx : 0;
}

const activeBoardIdx = ref(findBoardIndexForCell(props.boards, props.activeCellCode));
const zoomed = ref(false);
const showLabels = ref(false);

watch(
  [() => props.boards, () => props.activeCellCode],
  ([newBoards, newCellCode], [oldBoards]) => {
    if (newBoards !== oldBoards) {
      zoomed.value = false;
    }
    activeBoardIdx.value = findBoardIndexForCell(newBoards, newCellCode);
  }
);

const activeBoard = computed(() => props.boards[activeBoardIdx.value] || null);

function handleHotspotClick(hs: CellHotspot) {
  if (hs.cellCode) {
    emit('selectCell', hs.cellCode);
  }
}
</script>

<template>
  <div v-if="activeBoard" class="board-wrap">
    <div v-if="boards.length > 1" class="btn-row board-tabs">
      <button
        v-for="(b, idx) in boards"
        :key="b.boardId"
        type="button"
        class="btn flex-1"
        :class="idx === activeBoardIdx ? 'btn-dark-green' : 'btn-outline'"
        @click="activeBoardIdx = idx"
      >
        {{ b.title }}
      </button>
    </div>

    <div class="board-toolbar">
      <span class="board-hint">
        {{ showLabels ? '👆 點擊照片上的綠色層格框直接進入盤點' : '👆 點擊照片上對應的綠點即可直接盤點' }}
      </span>
      <div class="toolbar-actions">
        <button
          type="button"
          class="btn toolbar-btn"
          :class="showLabels ? 'btn-dark-green' : 'btn-outline'"
          :aria-pressed="showLabels"
          @click="showLabels = !showLabels"
        >
          🏷️ 顯示編號
        </button>
        <button
          type="button"
          class="btn btn-outline toolbar-btn"
          @click="zoomed = !zoomed"
        >
          {{ zoomed ? '縮小全覽' : '🔍 放大 160%' }}
        </button>
      </div>
    </div>

    <div class="board-scroller">
      <div class="board-stage" :class="{ zoomed }">
        <img
          :src="resolvePublicAssetUrl(activeBoard.image)"
          :alt="activeBoard.title"
          class="board-img"
        />
        <button
          v-for="(hs, i) in activeBoard.hotspots"
          :key="hs.id || `${hs.cellCode}-${i}`"
          type="button"
          class="cell-hotspot"
          :class="{ 'show-labels': showLabels }"
          :style="{
            left: `${hs.x}%`,
            top: `${hs.y}%`,
            width: `${hs.w}%`,
            height: `${hs.h}%`
          }"
          :aria-label="`${hs.shortCode} ${hs.label}`"
          @click="handleHotspotClick(hs)"
        >
          <span v-if="showLabels" class="cell-hs-tag">{{ hs.label || hs.shortCode }}</span>
          <span v-else class="cell-hs-dot" aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.board-tabs {
  margin-bottom: 10px;
}

.flex-1 {
  flex: 1;
}

.board-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
  flex-wrap: wrap;
}

.board-hint {
  font-size: 16px;
  color: var(--text-muted);
  font-weight: 600;
}

.toolbar-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.toolbar-btn {
  min-height: 48px;
  font-size: 16px;
}

.board-scroller {
  width: 100%;
  overflow-x: auto;
  border-radius: var(--radius-sm);
  border: 2px solid #cbd5e1;
  background: #0f172a;
}

.board-stage {
  position: relative;
  width: 100%;
  transition: width 0.2s ease;
}

.board-stage.zoomed {
  width: 160%;
}

.board-img {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
}

.cell-hotspot {
  position: absolute;
  border: 2px solid transparent;
  background: transparent;
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  transition: background-color 0.12s ease, border-color 0.12s ease;
}

.cell-hotspot:hover,
.cell-hotspot:focus-visible {
  background: rgba(22, 163, 74, 0.18);
  border-color: rgba(22, 163, 74, 0.55);
  outline: 2px solid rgba(255, 255, 255, 0.85);
}

.cell-hotspot:active {
  background: rgba(22, 163, 74, 0.28);
}

.cell-hotspot.show-labels {
  border: 2px solid #16a34a;
  background: rgba(22, 163, 74, 0.26);
}

.cell-hotspot.show-labels:hover,
.cell-hotspot.show-labels:focus-visible {
  background: rgba(22, 163, 74, 0.48);
  outline: 2px solid #ffffff;
}

.cell-hs-dot {
  display: block;
  width: 15px;
  height: 15px;
  border-radius: 50%;
  background: #166534;
  border: 2.5px solid #ffffff;
  box-shadow:
    0 0 0 3px rgba(22, 163, 74, 0.35),
    0 2px 6px rgba(15, 23, 42, 0.45);
  pointer-events: none;
}

.cell-hs-tag {
  background: rgba(15, 23, 42, 0.85);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  line-height: 1.2;
  white-space: nowrap;
  pointer-events: none;
}
</style>
