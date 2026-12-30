import { defineStore } from 'pinia';
import { ref } from 'vue';
import { callGasApi } from '@/api/client';
import type { BatchSubmitRecord, LocationInfo } from '@/types/api';

export interface StocktakeLogCard extends BatchSubmitRecord {
  status: 'ACTIVE' | 'VOIDED';
  restoredQty?: number | null;
}

export interface LastBatchInfo {
  batchId: string;
  cellCode: string;
  displayTitle: string;
  records: StocktakeLogCard[];
}

export const useStocktakeStore = defineStore('stocktake', () => {
  const currentLocation = ref<LocationInfo | null>(null);
  const browsingLabel = ref('');
  const lastBatch = ref<LastBatchInfo | null>(null);

  function setLocation(loc: LocationInfo | null) {
    currentLocation.value = loc;
  }

  function setBrowsingLabel(label: string) {
    browsingLabel.value = label;
  }

  async function resolveCell(cellCode: string): Promise<LocationInfo> {
    const res = await callGasApi<LocationInfo>('loc.resolve', { cellCode });
    currentLocation.value = res.data;
    return res.data;
  }

  function recordBatchResult(
    batchId: string,
    cellCode: string,
    displayTitle: string,
    records: BatchSubmitRecord[]
  ) {
    lastBatch.value = {
      batchId,
      cellCode,
      displayTitle,
      records: records.map((r) => ({
        ...r,
        status: 'ACTIVE'
      }))
    };
  }

  function updateLogRecord(logId: string, updates: { itemName?: string; newQty?: number }) {
    if (!lastBatch.value) return;
    const target = lastBatch.value.records.find((r) => r.logId === logId);
    if (!target) return;
    if (updates.itemName !== undefined) target.itemName = updates.itemName;
    if (updates.newQty !== undefined) target.newQty = updates.newQty;
  }

  function markLogVoided(logId: string, restoredQty: number | null) {
    if (!lastBatch.value) return;
    const target = lastBatch.value.records.find((r) => r.logId === logId);
    if (!target) return;
    target.status = 'VOIDED';
    target.restoredQty = restoredQty;
  }

  function clearLastBatch() {
    lastBatch.value = null;
  }

  return {
    currentLocation,
    browsingLabel,
    lastBatch,
    setLocation,
    setBrowsingLabel,
    resolveCell,
    recordBatchResult,
    updateLogRecord,
    markLogVoided,
    clearLastBatch
  };
});
