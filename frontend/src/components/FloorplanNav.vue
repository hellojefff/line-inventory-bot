<script setup lang="ts">
import { ref } from 'vue';
import { resolvePublicAssetUrl } from '@/utils/assetUrl';
import type { FloorplanHotspot, ZoneVisualConfig } from '@/types/api';

const props = defineProps<{
  spaceName: string;
  floorplanImage: string;
  hotspots: FloorplanHotspot[];
  zoneVisuals: ZoneVisualConfig[];
}>();

const emit = defineEmits<{
  selectZone: [zoneId: string];
}>();

const splitChoices = ref<ZoneVisualConfig[]>([]);
const splitTitle = ref('');

function getZoneVisual(zoneId: string): ZoneVisualConfig {
  return (
    props.zoneVisuals.find((z) => z.zoneId === zoneId) || {
      zoneId,
      zoneName: zoneId,
      coverImage: '',
      hotspotBoards: []
    }
  );
}

function handleHotspotClick(hs: FloorplanHotspot) {
  if (!hs.zoneIds || hs.zoneIds.length === 0) return;
  if (hs.zoneIds.length === 1) {
    emit('selectZone', hs.zoneIds[0]);
    return;
  }
  // 複合熱區（如右側書架）：跳出大按鈕分流選單
  splitTitle.value = hs.label;
  splitChoices.value = hs.zoneIds.map(getZoneVisual);
}

function pickSplitZone(zoneId: string) {
  splitChoices.value = [];
  emit('selectZone', zoneId);
}
</script>

<template>
  <div class="floorplan-wrap">
    <p class="fp-hint">
      👆 請直接點擊平面圖上對應的<strong>綠色區域框</strong>進入盤點（右側書架點擊後可選擇藏書區或下方置物櫃）：
    </p>

    <div class="fp-stage">
      <img
        :src="resolvePublicAssetUrl(floorplanImage)"
        :alt="`${spaceName} 平面圖`"
        class="fp-img"
      />
      <button
        v-for="hs in hotspots"
        :key="hs.id"
        type="button"
        class="fp-hotspot"
        :style="{
          left: `${hs.x}%`,
          top: `${hs.y}%`,
          width: `${hs.w}%`,
          height: `${hs.h}%`
        }"
        :aria-label="hs.label"
        @click="handleHotspotClick(hs)"
      >
        <span class="fp-hs-label">{{ hs.label }}</span>
      </button>
    </div>

    <!-- 複合熱區大按鈕分流彈窗 -->
    <div
      v-if="splitChoices.length > 0"
      class="modal-overlay"
      role="dialog"
      aria-modal="true"
    >
      <div class="modal-panel">
        <h3 class="section-title">請選擇要盤點的區域</h3>
        <p class="page-desc">您點選了「{{ splitTitle }}」，請選擇上方或下方區域：</p>

        <div class="split-list">
          <button
            v-for="z in splitChoices"
            :key="z.zoneId"
            type="button"
            class="split-btn"
            @click="pickSplitZone(z.zoneId)"
          >
            <img
              v-if="z.coverImage"
              :src="resolvePublicAssetUrl(z.coverImage)"
              :alt="z.zoneName"
              class="split-thumb"
            />
            <div class="split-info">
              <div class="split-name">{{ z.zoneName }}</div>
              <div class="split-id mono">{{ z.zoneId }}</div>
            </div>
            <span class="split-arrow">›</span>
          </button>
        </div>

        <button
          type="button"
          class="btn btn-outline btn-block split-cancel"
          @click="splitChoices = []"
        >
          取消返回平面圖
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.fp-hint {
  font-size: 16px;
  color: var(--text-muted);
  margin-bottom: 10px;
  line-height: 1.45;
}

.fp-stage {
  position: relative;
  width: 100%;
  border-radius: var(--radius-sm);
  overflow: hidden;
  border: 2px solid #cbd5e1;
  background: #ffffff;
}

.fp-img {
  display: block;
  width: 100%;
  height: auto;
  user-select: none;
}

.fp-hotspot {
  position: absolute;
  border: 2.5px solid #166534;
  background: rgba(22, 163, 74, 0.24);
  border-radius: 8px;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 4px;
  transition: background-color 0.15s ease, transform 0.08s ease;
}

.fp-hotspot:hover,
.fp-hotspot:focus-visible {
  background: rgba(22, 163, 74, 0.42);
  outline: 3px solid #15803d;
}

.fp-hotspot:active {
  transform: scale(0.98);
}

.fp-hs-label {
  background: rgba(22, 101, 52, 0.92);
  color: #ffffff;
  font-size: 14px;
  font-weight: 800;
  padding: 4px 8px;
  border-radius: 6px;
  line-height: 1.25;
  text-align: center;
  box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
}

.split-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 16px;
}

.split-btn {
  width: 100%;
  min-height: 84px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  border-radius: var(--radius-sm);
  border: 2px solid var(--primary-bright);
  background: var(--primary-soft);
  text-align: left;
  cursor: pointer;
}

.split-btn:active {
  transform: scale(0.99);
}

.split-thumb {
  width: 84px;
  height: 64px;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  flex-shrink: 0;
}

.split-info {
  flex: 1;
  min-width: 0;
}

.split-name {
  font-size: 19px;
  font-weight: 800;
  color: var(--primary);
  line-height: 1.3;
}

.split-id {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.split-arrow {
  font-size: 28px;
  font-weight: 800;
  color: var(--primary);
  flex-shrink: 0;
}

.split-cancel {
  margin-top: 4px;
}
</style>
