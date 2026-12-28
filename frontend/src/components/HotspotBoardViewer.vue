<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { resolvePublicAssetUrl } from '@/utils/assetUrl';
import type { CellHotspot, HotspotBoardConfig } from '@/types/api';

const props = defineProps<{
  boards: HotspotBoardConfig[];
}>();

const emit = defineEmits<{
  selectCell: [cellCode: string];
}>();

const activeBoardIdx = ref(0);
const zoomed = ref(false);

watch(
  () => props.boards,
  () => {
    activeBoardIdx.value = 0;
    zoomed.value = false;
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
      <span class="board-hint">👆 點擊照片上的綠色層格框直接進入盤點</span>
      <button
        type="button"
        class="btn btn-outline zoom-btn"
        @click="zoomed = !zoomed"
      >
        {{ zoomed ? '縮小全覽' : '🔍 放大 160%' }}
      </button>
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
          :style="{
            left: `${hs.x}%`,
            top: `${hs.y}%`,
            width: `${hs.w}%`,
            height: `${hs.h}%`
          }"
          :aria-label="`${hs.shortCode} ${hs.label}`"
          @click="handleHotspotClick(hs)"
        >
          <span class="cell-hs-tag">{{ hs.label || hs.shortCode }}</span>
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

.zoom-btn {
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
  border: 2px solid #16a34a;
  background: rgba(22, 163, 74, 0.26);
  border-radius: 6px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
}

.cell-hotspot:hover,
.cell-hotspot:focus-visible {
  background: rgba(22, 163, 74, 0.48);
  outline: 2px solid #ffffff;
}

.cell-hs-tag {
  background: rgba(22, 101, 52, 0.92);
  color: #ffffff;
  font-size: 13px;
  font-weight: 800;
  padding: 2px 6px;
  border-radius: 4px;
  line-height: 1.2;
  white-space: nowrap;
}
</style>
