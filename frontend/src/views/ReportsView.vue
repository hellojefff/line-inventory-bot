<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue';
import { useRouter } from 'vue-router';
import { callGasApi, ApiClientError } from '@/api/client';
import { useAuthStore, getRoleLabel } from '@/stores/auth';
import { useStocktakeStore } from '@/stores/stocktake';
import { useLocationTreeStore } from '@/stores/locationTree';
import type {
  ReportCellDetail,
  ReportSummaryResponseData,
  ReportUncountedCell
} from '@/types/api';

const router = useRouter();
const authStore = useAuthStore();
const stocktakeStore = useStocktakeStore();
const treeStore = useLocationTreeStore();

const loading = ref(false);
const refreshing = ref(false);
const errorMsg = ref('');
const report = ref<ReportSummaryResponseData | null>(null);
const selectedSiteCode = ref('ALL');
const expandedZones = ref<Record<string, boolean>>({});
const detailStatusFilter = ref<'ALL' | 'COUNTED' | 'UNCOUNTED'>('ALL');
const detailKeyword = ref('');

const canSwitchSite = computed(() => authStore.canSwitchSite && (report.value?.canSwitchSite ?? true));
const canExportCsv = computed(() => authStore.canExportCsv && Boolean(report.value?.canExport));
const showDetailsSection = computed(
  () => authStore.isManagerOrAdmin && Boolean(report.value?.canExport)
);

