<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { callGasApi, ApiClientError, generateUuid } from '@/api/client';
import { compressImageToBase64 } from '@/utils/image';
import { useStocktakeStore, type StocktakeLogCard } from '@/stores/stocktake';
import type {
  AiStocktakeItem,
  BatchSubmitItemPayload,
  BatchSubmitResponseData,
  CorrectResponseData,
  SkuCandidate,
  UpdateCipResponseData,
  UpdateCoverResponseData,
  VoidResponseData
} from '@/types/api';
import BookThumb from '@/components/BookThumb.vue';
import ConfirmModal from '@/components/ConfirmModal.vue';
import SkuSearchModal from '@/components/SkuSearchModal.vue';

interface StocktakeCardItem {
  localKey: string;
  checked: boolean;
  rawName: string;
  rawAuthor: string;
  candidates: SkuCandidate[];
  selectedSkuId: string;
  displayName: string;
  displayAuthor: string;
  imageUrl: string;
  hasCover: boolean;
  hasInner: boolean;
  qty: number;
  newCoverUrl: string;
  newInnerUrl: string;
  publisher: string;
  edition: string;
  price: string;
  barcode: string;
  uploadingCover: boolean;
  uploadingCip: boolean;
}

const route = useRoute();
const router = useRouter();
const stocktakeStore = useStocktakeStore();

// 格位解析狀態
const cellLoading = ref(false);
const cellError = ref('');

// 主拍照與 AI 辨識狀態
const mainCameraInput = ref<HTMLInputElement | null>(null);
const coverCameraInput = ref<HTMLInputElement | null>(null);
const cipCameraInput = ref<HTMLInputElement | null>(null);

const previewUrl = ref('');
const analyzing = ref(false);
const statusType = ref<'info' | 'success' | 'warn' | 'error' | ''>('');
const statusMsg = ref('');
const completedOnce = ref(false);

// 盤點卡片清單與批次冪等 ID
const items = ref<StocktakeCardItem[]>([]);
const submitting = ref(false);
const submitError = ref('');
const pendingBatchRequestId = ref<string | null>(null);

// 單卡補圖 / 搜尋目標
const activeCardIndex = ref<number | null>(null);
const searchModalOpen = ref(false);
const searchModalMode = ref<'replace' | 'add'>('replace');
const searchInitialKeyword = ref('');

// 更正 / 軟作廢彈窗狀態
const correctTarget = ref<StocktakeLogCard | null>(null);
const correctQty = ref('0');
const correctName = ref('');
const correctLoading = ref(false);
const correctError = ref('');
const pendingCorrectRequestId = ref<string | null>(null);

const voidTarget = ref<StocktakeLogCard | null>(null);
const voidLoading = ref(false);
const voidError = ref('');
const pendingVoidRequestId = ref<string | null>(null);

const activeCellCode = computed(() => {
  const qCell = typeof route.query.cell === 'string' ? route.query.cell.trim() : '';
  return qCell || stocktakeStore.currentLocation?.cellCode || '';
});

const checkedValidCount = computed(
  () => items.value.filter((it) => it.checked && Boolean(it.selectedSkuId)).length
);

const currentBatchForCell = computed(() => {
  if (!stocktakeStore.lastBatch) return null;
  if (
    activeCellCode.value &&
    stocktakeStore.lastBatch.cellCode !== activeCellCode.value
  ) {
    return null;
  }
  return stocktakeStore.lastBatch;
});

function setStatus(type: 'info' | 'success' | 'warn' | 'error' | '', msg: string) {
  statusType.value = type;
  statusMsg.value = msg;
}

function resetPendingBatchId() {
  pendingBatchRequestId.value = null;
}

function backToZonePicker() {
  const cell = activeCellCode.value;
  if (cell) {
    router.push({ path: '/locations', query: { cell } });
  } else {
    router.push('/locations');
  }
}

async function resolveCurrentCell() {
  const qCell = typeof route.query.cell === 'string' ? route.query.cell.trim() : '';
  if (!qCell) {
    if (!stocktakeStore.currentLocation) {
      cellError.value = '尚未指定盤點格位，請先掃描層架 QR Code 或手動選擇格位。';
    } else {
      cellError.value = '';
    }
    return;
  }
  if (
    stocktakeStore.currentLocation &&
    stocktakeStore.currentLocation.cellCode.toUpperCase() === qCell.toUpperCase()
  ) {
    cellError.value = '';
    return;
  }
  cellLoading.value = true;
  cellError.value = '';
  try {
    await stocktakeStore.resolveCell(qCell);
  } catch (err) {
    cellError.value =
      err instanceof ApiClientError ? err.message : '定位格位失敗，請確認網路後重試。';
  } finally {
    cellLoading.value = false;
  }
}

