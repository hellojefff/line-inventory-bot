import { defineStore } from 'pinia';
import { ref, computed } from 'vue';
import { callGasApi, ApiClientError } from '@/api/client';
import builtInSnapshot from '@/assets/location-tree.snapshot.json';
import type {
  LocationInfo,
  LocationTreeSnapshot,
  SnapshotBoxItem,
  SnapshotShelfItem,
  SnapshotSpaceItem,
  SnapshotZoneItem
} from '@/types/api';

const CACHE_KEY = 'jf_location_tree_v1';

function isValidSnapshot(obj: unknown): obj is LocationTreeSnapshot {
  if (!obj || typeof obj !== 'object') return false;
  const s = obj as Partial<LocationTreeSnapshot>;
  return (
    Array.isArray(s.sites) &&
    typeof s.floorsBySite === 'object' &&
    s.floorsBySite !== null &&
    typeof s.spacesBySiteFloor === 'object' &&
    s.spacesBySiteFloor !== null &&
    Array.isArray(s.cells)
  );
}

function loadInitialSnapshot(): { data: LocationTreeSnapshot; source: 'cache' | 'builtin' } {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (isValidSnapshot(parsed)) {
        return { data: parsed, source: 'cache' };
      }
    }
  } catch {
    // 快取損毀時安全退回內建快照
  }
  return {
    data: builtInSnapshot as unknown as LocationTreeSnapshot,
    source: 'builtin'
  };
}

function formatMonthDayTime(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso.slice(5, 16).replace('T', ' ');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
}

/**
 * 三層讀取策略：localStorage 快取優先 → 打包內建快照秒開 → 手動點擊「同步儲位」更新
 * 嚴格遵守決策邊界：僅使用 localStorage，絕不使用 IndexedDB。
 */
export const useLocationTreeStore = defineStore('locationTree', () => {
  const initial = loadInitialSnapshot();
  const snapshot = ref<LocationTreeSnapshot>(initial.data);
  const source = ref<'cache' | 'builtin'>(initial.source);
  const syncing = ref(false);
  const syncError = ref('');

  const lastSyncedLabel = computed(() => {
    const ts = formatMonthDayTime(snapshot.value.syncedAt);
    if (!ts) return '內建快照';
    return source.value === 'builtin' ? `${ts}（內建）` : ts;
  });

  async function syncFromServer(): Promise<boolean> {
    syncing.value = true;
    syncError.value = '';
    try {
      const res = await callGasApi<LocationTreeSnapshot>('loc.tree', { level: 'all' });
      if (!isValidSnapshot(res.data)) {
        throw new Error('伺服器回傳的儲位快照格式異常');
      }
      snapshot.value = res.data;
      source.value = 'cache';
      try {
        localStorage.setItem(CACHE_KEY, JSON.stringify(res.data));
      } catch {
        // 若瀏覽器配額不足，至少更新記憶體中的狀態
      }
      return true;
    } catch (err) {
      syncError.value =
        err instanceof ApiClientError
          ? err.message
          : '同步儲位失敗，已保留目前本地資料，請稍後再試。';
      return false;
    } finally {
      syncing.value = false;
    }
  }

  function getSites(): string[] {
    return snapshot.value.sites || [];
  }

  function getFloors(siteName: string): string[] {
    return snapshot.value.floorsBySite?.[siteName] || [];
  }

  function getSpaces(siteName: string, floorName: string): SnapshotSpaceItem[] {
    return snapshot.value.spacesBySiteFloor?.[`${siteName}||${floorName}`] || [];
  }

  function getZones(locId: string): SnapshotZoneItem[] {
    return snapshot.value.zonesByLoc?.[locId] || [];
  }

  function getBoxes(zoneId: string): SnapshotBoxItem[] {
    return snapshot.value.boxesByZone?.[zoneId] || [];
  }

  function getShelves(zoneId: string, boxId: string): SnapshotShelfItem[] {
    return snapshot.value.shelvesByZoneBox?.[`${zoneId}||${boxId.toUpperCase()}`] || [];
  }

  function getZoneCells(zoneId: string): LocationInfo[] {
    return (snapshot.value.cells || []).filter((c) => c.zoneId === zoneId);
  }

  function getSpaceCells(locId: string): LocationInfo[] {
    return (snapshot.value.cells || []).filter((c) => c.locId === locId);
  }

  function findCell(cellCode: string): LocationInfo | undefined {
    const upper = cellCode.trim().toUpperCase();
    return (snapshot.value.cells || []).find((c) => c.cellCode.toUpperCase() === upper);
  }

  return {
    snapshot,
    source,
    syncing,
    syncError,
    lastSyncedLabel,
    syncFromServer,
    getSites,
    getFloors,
    getSpaces,
    getZones,
    getBoxes,
    getShelves,
    getZoneCells,
    getSpaceCells,
    findCell
  };
});