const generatedAtLabel = computed(() => {
  const iso = report.value?.generatedAt;
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return iso;
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}/${dd} ${hh}:${mi}`;
});

const filteredDetails = computed<ReportCellDetail[]>(() => {
  const all = report.value?.details || [];
  const kw = detailKeyword.value.trim().toLowerCase();
  return all.filter((row) => {
    if (detailStatusFilter.value === 'COUNTED' && row.status !== 'COUNTED') return false;
    if (detailStatusFilter.value === 'UNCOUNTED' && row.status !== 'UNCOUNTED') return false;
    if (!kw) return true;
    return (
      row.cellCode.toLowerCase().includes(kw) ||
      row.shortCode.toLowerCase().includes(kw) ||
      row.cellName.toLowerCase().includes(kw) ||
      row.spaceName.toLowerCase().includes(kw) ||
      row.zoneName.toLowerCase().includes(kw) ||
      row.lastCountedBy.toLowerCase().includes(kw) ||
      row.itemsSummary.toLowerCase().includes(kw)
    );
  });
});

async function fetchReport(forceRefresh = false) {
  if (forceRefresh) {
    refreshing.value = true;
  } else {
    loading.value = true;
  }
  errorMsg.value = '';
  try {
    const payload: Record<string, unknown> = {
      forceRefresh
    };
    if (authStore.canSwitchSite && selectedSiteCode.value && selectedSiteCode.value !== 'ALL') {
      payload.siteCode = selectedSiteCode.value;
    }
    const res = await callGasApi<ReportSummaryResponseData>('report.summary', payload);
    report.value = res.data;
    if (!res.data.canSwitchSite) {
      selectedSiteCode.value = res.data.selectedSite || 'ALL';
    }
  } catch (err) {
    errorMsg.value =
      err instanceof ApiClientError
        ? err.message
        : '載入盤點統計報表失敗，請確認網路連線後重試。';
  } finally {
    loading.value = false;
    refreshing.value = false;
  }
}

function toggleZone(zoneId: string) {
  expandedZones.value[zoneId] = !expandedZones.value[zoneId];
}

function handleSiteChange() {
  expandedZones.value = {};
  void fetchReport(false);
}

function goStocktakeCell(item: ReportUncountedCell | ReportCellDetail) {
  const localCell = treeStore.findCell(item.cellCode);
  if (localCell) {
    stocktakeStore.setLocation(localCell);
  }
  void router.push({ path: '/stocktake', query: { cell: item.cellCode } });
}

function goVisualZoneCell(item: ReportUncountedCell | ReportCellDetail) {
  const localCell = treeStore.findCell(item.cellCode);
  if (localCell) {
    stocktakeStore.setLocation(localCell);
  }
  void router.push({ path: '/locations', query: { cell: item.cellCode } });
}

function csvEscape(val: unknown): string {
  const str = val === null || val === undefined ? '' : String(val);
  const escaped = str.replace(/"/g, '""');
  return `"${escaped}"`;
}

function exportCsv() {
  if (!canExportCsv.value || !report.value) return;
  const rows = report.value.details || [];
  const headers = [
    '據點',
    '樓層',
    '空間代碼',
    '空間名稱',
    '區域代碼',
    '區域名稱',
    '櫃位名稱',
    '格位全碼',
    '短碼',
    '層格名稱',
    '盤點狀態',
    '最後盤點時間',
    '盤點人',
    '品項數',
    '物資總數',
    '物資明細摘要'
  ];

  const lines: string[] = [headers.map(csvEscape).join(',')];
  rows.forEach((r) => {
    lines.push(
      [
        r.siteName,
        r.floorName,
        r.locId,
        r.spaceName,
        r.zoneId,
        r.zoneName,
        r.boxName,
        r.cellCode,
        r.shortCode,
        r.cellName,
        r.status === 'COUNTED' ? '已盤' : '未盤',
        r.lastCountedAt,
        r.lastCountedBy,
        r.skuCount,
        r.totalQty,
        r.itemsSummary
      ]
        .map(csvEscape)
        .join(',')
    );
  });

  // 加上 UTF-8 BOM (\uFEFF)，確保 Excel 開啟中文不亂碼
  const bomContent = '\uFEFF' + lines.join('\r\n');
  const blob = new Blob([bomContent], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const now = new Date();
  const ymd = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(
    now.getDate()
  ).padStart(2, '0')}`;

  const link = document.createElement('a');
  link.href = url;
  link.download = `juefeng-inventory-report-${ymd}.csv`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

onMounted(() => {
  void fetchReport(false);
});

watch(
  () => `${authStore.user?.userId || ''}|${authStore.role}`,
  (nextKey, prevKey) => {
    if (prevKey && nextKey !== prevKey) {
      selectedSiteCode.value = 'ALL';
      expandedZones.value = {};
      void fetchReport(false);
    }
  }
);
</script>

<template>
  <div class="reports-page">
    <!-- 頂部工具列卡片 -->
    <section class="card">
      <div class="header-row">
        <div>
          <h1 class="page-title mb-2">
            {{ authStore.isManagerOrAdmin ? '📊 盤點進度統計報表' : '📊 本據點盤點進度' }}
          </h1>
          <div class="meta-line">
            <span>目前身分：<strong>{{ authStore.user?.name || '志工' }}</strong>（{{ getRoleLabel(authStore.role) }}）</span>
            <span v-if="generatedAtLabel">
              ｜ 更新：{{ generatedAtLabel }}
              <span v-if="report?.cached" class="cache-tag">快取</span>
            </span>
          </div>
        </div>
      </div>

      <div class="toolbar-row">
        <div class="site-control">
          <label class="site-label" for="reportSiteSelect">據點：</label>
          <select
            v-if="canSwitchSite"
            id="reportSiteSelect"
            v-model="selectedSiteCode"
            class="select site-select"
            :disabled="loading || refreshing"
            @change="handleSiteChange"
          >
            <option value="ALL">全部據點</option>
            <option
              v-for="s in report?.availableSites || []"
              :key="s.siteCode"
              :value="s.siteCode"
            >
              {{ s.siteName }}（{{ s.siteCode }}）
            </option>
          </select>
          <div v-else class="locked-site">
            📍 {{ authStore.user?.siteName || report?.selectedSite || '本據點' }}（僅限本據點）
          </div>
        </div>

        <div class="toolbar-actions">
          <button
            type="button"
            class="btn btn-outline-green"
            :disabled="loading || refreshing"
            @click="fetchReport(true)"
          >
            {{ refreshing ? '計算中...' : '🔄 重新計算' }}
          </button>

          <button
            v-if="canExportCsv"
            type="button"
            class="btn btn-primary"
            :disabled="loading || refreshing || !report?.details?.length"
            @click="exportCsv"
          >
            📥 匯出 CSV
          </button>
        </div>
      </div>
    </section>

    <div v-if="errorMsg" class="alert alert-error">
      {{ errorMsg }}
      <button
        type="button"
        class="btn btn-outline retry-btn"
        @click="fetchReport(false)"
      >
        重試
      </button>
    </div>

    <section v-if="loading && !report" class="card">
      <div class="alert alert-info mb-0">⏳ 正在彙整各區盤點進度，請稍候...</div>
    </section>

    <template v-else-if="report">
      <!-- 頂部 3 張 KPI 摘要卡 -->
      <section class="kpi-grid">
        <div class="kpi-card kpi-primary">
          <div class="kpi-label">總完成率</div>
          <div class="kpi-value">{{ report.kpi.completionRate }}<span class="kpi-unit">%</span></div>
          <div class="progress-track">
            <div
              class="progress-fill"
              :style="{ width: `${Math.min(100, report.kpi.completionRate)}%` }"
            />
          </div>
        </div>

        <div class="kpi-card">
          <div class="kpi-label">已盤 / 總格數</div>
          <div class="kpi-value">
            {{ report.kpi.countedCells }} <span class="kpi-unit">/ {{ report.kpi.totalCells }}</span>
          </div>
          <div class="kpi-sub">
            {{ report.kpi.lastCountedAt ? `最後盤點：${report.kpi.lastCountedAt}` : '尚無盤點紀錄' }}
          </div>
        </div>

        <div class="kpi-card kpi-warn">
          <div class="kpi-label">待盤格數</div>
          <div class="kpi-value">{{ report.kpi.uncountedCells }} <span class="kpi-unit">格</span></div>
          <div class="kpi-sub">
            {{ report.kpi.uncountedCells === 0 ? '🎉 全部格位已盤完' : '點擊下方區域可看未盤清單' }}
          </div>
        </div>
      </section>

      <!-- 空間與區域進度清單 -->
      <section class="card">
        <h2 class="section-title">📍 各空間與區域盤點進度</h2>

        <div v-if="report.sites.length === 0" class="alert alert-warn mb-0">
          目前篩選條件下尚無已建檔的儲位層格資料。
        </div>

        <div v-for="site in report.sites" :key="site.siteCode" class="site-block">
          <div v-if="report.sites.length > 1" class="site-heading">
            <span>🏛️ {{ site.siteName }}</span>
            <span class="site-heading-stat">
              {{ site.countedCells }}/{{ site.totalCells }}（{{ site.completionRate }}%）
            </span>
          </div>

          <div v-for="sp in site.spaces" :key="sp.locId" class="space-card">
            <div class="space-header">
              <div>
                <div class="space-title">
                  {{ sp.spaceName }}
                  <span class="mono space-code">{{ sp.locId }}</span>
                </div>
                <div class="space-meta">
                  {{ sp.floorName || '未分樓層' }}
                  <span v-if="sp.lastCountedAt">｜ 最後盤點：{{ sp.lastCountedAt }}</span>
                </div>
              </div>
              <div class="space-stat">
                <div class="rate-big">{{ sp.completionRate }}%</div>
                <div class="rate-sub">{{ sp.countedCells }} / {{ sp.totalCells }} 格</div>
              </div>
            </div>

            <div class="progress-track progress-lg">
              <div
                class="progress-fill"
                :style="{ width: `${Math.min(100, sp.completionRate)}%` }"
              />
            </div>

            <div class="zone-list">
              <div v-for="zn in sp.zones" :key="zn.zoneId" class="zone-item">
                <button
                  type="button"
                  class="zone-toggle"
                  :aria-expanded="Boolean(expandedZones[zn.zoneId])"
                  @click="toggleZone(zn.zoneId)"
                >
                  <div class="zone-left">
                    <div class="zone-title-line">
                      <span class="zone-name">{{ zn.zoneName }}</span>
                      <span class="mono zone-id">{{ zn.zoneId }}</span>
                    </div>
                    <div class="progress-track progress-sm">
                      <div
                        class="progress-fill"
                        :style="{ width: `${Math.min(100, zn.completionRate)}%` }"
                      />
                    </div>
                  </div>

                  <div class="zone-right">
                    <div class="zone-rate">{{ zn.completionRate }}%</div>
                    <div class="zone-count">
                      已盤 {{ zn.countedCells }} / {{ zn.totalCells }}
                    </div>
                    <div class="zone-chevron">
                      {{
                        zn.uncountedCells === 0
                          ? '✅ 完工'
                          : expandedZones[zn.zoneId]
                            ? `▲ 收合未盤（${zn.uncountedCells}）`
                            : `▼ 未盤清單（${zn.uncountedCells}）`
                      }}
                    </div>
                  </div>
                </button>

                <!-- 未盤格位清單 -->
                <div v-if="expandedZones[zn.zoneId]" class="uncounted-panel">
                  <div v-if="zn.uncountedList.length === 0" class="all-done-msg">
                    🎉 本區域已全部盤點完成！
                  </div>
                  <div v-else class="uncounted-grid">
                    <div
                      v-for="cell in zn.uncountedList"
                      :key="cell.cellCode"
                      class="uncounted-card"
                    >
                      <button
                        type="button"
                        class="uncounted-main-btn"
                        @click="goStocktakeCell(cell)"
                      >
                        <div class="cell-code-line">
                          <span class="badge badge-warn mono">{{ cell.shortCode }}</span>
                          <span class="cell-box">{{ cell.boxName }}</span>
                        </div>
                        <div class="cell-name">{{ cell.cellName }}</div>
                        <div v-if="cell.defaultItem" class="cell-default">
                          預設：{{ cell.defaultItem }}
                        </div>
                        <div class="cell-cta">📸 點擊直接開盤 ›</div>
                      </button>

                      <button
                        type="button"
                        class="btn btn-outline cell-map-btn"
                        @click="goVisualZoneCell(cell)"
                      >
                        🗺️ 看圖
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <!-- 完整明細檢視（僅 manager / admin 可見） -->
      <section v-if="showDetailsSection" class="card">
        <div class="detail-header">
          <h2 class="section-title mb-0">📋 完整格位盤點明細（{{ filteredDetails.length }} 筆）</h2>
          <div class="detail-filters">
            <div class="filter-pills">
              <button
                type="button"
                class="pill-btn"
                :class="{ active: detailStatusFilter === 'ALL' }"
                @click="detailStatusFilter = 'ALL'"
              >
                全部
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ active: detailStatusFilter === 'COUNTED' }"
                @click="detailStatusFilter = 'COUNTED'"
              >
                已盤
              </button>
              <button
                type="button"
                class="pill-btn"
                :class="{ active: detailStatusFilter === 'UNCOUNTED' }"
                @click="detailStatusFilter = 'UNCOUNTED'"
              >
                待盤
              </button>
            </div>

            <input
              v-model="detailKeyword"
              type="text"
              class="input detail-search"
              placeholder="🔍 搜尋代碼、空間、人名或書名..."
            />
          </div>
        </div>

        <div v-if="filteredDetails.length === 0" class="alert alert-warn mb-0">
          無符合篩選條件的明細資料。
        </div>

        <template v-else>
          <!-- 電腦／平板（>= 768px）：多欄明細表格 -->
          <div class="desktop-table-wrap">
            <table class="detail-table">
              <thead>
                <tr>
                  <th>格位代碼</th>
                  <th>據點／空間／區域</th>
                  <th>層格名稱</th>
                  <th>狀態</th>
                  <th>最後盤點時間</th>
                  <th>盤點人</th>
                  <th class="text-right">數量（項數）</th>
                  <th>物資摘要</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in filteredDetails" :key="row.cellCode">
                  <td class="mono cell-nowrap">
                    <div class="tbl-short">{{ row.shortCode }}</div>
                    <div class="tbl-full">{{ row.cellCode }}</div>
                  </td>
                  <td>
                    <div class="tbl-space">{{ row.siteName }} · {{ row.spaceName }}</div>
                    <div class="tbl-zone">{{ row.zoneName }}</div>
                  </td>
                  <td>{{ row.cellName }}</td>
                  <td class="cell-nowrap">
                    <span
                      class="badge"
                      :class="row.status === 'COUNTED' ? 'badge-green' : 'badge-warn'"
                    >
                      {{ row.status === 'COUNTED' ? '已盤' : '待盤' }}
                    </span>
                  </td>
                  <td class="mono cell-nowrap">{{ row.lastCountedAt || '—' }}</td>
                  <td class="cell-nowrap">{{ row.lastCountedBy || '—' }}</td>
                  <td class="text-right cell-nowrap">
                    <strong>{{ row.totalQty }}</strong>
                    <span class="tbl-sku">（{{ row.skuCount }}）</span>
                  </td>
                  <td class="tbl-summary">{{ row.itemsSummary || '—' }}</td>
                  <td class="cell-nowrap">
                    <button
                      type="button"
                      class="tbl-action-btn"
                      @click="goStocktakeCell(row)"
                    >
                      盤點
                    </button>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <!-- 手機（< 768px）：單筆卡片清單，免左右滑動 -->
          <div class="mobile-detail-list">
            <div v-for="row in filteredDetails" :key="`m-${row.cellCode}`" class="detail-card">
              <div class="dc-top">
                <div>
                  <span class="badge mono" :class="row.status === 'COUNTED' ? 'badge-green' : 'badge-warn'">
                    {{ row.shortCode }} · {{ row.status === 'COUNTED' ? '已盤' : '待盤' }}
                  </span>
                </div>
                <button
                  type="button"
                  class="tbl-action-btn"
                  @click="goStocktakeCell(row)"
                >
                  前往盤點
                </button>
              </div>
              <div class="dc-title">{{ row.cellName }}</div>
              <div class="dc-sub">
                {{ row.siteName }} ＞ {{ row.spaceName }} ＞ {{ row.zoneName }}
              </div>
              <div class="dc-code mono">{{ row.cellCode }}</div>
              <div class="dc-stats">
                <span>時間：{{ row.lastCountedAt || '—' }}</span>
                <span>人員：{{ row.lastCountedBy || '—' }}</span>
                <span>數量：<strong>{{ row.totalQty }}</strong>（{{ row.skuCount }} 項）</span>
              </div>
              <div v-if="row.itemsSummary" class="dc-items">
                {{ row.itemsSummary }}
              </div>
            </div>
          </div>
        </template>
      </section>
    </template>
  </div>