watch(
  () => route.query.cell,
  () => {
    void resolveCurrentCell();
  },
  { immediate: true }
);

function createCardFromAi(raw: AiStocktakeItem): StocktakeCardItem {
  const first = raw.candidates && raw.candidates.length > 0 ? raw.candidates[0] : null;
  return {
    localKey: generateUuid(),
    checked: true,
    rawName: raw.rawName,
    rawAuthor: raw.rawAuthor,
    candidates: raw.candidates || [],
    selectedSkuId: first ? first.skuId : '',
    displayName: first ? first.itemName : raw.rawName || '未辨識出書名',
    displayAuthor: first ? first.author || raw.rawAuthor : raw.rawAuthor,
    imageUrl: first ? first.imageUrl : '',
    hasCover: first ? first.hasCover : false,
    hasInner: first ? first.hasInner : false,
    qty: 1,
    newCoverUrl: '',
    newInnerUrl: '',
    publisher: first ? first.publisher : '',
    edition: first ? first.edition : '',
    price: first ? first.price : '',
    barcode: first ? first.barcode : raw.rawBarcode,
    uploadingCover: false,
    uploadingCip: false
  };
}

function createCardFromSku(cand: SkuCandidate): StocktakeCardItem {
  return {
    localKey: generateUuid(),
    checked: true,
    rawName: cand.itemName,
    rawAuthor: cand.author,
    candidates: [cand],
    selectedSkuId: cand.skuId,
    displayName: cand.itemName,
    displayAuthor: cand.author,
    imageUrl: cand.imageUrl,
    hasCover: cand.hasCover,
    hasInner: cand.hasInner,
    qty: 1,
    newCoverUrl: '',
    newInnerUrl: '',
    publisher: cand.publisher,
    edition: cand.edition,
    price: cand.price,
    barcode: cand.barcode,
    uploadingCover: false,
    uploadingCip: false
  };
}

async function onMainPhotoSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;

  analyzing.value = true;
  submitError.value = '';
  completedOnce.value = false;
  resetPendingBatchId();
  setStatus('info', '⏳ 正在壓縮照片並交由 Gemini AI 辨識架上物資，請稍候...');

  try {
    const compressed = await compressImageToBase64(file);
    previewUrl.value = compressed.previewUrl;

    const res = await callGasApi<{ items: AiStocktakeItem[] }>('ai.analyzeStocktake', {
      base64Data: compressed.base64,
      mimeType: compressed.mimeType
    });

    const list = res.data.items || [];
    if (list.length === 0) {
      items.value = [];
      setStatus(
        'warn',
        '⚠️ 未辨識出清楚物資，請靠近重拍，或直接點選「🔍 手動搜尋新增物資」。'
      );
      return;
    }

    items.value = list.map(createCardFromAi);
    setStatus('success', `✅ 已辨識出 ${list.length} 件物資！請核對封面與數量後送出。`);
  } catch (err) {
    if (err instanceof ApiClientError && err.code === 'AI_UNAVAILABLE') {
      setStatus(
        'warn',
        '⚠️ AI 辨識服務暫時無法使用，請直接點選下方「🔍 手動搜尋新增物資」進行盤點。'
      );
    } else if (err instanceof ApiClientError) {
      setStatus('error', `❌ ${err.message}`);
    } else {
      setStatus('error', '❌ 照片處理失敗，請重新拍攝。');
    }
  } finally {
    analyzing.value = false;
  }
}

function selectCandidate(card: StocktakeCardItem, cand: SkuCandidate) {
  card.selectedSkuId = cand.skuId;
  card.displayName = cand.itemName;
  card.displayAuthor = cand.author || card.rawAuthor;
  card.imageUrl = cand.imageUrl;
  card.hasCover = cand.hasCover;
  card.hasInner = cand.hasInner;
  card.publisher = cand.publisher;
  card.edition = cand.edition;
  card.price = cand.price;
  card.barcode = cand.barcode;
  card.checked = true;
  resetPendingBatchId();
}

function changeQty(card: StocktakeCardItem, delta: number) {
  card.qty = Math.max(0, (Number(card.qty) || 0) + delta);
  resetPendingBatchId();
}

