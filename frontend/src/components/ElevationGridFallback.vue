<script setup lang="ts">
import { computed } from 'vue';
import { useLocationTreeStore } from '@/stores/locationTree';

const props = defineProps<{
  zoneId: string;
}>();

const emit = defineEmits<{
  selectCell: [cellCode: string];
}>();

const treeStore = useLocationTreeStore();

const boxGroups = computed(() => {
  const boxes = treeStore.getBoxes(props.zoneId);
  return boxes.map((box) => ({
    ...box,
    shelves: treeStore.getShelves(props.zoneId, box.boxId)
  }));
});
</script>

<template>
  <div class="elevation-wrap">
    <div v-if="boxGroups.length === 0" class="alert alert-warn">
      此區域目前尚未設定櫃位與層格明細。
    </div>

    <div v-for="box in boxGroups" :key="box.boxId" class="cabinet-card">
      <div class="cabinet-header">
        <span class="cabinet-id mono">{{ box.boxId }}</span>
        <span class="cabinet-name">{{ box.boxName }}</span>
      </div>

      <div class="shelf-stack">
        <button
          v-for="shelf in box.shelves"
          :key="shelf.cellCode"
          type="button"
          class="shelf-slot"
          @click="emit('selectCell', shelf.cellCode)"
        >
          <span class="shelf-code mono">{{ shelf.shortCode }}</span>
          <div class="shelf-info">
            <div class="shelf-name">{{ shelf.shelfName }}</div>
            <div v-if="shelf.defaultItem" class="shelf-default">
              常態：{{ shelf.defaultItem }}
            </div>
          </div>
          <span class="shelf-go">盤點 ›</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.elevation-wrap {
  display: grid;
  grid-template-columns: 1fr;
  gap: 14px;
}

.cabinet-card {
  border: 2px solid #94a3b8;
  border-radius: var(--radius-sm);
  background: #f8fafc;
  overflow: hidden;
}

.cabinet-header {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  background: #334155;
  color: #ffffff;
  font-size: 17px;
  font-weight: 800;
}

.cabinet-id {
  background: #16a34a;
  color: #ffffff;
  padding: 2px 8px;
  border-radius: 6px;
  font-size: 15px;
}

.shelf-stack {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
}

.shelf-slot {
  width: 100%;
  min-height: 54px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1.5px solid var(--primary-bright);
  background: #ffffff;
  text-align: left;
  cursor: pointer;
}

.shelf-slot:hover,
.shelf-slot:focus-visible {
  background: var(--primary-soft);
}

.shelf-slot:active {
  transform: scale(0.99);
}

.shelf-code {
  flex-shrink: 0;
  min-width: 72px;
  text-align: center;
  padding: 6px 8px;
  border-radius: 6px;
  background: var(--primary);
  color: #ffffff;
  font-size: 16px;
  font-weight: 800;
}

.shelf-info {
  flex: 1;
  min-width: 0;
}

.shelf-name {
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.3;
}

.shelf-default {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.shelf-go {
  flex-shrink: 0;
  font-size: 15px;
  font-weight: 800;
  color: var(--primary);
}
</style>
