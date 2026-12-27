<script setup lang="ts">
import { ref, watch } from 'vue';
import { callGasApi, ApiClientError } from '@/api/client';
import type { SkuCandidate } from '@/types/api';
import BookThumb from './BookThumb.vue';

const props = withDefaults(
  defineProps<{
    open: boolean;
    initialKeyword?: string;
    title?: string;
  }>(),
  {
    initialKeyword: '',
    title: '🔍 微調搜尋主檔'
  }
);

const emit = defineEmits<{
  select: [candidate: SkuCandidate];
  close: [];
}>();

const keyword = ref('');
const loading = ref(false);
const errorMsg = ref('');
const searched = ref(false);
const candidates = ref<SkuCandidate[]>([]);

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      keyword.value = props.initialKeyword || '';
      errorMsg.value = '';
      candidates.value = [];
      searched.value = false;
      if (keyword.value.trim()) {
        void runSearch();
      }
    }
  }
);

async function runSearch() {
  const kw = keyword.value.trim();
  if (!kw) {
    errorMsg.value = '請輸入書名關鍵字、作者或 ISBN 條碼。';
    return;
  }
  loading.value = true;
  errorMsg.value = '';
  try {
    const res = await callGasApi<{ candidates: SkuCandidate[] }>('sku.search', {
      keyword: kw,
      limit: 20
    });
    candidates.value = res.data.candidates || [];
    searched.value = true;
  } catch (err) {
    errorMsg.value =
      err instanceof ApiClientError ? err.message : '搜尋失敗，請稍後重試。';
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div v-if="open" class="modal-overlay" role="dialog" aria-modal="true">
    <div class="modal-panel">
      <h3 class="section-title">{{ title }}</h3>
      <p class="page-desc">可輸入書名關鍵字、作者姓名、ISBN 或品項編號：</p>

      <form class="search-form" @submit.prevent="runSearch">
        <input
          v-model="keyword"
          type="text"
          class="input"
          placeholder="例如：寂靜道、覺風三十"
        />
        <button
          type="submit"
          class="btn btn-primary search-btn"
          :disabled="loading"
        >
          {{ loading ? '搜尋中' : '搜尋' }}
        </button>
      </form>

      <div v-if="errorMsg" class="alert alert-error">{{ errorMsg }}</div>

      <div class="result-list">
        <div
          v-if="searched && !loading && candidates.length === 0"
          class="empty-tip"
        >
          查無相符物資，請換短一點的關鍵字再試試。
        </div>

        <button
          v-for="cand in candidates"
          :key="cand.skuId"
          type="button"
          class="result-item"
          @click="emit('select', cand)"
        >
          <BookThumb :src="cand.imageUrl" :alt="cand.itemName" size="sm" />
          <div class="result-info">
            <div class="result-title">{{ cand.itemName }}</div>
            <div class="result-sub">
              <span v-if="cand.author">{{ cand.author }} ｜ </span>
              <span class="mono">{{ cand.skuId }}</span>
            </div>
            <div v-if="cand.barcode" class="result-sub mono">
              ISBN: {{ cand.barcode }}
            </div>
          </div>
          <span class="pick-tag">選取</span>
        </button>
      </div>

      <button
        type="button"
        class="btn btn-outline btn-block close-btn"
        @click="emit('close')"
      >
        取消關閉
      </button>
    </div>
  </div>
</template>

<style scoped>
.search-form {
  display: flex;
  gap: 10px;
  margin-bottom: 14px;
}

.search-btn {
  flex-shrink: 0;
  min-width: 88px;
}

.result-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 50vh;
  overflow-y: auto;
  margin-bottom: 14px;
}

.empty-tip {
  padding: 18px;
  text-align: center;
  color: var(--text-muted);
  font-size: 16px;
  background: var(--surface-subtle);
  border-radius: var(--radius-sm);
}

.result-item {
  width: 100%;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 12px;
  border-radius: var(--radius-sm);
  border: 1.5px solid var(--border);
  background: var(--surface);
  text-align: left;
  cursor: pointer;
}

.result-item:hover {
  border-color: var(--primary-bright);
  background: var(--primary-soft);
}

.result-info {
  flex: 1;
  min-width: 0;
}

.result-title {
  font-size: 17px;
  font-weight: 700;
  color: var(--text);
  line-height: 1.35;
}

.result-sub {
  font-size: 14px;
  color: var(--text-muted);
  margin-top: 2px;
  word-break: break-word;
}

.pick-tag {
  flex-shrink: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--info-soft);
  color: var(--info);
  font-size: 15px;
  font-weight: 700;
  border: 1px solid #38bdf8;
}

.close-btn {
  margin-top: 4px;
}
</style>