function setQty(card: StocktakeCardItem, qty: number) {
  card.qty = qty;
  resetPendingBatchId();
}

function removeCard(index: number) {
  items.value.splice(index, 1);
  resetPendingBatchId();
}

function triggerSingleCover(index: number) {
  const card = items.value[index];
  if (!card || !card.selectedSkuId) {
    setStatus('warn', '請先點選「微調搜尋」指定正確品項編號，再補拍封面。');
    return;
  }
  activeCardIndex.value = index;
  coverCameraInput.value?.click();
}

async function onSingleCoverSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  const idx = activeCardIndex.value;
  if (!file || idx === null || !items.value[idx]) return;

  const card = items.value[idx];
  card.uploadingCover = true;
  setStatus('info', `⏳ 正在上傳【${card.selectedSkuId}】封面照片...`);

  try {
    const compressed = await compressImageToBase64(file);
    const res = await callGasApi<UpdateCoverResponseData>('stock.updateCover', {
      skuId: card.selectedSkuId,
      base64Data: compressed.base64,
      mimeType: compressed.mimeType
    });
    card.imageUrl = res.data.thumbUrl || compressed.previewUrl;
    card.newCoverUrl = res.data.coverUrl;
    card.hasCover = true;
    resetPendingBatchId();
    setStatus('success', `✅ 已補齊【${card.selectedSkuId}】封面圖片並同步寫入主檔！`);
  } catch (err) {
    const msg = err instanceof ApiClientError ? err.message : '補拍封面上傳失敗。';
    setStatus('error', `❌ ${msg}`);
  } finally {
    card.uploadingCover = false;
  }
}

function triggerSingleCip(index: number) {
  const card = items.value[index];
  if (!card || !card.selectedSkuId) {
    setStatus('warn', '請先點選「微調搜尋」指定正確品項編號，再補拍版權頁。');
    return;
  }
  activeCardIndex.value = index;
  cipCameraInput.value?.click();
}

async function onSingleCipSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  const idx = activeCardIndex.value;
  if (!file || idx === null || !items.value[idx]) return;

  const card = items.value[idx];
  card.uploadingCip = true;
  setStatus('info', `⏳ 正在上傳並解析【${card.selectedSkuId}】版權頁 CIP 資料...`);

  try {
    const compressed = await compressImageToBase64(file);
    const res = await callGasApi<UpdateCipResponseData>('stock.updateCip', {
      skuId: card.selectedSkuId,
      base64Data: compressed.base64,
      mimeType: compressed.mimeType
    });
    card.newInnerUrl = res.data.innerUrl;
    card.hasInner = true;
    if (res.data.publisher) card.publisher = res.data.publisher;
    if (res.data.edition) card.edition = res.data.edition;
    if (res.data.price) card.price = res.data.price;
    if (res.data.barcode) card.barcode = res.data.barcode;
    resetPendingBatchId();

    const extras = [
      res.data.publisher ? `出版社：${res.data.publisher}` : '',
      res.data.edition ? `版次：${res.data.edition}` : '',
      res.data.price ? `定價：${res.data.price}` : ''
    ].filter(Boolean);
    setStatus(
      'success',
      `✅ 已更新【${card.selectedSkuId}】版權頁！${extras.length ? extras.join(' ｜ ') : ''}`
    );
  } catch (err) {
    if (err instanceof ApiClientError && err.code === 'AI_UNAVAILABLE') {
      const innerUrl = typeof err.data.innerUrl === 'string' ? err.data.innerUrl : '';
      if (innerUrl) {
        card.newInnerUrl = innerUrl;
        card.hasInner = true;
      }
      setStatus('warn', `⚠️ ${err.message}`);
    } else {
      const msg = err instanceof ApiClientError ? err.message : '補拍版權頁失敗。';
      setStatus('error', `❌ ${msg}`);
    }
  } finally {
    card.uploadingCip = false;
  }
}

function openReplaceSearchModal(index: number) {
  const card = items.value[index];
  if (!card) return;
  activeCardIndex.value = index;
  searchModalMode.value = 'replace';
  searchInitialKeyword.value = card.displayName || card.rawName;
  searchModalOpen.value = true;
}

function openAddSearchModal() {
  activeCardIndex.value = null;
  searchModalMode.value = 'add';
  searchInitialKeyword.value = '';
  searchModalOpen.value = true;
}

