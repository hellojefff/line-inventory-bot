<script setup lang="ts">
import { ref, onMounted } from 'vue';
import { callGasApi, ApiClientError, generateUuid } from '@/api/client';
import { compressImageToBase64, checkDualPayloadSize } from '@/utils/image';
import type {
  AiInboundDualResult,
  CategoryItem,
  SkuCreateResponseData
} from '@/types/api';

const coverInput = ref<HTMLInputElement | null>(null);
const innerInput = ref<HTMLInputElement | null>(null);

const coverBase64 = ref('');
const coverPreview = ref('');
const innerBase64 = ref('');
const innerPreview = ref('');

const analyzing = ref(false);
const submitting = ref(false);
const showForm = ref(false);

const statusType = ref<'info' | 'success' | 'warn' | 'error' | ''>('');
const statusMsg = ref('');

const categories = ref<CategoryItem[]>([]);
const categoriesError = ref('');

// 表單欄位
const itemName = ref('');
const author = ref('');
const publisher = ref('');
const price = ref('');
const edition = ref('');
const category = ref('');
const barcode = ref('');
const uploadedCoverUrl = ref('');
const uploadedInnerUrl = ref('');

const pendingCreateRequestId = ref<string | null>(null);

function setStatus(type: 'info' | 'success' | 'warn' | 'error' | '', msg: string) {
  statusType.value = type;
  statusMsg.value = msg;
}

function resetPendingCreateId() {
  pendingCreateRequestId.value = null;
}

async function loadCategories() {
  categoriesError.value = '';
  try {
    const res = await callGasApi<{ categories: CategoryItem[] }>('sku.categories', {});
    categories.value = res.data.categories || [];
  } catch (err) {
    categoriesError.value =
      err instanceof ApiClientError ? err.message : '載入大類清單失敗，請稍後重試。';
  }
}

onMounted(() => {
  void loadCategories();
});

async function onCoverSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;

  try {
    const compressed = await compressImageToBase64(file);
    coverBase64.value = compressed.base64;
    coverPreview.value = compressed.previewUrl;
    setStatus('', '');
  } catch (err) {
    setStatus('error', err instanceof Error ? err.message : '封面照片處理失敗。');
  }
}

async function onInnerSelected(event: Event) {
  const input = event.target as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;

  try {
    const compressed = await compressImageToBase64(file);
    innerBase64.value = compressed.base64;
    innerPreview.value = compressed.previewUrl;
    setStatus('', '');
  } catch (err) {
    setStatus('error', err instanceof Error ? err.message : '版權頁照片處理失敗。');
  }
}

function matchCategoryByName(suggested: string) {
  if (!suggested || categories.value.length === 0) return;
  const found = categories.value.find(
    (c) => c.name === suggested || c.name.includes(suggested) || suggested.includes(c.name)
  );
  if (found) {
    category.value = found.name;
  }
}

async function runDualAnalyze() {
  if (!coverBase64.value) {
    setStatus('warn', '請先拍攝【1. 封面】（必填）。');
    return;
  }

  const sizeCheck = checkDualPayloadSize(coverBase64.value, innerBase64.value);
  if (sizeCheck.exceedsLimit) {
    setStatus(
      'warn',
      '提醒：雙照總大小超過 1.5 MB，若上傳逾時請改在光線充足處重新拍攝或先只上傳封面。'
    );
  }

  analyzing.value = true;
  if (!sizeCheck.exceedsLimit) {
    setStatus('info', '⏳ 正在上傳並交由 Gemini AI 雙照比對辨識，請稍候...');
  }

  try {
    const res = await callGasApi<AiInboundDualResult>('ai.analyzeInboundDual', {
      coverBase64: coverBase64.value,
      innerBase64: innerBase64.value,
      mimeType: 'image/jpeg'
    });

    uploadedCoverUrl.value = res.data.imageUrl || '';
    uploadedInnerUrl.value = res.data.innerImageUrl || '';
    itemName.value = res.data.recognizedName || '';
    author.value = res.data.author || '';
    publisher.value = res.data.publisher || '';
    edition.value = res.data.edition || '';
    price.value = res.data.price || '';
    barcode.value = res.data.barcode || '';
    matchCategoryByName(res.data.category || '');
    showForm.value = true;
    resetPendingCreateId();
    setStatus('success', '✅ AI 雙照比對完成！請核對下方欄位後建立主檔。');
  } catch (err) {
    showForm.value = true;
    if (err instanceof ApiClientError && err.code === 'AI_UNAVAILABLE') {
      if (typeof err.data.imageUrl === 'string') {
        uploadedCoverUrl.value = err.data.imageUrl;
      }
      if (typeof err.data.innerImageUrl === 'string') {
        uploadedInnerUrl.value = err.data.innerImageUrl;
      }
      setStatus('warn', `⚠️ ${err.message}`);
    } else if (err instanceof ApiClientError) {
      setStatus('error', `❌ ${err.message}`);
    } else {
      setStatus('error', '❌ 雙照辨識失敗，您可直接於下方手動填寫資料。');
    }
  } finally {
    analyzing.value = false;
  }
}

