import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import bundledVisualMapRaw from '@/assets/location-visual-map.json';
import type { LocationVisualMapConfig } from '@/types/api';

const DRAFT_STORAGE_KEY = 'jf_visual_map_draft_v1';

interface StoredDraftPayload {
  baseVersion: string;
  savedAt: string;
  config: LocationVisualMapConfig;
}

const bundledConfig = bundledVisualMapRaw as LocationVisualMapConfig;

function loadDraft(): StoredDraftPayload | null {
  try {
    const raw = localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredDraftPayload>;
    if (
      !parsed ||
      typeof parsed.baseVersion !== 'string' ||
      !parsed.config ||
      typeof parsed.config.spaces !== 'object'
    ) {
      return null;
    }
    // 若線上已部署更新版本（version 變更），自動改以最新正式版為準，避免舊草稿蓋掉新上線熱區
    if (parsed.baseVersion !== bundledConfig.version) {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
      return null;
    }
    return parsed as StoredDraftPayload;
  } catch {
    return null;
  }
}

/**
 * 視覺導覽熱區設定 Store
 * 預設讀取打包進專案的 location-visual-map.json；
 * 管理員於編輯器拉框時會自動暫存至 localStorage（絕不使用 IndexedDB），
 * 讓返回「選擇格位」時可立即預覽測試剛拉好的熱區框。
 */
export const useVisualMapStore = defineStore('visualMap', () => {
  const initialDraft = loadDraft();
  const hasDraft = ref(Boolean(initialDraft));
  const draftSavedAt = ref(initialDraft?.savedAt || '');
  const visualMap = ref<LocationVisualMapConfig>(
    JSON.parse(JSON.stringify(initialDraft ? initialDraft.config : bundledConfig)) as LocationVisualMapConfig
  );

  const bundledVersion = computed(() => bundledConfig.version);

  function saveDraft(config: LocationVisualMapConfig) {
    const cloned = JSON.parse(JSON.stringify(config)) as LocationVisualMapConfig;
    visualMap.value = cloned;
    const nowIso = new Date().toISOString();
    draftSavedAt.value = nowIso;
    hasDraft.value = true;
    try {
      const payload: StoredDraftPayload = {
        baseVersion: bundledConfig.version,
        savedAt: nowIso,
        config: cloned
      };
      localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // localStorage 配額不足時至少保留記憶體狀態
    }
  }

  function clearDraft() {
    hasDraft.value = false;
    draftSavedAt.value = '';
    visualMap.value = JSON.parse(JSON.stringify(bundledConfig)) as LocationVisualMapConfig;
    try {
      localStorage.removeItem(DRAFT_STORAGE_KEY);
    } catch {}
  }

  function getBundledCopy(): LocationVisualMapConfig {
    return JSON.parse(JSON.stringify(bundledConfig)) as LocationVisualMapConfig;
  }

  return {
    visualMap,
    hasDraft,
    draftSavedAt,
    bundledVersion,
    saveDraft,
    clearDraft,
    getBundledCopy
  };
});