function handleSkuPicked(cand: SkuCandidate) {
  if (searchModalMode.value === 'replace' && activeCardIndex.value !== null) {
    const card = items.value[activeCardIndex.value];
    if (card) {
      selectCandidate(card, cand);
      if (!card.candidates.some((c) => c.skuId === cand.skuId)) {
        card.candidates = [cand, ...card.candidates];
      }
    }
  } else {
    items.value.push(createCardFromSku(cand));
    resetPendingBatchId();
  }
  searchModalOpen.value = false;
}

async function submitBatch() {
  if (!activeCellCode.value) {
    submitError.value = '尚未指定盤點格位，請先前往選擇格位。';
    return;
  }

  const payloadItems: BatchSubmitItemPayload[] = items.value
    .filter((it) => it.checked && Boolean(it.selectedSkuId))
    .map((it) => ({
      skuId: it.selectedSkuId,
      itemName: it.displayName,
      qty: Math.max(0, Math.floor(Number(it.qty) || 0)),
      newCoverUrl: it.newCoverUrl || '',
      newInnerUrl: it.newInnerUrl || '',
      publisher: it.publisher || '',
      edition: it.edition || '',
      price: it.price || '',
      barcode: it.barcode || ''
    }));

  if (payloadItems.length === 0) {
    submitError.value = '請至少勾選一筆已對齊品項編號的物資。';
    return;
  }

  if (!pendingBatchRequestId.value) {
    pendingBatchRequestId.value = generateUuid();
  }

  submitting.value = true;
  submitError.value = '';
  try {
    const res = await callGasApi<BatchSubmitResponseData>(
      'stock.batchSubmit',
      {
        cellCode: activeCellCode.value,
        items: payloadItems
      },
      { clientRequestId: pendingBatchRequestId.value }
    );

    stocktakeStore.recordBatchResult(
      res.data.batchId,
      res.data.cellCode,
      stocktakeStore.currentLocation?.displayTitle || res.data.cellCode,
      res.data.records
    );

    items.value = [];
    previewUrl.value = '';
    completedOnce.value = true;
    resetPendingBatchId();
    setStatus(
      'success',
      `🎉 成功寫入 ${res.data.count} 筆盤點紀錄！下方可立即核對、更正或作廢。`
    );
  } catch (err) {
    // 斷網、逾時、鎖逾時：完整保留畫面清單與數量，並維持相同 pendingBatchRequestId 供一鍵安全重試
    submitError.value =
      err instanceof ApiClientError
        ? err.message
        : '送出失敗，已保留目前清單與數量，請恢復網路後再按一次重試。';
  } finally {
    submitting.value = false;
  }
}

// 依 logId 精準更正
function openCorrectModal(rec: StocktakeLogCard) {
  correctTarget.value = rec;
  correctQty.value = String(rec.newQty);
  correctName.value = rec.itemName;
  correctError.value = '';
  pendingCorrectRequestId.value = generateUuid();
}

function closeCorrectModal() {
  correctTarget.value = null;
  correctError.value = '';
  pendingCorrectRequestId.value = null;
}

async function confirmCorrect() {
  const target = correctTarget.value;
  if (!target) return;

  const parsedQty = Number(correctQty.value);
  if (
    correctQty.value.trim() === '' ||
    !Number.isInteger(parsedQty) ||
    parsedQty < 0
  ) {
    correctError.value = '請輸入大於或等於 0 的整數數量。';
    return;
  }
  const trimmedName = correctName.value.trim();
  const changedName = trimmedName !== target.itemName ? trimmedName : '';

  if (!pendingCorrectRequestId.value) {
    pendingCorrectRequestId.value = generateUuid();
  }

  correctLoading.value = true;
  correctError.value = '';
  try {
    const res = await callGasApi<CorrectResponseData>(
      'stock.correct',
      {
        logId: target.logId,
        newQty: parsedQty,
        newItemName: changedName
      },
      { clientRequestId: pendingCorrectRequestId.value }
    );
    stocktakeStore.updateLogRecord(target.logId, {
      itemName: res.data.itemName,
      newQty: res.data.qty
    });
    setStatus('success', `✅ 已更正紀錄 ${res.data.logId}（數量：${res.data.qty}）。`);
    closeCorrectModal();
  } catch (err) {
    correctError.value =
      err instanceof ApiClientError ? err.message : '更正失敗，請稍後重試。';
  } finally {
    correctLoading.value = false;
  }
}