</template>

<style scoped>
.reports-page {
  width: 100%;
}

.mb-0 {
  margin-bottom: 0;
}

.mb-2 {
  margin-bottom: 4px;
}

.header-row {
  margin-bottom: 12px;
}

.meta-line {
  font-size: 15px;
  color: var(--text-muted);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.cache-tag {
  display: inline-block;
  padding: 1px 6px;
  border-radius: 999px;
  background: #e2e8f0;
  color: #334155;
  font-size: 12px;
  font-weight: 700;
  margin-left: 4px;
}

.toolbar-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

@media (min-width: 768px) {
  .toolbar-row {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}

.site-control {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
}

.site-label {
  font-size: 16px;
  font-weight: 700;
  white-space: nowrap;
}

.site-select {
  max-width: 300px;
  font-size: 16px;
}

.locked-site {
  min-height: 48px;
  display: inline-flex;
  align-items: center;
  padding: 8px 14px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--primary-border);
  background: var(--primary-soft);
  color: var(--primary);
  font-weight: 700;
}

.toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
}

.retry-btn {
  margin-left: 10px;
  min-height: 40px;
  padding: 4px 12px;
}

/* KPI 摘要卡 */
.kpi-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 12px;
  margin-bottom: 14px;
}

@media (min-width: 640px) {
  .kpi-grid {
    grid-template-columns: repeat(3, 1fr);
  }
}