function resetAll() {
  coverBase64.value = '';
  coverPreview.value = '';
  innerBase64.value = '';
  innerPreview.value = '';
  itemName.value = '';
  author.value = '';
  publisher.value = '';
  price.value = '';
  edition.value = '';
  category.value = '';
  barcode.value = '';
  uploadedCoverUrl.value = '';
  uploadedInnerUrl.value = '';
  showForm.value = false;
  resetPendingCreateId();
}

async function submitCreate() {
  const cleanName = itemName.value.trim();
  if (!cleanName) {
    setStatus('error', '請輸入物資品名／書名。');
    return;
  }
  if (!category.value) {
    setStatus('error', '請選擇物資大類。');
    return;
  }

  if (!pendingCreateRequestId.value) {
    pendingCreateRequestId.value = generateUuid();
  }

  submitting.value = true;
  try {
    const res = await callGasApi<SkuCreateResponseData>(
      'sku.create',
      {
        itemName: cleanName,
        author: author.value.trim(),
        publisher: publisher.value.trim(),
        price: price.value.trim(),
        edition: edition.value.trim(),
        category: category.value,
        barcode: barcode.value.trim(),
        imageUrl: uploadedCoverUrl.value,
        innerImageUrl: uploadedInnerUrl.value
      },
      { clientRequestId: pendingCreateRequestId.value }
    );

    const dupNote = res.data.isExisting
      ? '（主檔已存在，已補齊空白資訊）'
      : '（已新建主檔）';
    resetAll();
    setStatus(
      'success',
      `🎉 成功！${res.data.skuId} ${res.data.itemName} ${dupNote}。您可繼續拍攝下一件。`
    );
  } catch (err) {
    // 斷網或逾時：保留所有欄位與 pendingCreateRequestId 供一鍵重試
    const msg =
      err instanceof ApiClientError
        ? err.message
        : '建立失敗，已保留表單資料，請恢復網路後再按一次重試。';
    setStatus('error', `❌ ${msg}`);
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div>
    <section class="card">
      <h1 class="page-title">📦 零庫存前置雙照建檔</h1>
      <p class="page-desc">
        先拍<strong>封面（必填）</strong>，再選拍<strong>版權頁／CIP（選填）</strong>，自動提取書名、作者、出版社與 ISBN。
      </p>

      <div
        v-if="statusMsg"
        class="alert"
        :class="`alert-${statusType || 'info'}`"
      >
        {{ statusMsg }}
      </div>

      <input
        ref="coverInput"
        type="file"
        accept="image/*"
        capture="environment"
        class="sr-only-input"
        @change="onCoverSelected"
      />
      <input
        ref="innerInput"
        type="file"
        accept="image/*"
        capture="environment"
        class="sr-only-input"
        @change="onInnerSelected"
      />

      <div class="dual-grid">
        <button
          type="button"
          class="photo-slot"
          :class="{ active: Boolean(coverPreview) }"
          :disabled="analyzing || submitting"
          @click="coverInput?.click()"
        >
          <div class="slot-icon">📸</div>
          <div class="slot-title">1. 拍攝封面 (必填)</div>
          <div class="slot-sub">供盤點外觀比對</div>
          <img
            v-if="coverPreview"
            :src="coverPreview"
            alt="封面預覽"
            class="slot-preview"
          />
        </button>

        <button
          type="button"
          class="photo-slot"
          :class="{ active: Boolean(innerPreview) }"
          :disabled="analyzing || submitting"
          @click="innerInput?.click()"
        >
          <div class="slot-icon">📖</div>
          <div class="slot-title">2. 拍版權頁 (選填)</div>
          <div class="slot-sub">解析 CIP 與 ISBN</div>
          <img
            v-if="innerPreview"
            :src="innerPreview"
            alt="版權頁預覽"
            class="slot-preview"
          />
        </button>
      </div>

      <div class="btn-stack">
        <button
          v-if="coverBase64"
          type="button"
          class="btn btn-primary btn-block analyze-btn"
          :disabled="analyzing || submitting"
          @click="runDualAnalyze"
        >
          {{ analyzing ? '⏳ AI 雙照比對中...' : '🚀 開始 AI 雙照比對辨識' }}
        </button>

        <button
          v-if="!showForm"
          type="button"
          class="btn btn-outline btn-block"
          @click="showForm = true"
        >
          ✍️ 略過 AI，直接手動填寫
        </button>
      </div>
    </section>

    <section v-if="showForm" class="card">
      <h2 class="section-title">核對並建立物資主檔</h2>

      <div v-if="categoriesError" class="alert alert-warn">
        {{ categoriesError }}
        <button
          type="button"
          class="btn btn-outline btn-block retry-cats"
          @click="loadCategories"
        >
          重新載入大類
        </button>
      </div>

      <form @submit.prevent="submitCreate">
        <div class="field">
          <label class="field-label" for="inboundName">物資品名／書名（必填）</label>
          <input
            id="inboundName"
            v-model="itemName"
            type="text"
            class="input"
            placeholder="AI 自動帶入，可手動修正"
            :disabled="submitting"
            @input="resetPendingCreateId"
          />
        </div>

        <div class="field">
          <label class="field-label" for="inboundAuthor">作者／著者</label>
          <input
            id="inboundAuthor"
            v-model="author"
            type="text"
            class="input"
            placeholder="作者姓名"
            :disabled="submitting"
            @input="resetPendingCreateId"
          />
        </div>

        <div class="two-col">
          <div class="field">
            <label class="field-label" for="inboundPublisher">出版社</label>
            <input
              id="inboundPublisher"
              v-model="publisher"
              type="text"
              class="input"
              placeholder="例：藝術家出版社"
              :disabled="submitting"
              @input="resetPendingCreateId"
            />
          </div>
          <div class="field">
            <label class="field-label" for="inboundPrice">定價</label>
            <input
              id="inboundPrice"
              v-model="price"
              type="text"
              inputmode="numeric"
              class="input"
              placeholder="例：380"
              :disabled="submitting"
              @input="resetPendingCreateId"
            />
          </div>
        </div>

        <div class="field">
          <label class="field-label" for="inboundEdition">版次與年份</label>
          <input
            id="inboundEdition"
            v-model="edition"
            type="text"
            class="input"
            placeholder="例：2018年8月初版"
            :disabled="submitting"
            @input="resetPendingCreateId"
          />
        </div>

        <div class="field">
          <label class="field-label" for="inboundCategory">物資大類（必填）</label>
          <select
            id="inboundCategory"
            v-model="category"
            class="select"
            :disabled="submitting"
            @change="resetPendingCreateId"
          >
            <option value="">-- 請選擇大類 --</option>
            <option v-for="c in categories" :key="c.code" :value="c.name">
              {{ c.name }} ({{ c.code }})
            </option>
          </select>
        </div>

        <div class="field">
          <label class="field-label" for="inboundBarcode">ISBN／條碼（選填）</label>
          <input
            id="inboundBarcode"
            v-model="barcode"
            type="text"
            inputmode="numeric"
            class="input mono"
            placeholder="純數字條碼"
            :disabled="submitting"
            @input="resetPendingCreateId"
          />
        </div>

        <div class="btn-stack">
          <button
            type="submit"
            class="btn btn-primary btn-block submit-btn"
            :disabled="submitting"
          >
            {{ submitting ? '⏳ 正在寫入主檔...' : '💾 確認並建立物資主檔' }}
          </button>
          <button
            type="button"
            class="btn btn-outline btn-block"
            :disabled="submitting"
            @click="resetAll"
          >
            清空重拍
          </button>
        </div>
      </form>
    </section>
  </div>
</template>

<style scoped>
.dual-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 10px;
  margin-bottom: 14px;
}

.photo-slot {
  border: 2px dashed var(--border);
  border-radius: var(--radius-sm);
  padding: 14px 8px;
  background: var(--surface-subtle);
  text-align: center;
  cursor: pointer;
  display: flex;
  flex-direction: column;
  align-items: center;
  min-height: 132px;
}

.photo-slot.active {
  border-color: var(--primary-bright);
  border-style: solid;
  background: var(--primary-soft);
}

.slot-icon {
  font-size: 32px;
  margin-bottom: 4px;
}

.slot-title {
  font-size: 16px;
  font-weight: 800;
  color: var(--text);
}

.slot-sub {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
}

.slot-preview {
  width: 100%;
  height: 130px;
  object-fit: cover;
  border-radius: 8px;
  margin-top: 10px;
  border: 1px solid #cbd5e1;
}

.analyze-btn,
.submit-btn {
  min-height: 54px;
  font-size: 19px;
}

.two-col {
  display: grid;
  grid-template-columns: 1.3fr 0.7fr;
  gap: 10px;
}

.retry-cats {
  margin-top: 10px;
}
</style>