// 依 logId 軟作廢（二次確認）
function openVoidModal(rec: StocktakeLogCard) {
  voidTarget.value = rec;
  voidError.value = '';
  pendingVoidRequestId.value = generateUuid();
}

function closeVoidModal() {
  voidTarget.value = null;
  voidError.value = '';
  pendingVoidRequestId.value = null;
}

async function confirmVoid() {
  const target = voidTarget.value;
  if (!target) return;

  if (!pendingVoidRequestId.value) {
    pendingVoidRequestId.value = generateUuid();
  }

  voidLoading.value = true;
  voidError.value = '';
  try {
    const res = await callGasApi<VoidResponseData>(
      'stock.void',
      { logId: target.logId },
      { clientRequestId: pendingVoidRequestId.value }
    );
    stocktakeStore.markLogVoided(target.logId, res.data.restoredQty);
    setStatus(
      'warn',
      `🗑️ 已作廢紀錄 ${res.data.logId}${res.data.stockUpdated ? `，庫存已還原為 ${res.data.restoredQty ?? 0}` : ''}。`
    );
    closeVoidModal();
  } catch (err) {
    voidError.value =
      err instanceof ApiClientError ? err.message : '作廢失敗，請稍後重試。';
  } finally {
    voidLoading.value = false;
  }
}
</script>