.kpi-card {
  background: var(--surface);
  border: 1.5px solid #e2e8f0;
  border-radius: var(--radius);
  padding: 16px;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.05);
}

.kpi-primary {
  border-color: var(--primary-border);
  background: var(--primary-soft);
}

.kpi-warn {
  border-color: var(--warn-border);
  background: var(--warn-soft);
}

.kpi-label {
  font-size: 15px;
  font-weight: 700;
  color: var(--text-muted);
}

.kpi-value {
  font-size: 32px;
  font-weight: 900;
  color: var(--primary);
  line-height: 1.25;
  margin: 4px 0 8px;
}

.kpi-warn .kpi-value {
  color: var(--warn);
}

.kpi-unit {
  font-size: 18px;
  font-weight: 700;
  color: var(--text-muted);
}

.kpi-sub {
  font-size: 14px;
  color: var(--text-muted);
  font-weight: 600;
}

.progress-track {
  width: 100%;
  height: 10px;
  border-radius: 999px;
  background: #e2e8f0;
  overflow: hidden;
}

.progress-track.progress-lg {
  height: 12px;
  margin: 10px 0 12px;
}

.progress-track.progress-sm {
  height: 8px;
  margin-top: 6px;
}

.progress-fill {
  height: 100%;
  background: linear-gradient(90deg, #16a34a, #166534);
  border-radius: 999px;
  transition: width 0.25s ease;
}

/* 空間 / 區域進度 */
.site-block + .site-block {
  margin-top: 18px;
}

.site-heading {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  background: var(--primary);
  color: #ffffff;
  border-radius: var(--radius-sm);
  font-size: 17px;
  font-weight: 800;
  margin-bottom: 10px;
}

.site-heading-stat {
  font-size: 15px;
}

.space-card {
  border: 1.5px solid #cbd5e1;
  border-radius: var(--radius-sm);
  padding: 14px;
  margin-bottom: 12px;
  background: var(--surface-subtle);
}

.space-header {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 10px;
}

.space-title {
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.space-code {
  font-size: 13px;
  color: var(--primary);
  background: #dcfce7;
  padding: 2px 6px;
  border-radius: 6px;
}

.space-meta {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.space-stat {
  text-align: right;
  flex-shrink: 0;
}

.rate-big {
  font-size: 22px;
  font-weight: 900;
  color: var(--primary);
  line-height: 1.1;
}

.rate-sub {
  font-size: 13px;
  color: var(--text-muted);
  font-weight: 700;
}

.zone-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.zone-item {
  border: 1.5px solid #cbd5e1;
  border-radius: 10px;
  background: var(--surface);
  overflow: hidden;
}

.zone-toggle {
  width: 100%;
  min-height: 64px;
  padding: 12px 14px;
  border: none;
  background: transparent;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  text-align: left;
}

.zone-toggle:hover,
.zone-toggle:focus-visible {
  background: var(--primary-soft);
}

.zone-left {
  flex: 1;
  min-width: 0;
}

.zone-title-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.zone-name {
  font-size: 17px;
  font-weight: 800;
  color: var(--text);
}

.zone-id {
  font-size: 13px;
  color: var(--text-muted);
}

.zone-right {
  flex-shrink: 0;
  text-align: right;
}

.zone-rate {
  font-size: 18px;
  font-weight: 800;
  color: var(--primary);
  line-height: 1.2;
}

.zone-count {
  font-size: 13px;
  color: var(--text-muted);
}

.zone-chevron {
  font-size: 13px;
  font-weight: 700;
  color: var(--primary);
  margin-top: 2px;
}

.uncounted-panel {
  border-top: 1.5px solid #e2e8f0;
  background: #f8fafc;
  padding: 12px;
}

.all-done-msg {
  font-size: 16px;
  font-weight: 700;
  color: var(--primary);
  text-align: center;
  padding: 8px;
}

.uncounted-grid {
  display: grid;
  grid-template-columns: 1fr;
  gap: 10px;
}

@media (min-width: 640px) {
  .uncounted-grid {
    grid-template-columns: repeat(2, 1fr);
  }
}

.uncounted-card {
  display: flex;
  align-items: stretch;
  gap: 8px;
  background: var(--surface);
  border: 1.5px solid #fcd34d;
  border-radius: 10px;
  padding: 8px;
}

.uncounted-main-btn {
  flex: 1;
  min-width: 0;
  border: none;
  background: transparent;
  text-align: left;
  cursor: pointer;
  padding: 4px;
}

.cell-code-line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}

.cell-box {
  font-size: 13px;
  color: var(--text-muted);
  font-weight: 600;
}

.cell-name {
  font-size: 16px;
  font-weight: 800;
  color: var(--text);
  margin-top: 4px;
}

.cell-default {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.cell-cta {
  font-size: 14px;
  font-weight: 800;
  color: var(--primary);
  margin-top: 4px;
}

.cell-map-btn {
  flex-shrink: 0;
  padding: 6px 10px;
  font-size: 14px;
  white-space: nowrap;
}

/* 明細區 */
.detail-header {
  display: flex;
  flex-direction: column;
  gap: 10px;
  margin-bottom: 14px;
}

.detail-filters {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

@media (min-width: 768px) {
  .detail-filters {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
}

.filter-pills {
  display: flex;
  gap: 8px;
}

.pill-btn {
  min-height: 44px;
  padding: 6px 14px;
  border-radius: 999px;
  border: 1.5px solid var(--border);
  background: var(--surface);
  color: var(--text);
  font-size: 15px;
  font-weight: 700;
  cursor: pointer;
}

.pill-btn.active {
  background: var(--primary);
  border-color: var(--primary);
  color: #ffffff;
}

.detail-search {
  font-size: 16px;
}

@media (min-width: 768px) {
  .detail-search {
    max-width: 340px;
  }
}

/* 桌機表格 (>= 768px) */
.desktop-table-wrap {
  display: none;
  overflow-x: auto;
  border: 1px solid #cbd5e1;
  border-radius: var(--radius-sm);
}

.detail-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}

.detail-table th,
.detail-table td {
  padding: 10px 10px;
  border-bottom: 1px solid #e2e8f0;
  text-align: left;
  vertical-align: top;
}

.detail-table th {
  background: #f1f5f9;
  font-weight: 800;
  color: var(--text);
  white-space: nowrap;
}

.detail-table tr:last-child td {
  border-bottom: none;
}

.cell-nowrap {
  white-space: nowrap;
}

.text-right {
  text-align: right !important;
}

.tbl-short {
  font-weight: 800;
  color: var(--primary);
}

.tbl-full {
  font-size: 12px;
  color: var(--text-muted);
}

.tbl-space {
  font-weight: 700;
}

.tbl-zone {
  font-size: 13px;
  color: var(--text-muted);
}

.tbl-sku {
  color: var(--text-muted);
  font-size: 13px;
}

.tbl-summary {
  max-width: 240px;
  word-break: break-word;
}

.tbl-action-btn {
  min-height: 36px;
  padding: 4px 12px;
  border-radius: 8px;
  border: 1.5px solid var(--primary-bright);
  background: var(--primary-soft);
  color: var(--primary);
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}

/* 手機卡片 (< 768px) */
.mobile-detail-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.detail-card {
  border: 1.5px solid #cbd5e1;
  border-radius: var(--radius-sm);
  padding: 12px;
  background: var(--surface);
}

.dc-top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 8px;
  margin-bottom: 6px;
}

.dc-title {
  font-size: 17px;
  font-weight: 800;
  color: var(--text);
}

.dc-sub {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.dc-code {
  font-size: 13px;
  color: #64748b;
  margin-top: 2px;
}

.dc-stats {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px dashed #cbd5e1;
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  font-size: 14px;
  color: var(--text);
}

.dc-items {
  margin-top: 6px;
  font-size: 14px;
  color: var(--primary);
  background: var(--primary-soft);
  padding: 6px 10px;
  border-radius: 8px;
}

@media (min-width: 768px) {
  .desktop-table-wrap {
    display: block;
  }
  .mobile-detail-list {
    display: none;
  }
}
</style>