<template>
  <div>
    <!-- 未定位或定位失敗 -->
    <section v-if="cellLoading" class="card">
      <div class="alert alert-info">⏳ 正在解析格位資訊...</div>
    </section>

    <section v-else-if="cellError || !activeCellCode" class="card">
      <h1 class="page-title">尚未鎖定盤點格位</h1>
      <div class="alert alert-warn">
        {{ cellError || '請先掃描層板 QR Code 或前往手動選擇格位。' }}
      </div>
      <div class="btn-stack">
        <button
          v-if="route.query.cell"
          type="button"
          class="btn btn-outline-green btn-block"
          @click="resolveCurrentCell"
        >
          🔄 重新定位格位
        </button>
        <button
          type="button"
          class="btn btn-primary btn-block"
          @click="router.push('/locations')"
        >
          🗂️ 前往選擇格位
        </button>
      </div>
    </section>

    <!-- 盤點主操作區 -->
    <template v-else>
      <div class="stocktake-top-nav">
        <button
          type="button"
          class="btn btn-outline-green btn-block back-to-zone-btn"
          @click="backToZonePicker"
        >
          ↩️ 返回上一層（換選同區格位）
        </button>
      </div>

      <section class="card">
        <h1 class="page-title">📸 格位拍照批次盤點</h1>
        <p class="page-desc">
          {{ stocktakeStore.currentLocation?.displayTitle || activeCellCode }}
        </p>

        <input
          ref="mainCameraInput"
          type="file"
          accept="image/*"
          capture="environment"
          class="sr-only-input"
          @change="onMainPhotoSelected"
        />
        <input
          ref="coverCameraInput"
          type="file"
          accept="image/*"
          capture="environment"
          class="sr-only-input"
          @change="onSingleCoverSelected"
        />
        <input
          ref="cipCameraInput"
          type="file"
          accept="image/*"
          capture="environment"
          class="sr-only-input"
          @change="onSingleCipSelected"
        />

        <div class="btn-stack">
          <button
            type="button"
            class="btn btn-primary btn-block camera-main-btn"
            :class="{ 'btn-dark-green': completedOnce }"
            :disabled="analyzing || submitting"
            @click="mainCameraInput?.click()"
          >
            {{
              analyzing
                ? '⏳ AI 辨識中，請稍候...'
                : completedOnce
                  ? '📷 拍攝本格下一批物資'
                  : '📷 開啟相機 拍攝架上物資'
            }}
          </button>

          <button
            type="button"
            class="btn btn-outline-blue btn-block"
            :disabled="analyzing || submitting"
            @click="openAddSearchModal"
          >
            🔍 手動搜尋新增物資
          </button>
        </div>

        <img
          v-if="previewUrl"
          :src="previewUrl"
          alt="本次盤點照片預覽"
          class="preview-img"
        />

        <div
          v-if="statusMsg"
          class="alert status-banner"
          :class="`alert-${statusType || 'info'}`"
        >
          {{ statusMsg }}
        </div>
      </section>

      <!-- 待送出辨識清單 -->
      <section v-if="items.length > 0" class="card">
        <h2 class="section-title">辨識與確認清單（{{ items.length }} 項）</h2>

        <div
          v-for="(card, idx) in items"
          :key="card.localKey"
          class="item-card"
          :class="{ checked: card.checked && card.selectedSkuId }"
        >
          <div class="item-top">
            <label class="chk-wrap">
              <input
                v-model="card.checked"
                type="checkbox"
                class="big-chk"
                @change="resetPendingBatchId"
              />
            </label>
            <BookThumb :src="card.imageUrl" :alt="card.displayName" />
            <div class="item-info">
              <div class="item-title">{{ card.displayName }}</div>
              <div class="item-sub">
                <span v-if="card.displayAuthor">✍️ {{ card.displayAuthor }} </span>
                <span v-if="card.selectedSkuId" class="mono sku-id">
                  [{{ card.selectedSkuId }}]
                </span>
              </div>
              <div class="badge-list">
                <template v-if="card.selectedSkuId">
                  <span v-if="!card.hasCover" class="badge badge-warn">📷 待補封面</span>
                  <span v-if="!card.hasInner" class="badge badge-warn">📖 待補內頁</span>
                  <span v-if="card.hasCover && card.hasInner" class="badge badge-green">
                    ✅ 圖資齊全
                  </span>
                </template>
                <span v-else class="badge badge-danger">⚠️ 尚未對齊主檔</span>
              </div>
            </div>
          </div>

          <!-- 多筆相似候選切換 -->
          <div v-if="card.candidates.length > 1" class="cand-box">
            <div class="cand-hint">🔍 發現多筆相似物資，請點選眼前那一本：</div>
            <label
              v-for="cand in card.candidates"
              :key="cand.skuId"
              class="cand-radio"
            >
              <input
                type="radio"
                :name="`choice_${card.localKey}`"
                :checked="card.selectedSkuId === cand.skuId"
                @change="selectCandidate(card, cand)"
              />
              <span>{{ cand.itemName }}（{{ cand.skuId }}）</span>
            </label>
          </div>

          <!-- 補拍封面 / 補拍版權頁 / 微調搜尋 / 移除 -->
          <div class="btn-row card-tools">
            <button
              type="button"
              class="btn btn-outline-warn tool-btn"
              :disabled="card.uploadingCover || !card.selectedSkuId"
              @click="triggerSingleCover(idx)"
            >
              {{ card.uploadingCover ? '上傳中...' : '📸 補拍封面' }}
            </button>
            <button
              type="button"
              class="btn btn-outline-blue tool-btn"
              :disabled="card.uploadingCip || !card.selectedSkuId"
              @click="triggerSingleCip(idx)"
            >
              {{ card.uploadingCip ? '解析中...' : '📖 補拍版權頁' }}
            </button>
            <button
              type="button"
              class="btn btn-outline tool-btn"
              @click="openReplaceSearchModal(idx)"
            >
              🔍 微調搜尋
            </button>
            <button
              type="button"
              class="btn btn-danger-outline tool-btn"
              @click="removeCard(idx)"
            >
              移除
            </button>
          </div>

          <!-- 數量步進器 + 快捷鈕 1 / 2 / 5 / 10 -->
          <div class="qty-panel">
            <div class="qty-row">
              <span class="qty-label">實清數量：</span>
              <div class="stepper">
                <button
                  type="button"
                  class="btn btn-outline stepper-btn"
                  aria-label="減少數量"
                  @click="changeQty(card, -1)"
                >
                  −
                </button>
                <input
                  v-model.number="card.qty"
                  type="number"
                  min="0"
                  inputmode="numeric"
                  class="input qty-input qty-value"
                  @input="resetPendingBatchId"
                />
                <button
                  type="button"
                  class="btn btn-outline stepper-btn"
                  aria-label="增加數量"
                  @click="changeQty(card, 1)"
                >
                  ＋
                </button>
              </div>
            </div>
            <div class="quick-row">
              <button
                v-for="n in [1, 2, 5, 10]"
                :key="n"
                type="button"
                class="btn quick-btn"
                :class="card.qty === n ? 'btn-dark-green' : 'btn-outline'"
                @click="setQty(card, n)"
              >
                {{ n }}
              </button>
            </div>
          </div>
        </div>

        <div v-if="submitError" class="alert alert-error">
          {{ submitError }}
        </div>

        <button
          type="button"
          class="btn btn-primary btn-block submit-batch-btn"
          :disabled="submitting || checkedValidCount === 0"
          @click="submitBatch"
        >
          {{
            submitting
              ? '⏳ 正在寫入庫存，請勿連點...'
              : submitError
                ? `🔄 重試送出盤點（共 ${checkedValidCount} 件）`
                : `💾 確認並寫入庫存（共 ${checkedValidCount} 件）`
          }}
        </button>
      </section>

      <!-- 剛送出批次紀錄（依 logId 精準更正 / 軟作廢） -->
      <section v-if="currentBatchForCell" class="card">
        <h2 class="section-title">📋 剛送出的盤點紀錄</h2>
        <p class="page-desc mono">
          批次：{{ currentBatchForCell.batchId }}
        </p>

        <div class="log-list">
          <div
            v-for="rec in currentBatchForCell.records"
            :key="rec.logId"
            class="log-card"
            :class="{ voided: rec.status === 'VOIDED' }"
          >
            <div class="log-header">
              <div class="log-title">{{ rec.itemName }}</div>
              <span
                class="badge"
                :class="rec.status === 'VOIDED' ? 'badge-danger' : 'badge-green'"
              >
                {{ rec.status === 'VOIDED' ? '已作廢' : '有效' }}
              </span>
            </div>

            <div class="log-meta mono">
              {{ rec.logId }} ｜ {{ rec.skuId }}
            </div>

            <div v-if="rec.status === 'VOIDED'" class="log-qty voided-text">
              紀錄已軟作廢
              <span v-if="rec.restoredQty !== null && rec.restoredQty !== undefined">
                （庫存已還原為 {{ rec.restoredQty }}）
              </span>
            </div>
            <div v-else class="log-qty">
              前次庫存：{{ rec.prevQty }} ➔ <strong class="qty-value">{{ rec.newQty }}</strong>
            </div>

            <div v-if="rec.status === 'ACTIVE'" class="btn-row log-actions">
              <button
                type="button"
                class="btn btn-outline-warn flex-1"
                @click="openCorrectModal(rec)"
              >
                ✏️ 更正
              </button>
              <button
                type="button"
                class="btn btn-danger-outline flex-1"
                @click="openVoidModal(rec)"
              >
                🗑️ 作廢
              </button>
            </div>
          </div>
        </div>
      </section>
    </template>

    <!-- 微調搜尋 / 新增 Modal -->
    <SkuSearchModal
      :open="searchModalOpen"
      :initial-keyword="searchInitialKeyword"
      :title="searchModalMode === 'add' ? '🔍 手動搜尋新增物資' : '🔍 微調搜尋主檔'"
      @select="handleSkuPicked"
      @close="searchModalOpen = false"
    />

    <!-- 更正 Modal（依 logId） -->
    <div v-if="correctTarget" class="modal-overlay" role="dialog" aria-modal="true">
      <div class="modal-panel">
        <h3 class="section-title">✏️ 更正盤點紀錄</h3>
        <p class="page-desc mono">{{ correctTarget.logId }}</p>

        <div v-if="correctError" class="alert alert-error">{{ correctError }}</div>

        <div class="field">
          <label class="field-label" for="correctQtyInput">正確數量</label>
          <input
            id="correctQtyInput"
            v-model="correctQty"
            type="number"
            min="0"
            inputmode="numeric"
            class="input qty-value"
            :disabled="correctLoading"
          />
        </div>

        <div class="field">
          <label class="field-label" for="correctNameInput">正確品名（未改字可保留）</label>
          <input
            id="correctNameInput"
            v-model="correctName"
            type="text"
            class="input"
            :disabled="correctLoading"
          />
        </div>

        <div class="btn-row">
          <button
            type="button"
            class="btn btn-outline flex-1"
            :disabled="correctLoading"
            @click="closeCorrectModal"
          >
            取消
          </button>
          <button
            type="button"
            class="btn btn-primary flex-1"
            :disabled="correctLoading"
            @click="confirmCorrect"
          >
            {{ correctLoading ? '更正中...' : '確認更正' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 軟作廢二次確認 Modal -->
    <ConfirmModal
      :open="Boolean(voidTarget)"
      title="🗑️ 確認作廢此筆紀錄？"
      danger
      confirm-text="確定作廢"
      cancel-text="取消保留"
      :loading="voidLoading"
      @confirm="confirmVoid"
      @cancel="closeVoidModal"
    >
      <div v-if="voidTarget" class="void-detail">
        <div><strong>品名：</strong>{{ voidTarget.itemName }}</div>
        <div><strong>數量：</strong>{{ voidTarget.newQty }}</div>
        <div class="mono"><strong>流水編號：</strong>{{ voidTarget.logId }}</div>
        <p class="void-note">
          作廢後不會刪除紀錄列，系統會標記為 <code>VOIDED</code> 並安全還原格位庫存。
        </p>
      </div>
      <div v-if="voidError" class="alert alert-error">{{ voidError }}</div>
    </ConfirmModal>
  </div>
</template>

<style scoped>
.stocktake-top-nav {
  margin-bottom: 12px;
}

.back-to-zone-btn {
  min-height: 48px;
  font-size: 17px;
}

.camera-main-btn {
  min-height: 54px;
  font-size: 19px;
}

.preview-img {
  width: 100%;
  max-height: 240px;
  object-fit: contain;
  border-radius: var(--radius-sm);
  border: 1px solid #cbd5e1;
  background: #0f172a;
  margin-top: 14px;
}

.status-banner {
  margin-top: 14px;
  margin-bottom: 0;
}

.item-card {
  border: 2px solid var(--border);
  border-radius: var(--radius);
  padding: 14px;
  margin-bottom: 14px;
  background: var(--surface);
}

.item-card.checked {
  border-color: var(--primary-bright);
  background: var(--primary-soft);
}

.item-top {
  display: flex;
  align-items: flex-start;
  gap: 12px;
}

.chk-wrap {
  padding-top: 4px;
  cursor: pointer;
}

.big-chk {
  width: 28px;
  height: 28px;
  accent-color: var(--primary-bright);
  cursor: pointer;
}

.item-info {
  flex: 1;
  min-width: 0;
}

.item-title {
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
  line-height: 1.35;
}

.item-sub {
  font-size: 15px;
  color: var(--text-muted);
  margin-top: 4px;
  word-break: break-word;
}

.sku-id {
  color: var(--info);
  font-weight: 700;
}

.badge-list {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.cand-box {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px dashed var(--border);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.cand-hint {
  font-size: 15px;
  font-weight: 700;
  color: var(--warn);
}

.cand-radio {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 44px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--surface);
  border: 1px solid var(--border);
  font-size: 16px;
  cursor: pointer;
}

.cand-radio input[type="radio"] {
  width: 22px;
  height: 22px;
  accent-color: var(--primary-bright);
  flex-shrink: 0;
}

.card-tools {
  margin-top: 12px;
}

.tool-btn {
  flex: 1 1 45%;
  font-size: 16px;
  padding: 8px 10px;
}

.qty-panel {
  margin-top: 12px;
  padding: 12px;
  border-radius: var(--radius-sm);
  background: var(--surface);
  border: 1px solid #e2e8f0;
}

.qty-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}

.qty-label {
  font-size: 16px;
  font-weight: 700;
}

.stepper {
  display: flex;
  align-items: center;
  gap: 10px;
}

.stepper-btn {
  width: 52px;
  height: 48px;
  font-size: 24px;
  padding: 0;
}

.qty-input {
  width: 78px;
  text-align: center;
  padding: 6px;
}

.quick-row {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: 10px;
}

.quick-btn {
  min-height: 48px;
  font-size: 18px;
  padding: 6px 0;
}

.submit-batch-btn {
  min-height: 54px;
  font-size: 19px;
}

.log-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.log-card {
  border: 1.5px solid var(--primary-border);
  background: var(--primary-soft);
  border-radius: var(--radius-sm);
  padding: 14px;
}

.log-card.voided {
  border-color: var(--danger-border);
  background: var(--danger-soft);
}

.log-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.log-title {
  font-size: 18px;
  font-weight: 800;
  color: var(--text);
}

.log-meta {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 4px;
  word-break: break-all;
}

.log-qty {
  font-size: 16px;
  margin-top: 8px;
  color: var(--primary);
}

.voided-text {
  color: var(--danger);
  font-weight: 700;
}

.log-actions {
  margin-top: 12px;
}

.flex-1 {
  flex: 1;
}

.void-detail {
  background: var(--danger-soft);
  border: 1.5px solid var(--danger-border);
  border-radius: var(--radius-sm);
  padding: 12px;
  font-size: 16px;
  line-height: 1.6;
  margin-bottom: 12px;
}

.void-note {
  margin-top: 8px;
  font-size: 15px;
  color: var(--text-muted);
}
</style>
