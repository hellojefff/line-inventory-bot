<script setup lang="ts">
import { ref, computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { useAuthStore } from '@/stores/auth';
import { ApiClientError } from '@/api/client';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();

const name = ref('');
const phone = ref('');
const pin = ref('');
const needFullPhone = ref(false);
const needPin = ref(false);
const loading = ref(false);
const errorMsg = ref('');

const phoneLabel = computed(() =>
  needFullPhone.value ? '手機號碼（完整 10 碼）' : '手機末 4 碼（或完整 10 碼）'
);

const phonePlaceholder = computed(() =>
  needFullPhone.value ? '例如：0912345678' : '例如：5678'
);

async function handleBind() {
  const cleanName = name.value.trim();
  const cleanPhone = phone.value.replace(/[^0-9]/g, '');

  if (!cleanName) {
    errorMsg.value = '請輸入您的姓名。';
    return;
  }
  if (cleanPhone.length < 4) {
    errorMsg.value = '請輸入手機號碼末 4 碼（或完整 10 碼）。';
    return;
  }
  if (needFullPhone.value && cleanPhone.length < 10) {
    errorMsg.value = '系統有同名同末碼的志工，請輸入完整 10 碼手機號碼。';
    return;
  }
  const cleanPin = pin.value.trim();
  if (needPin.value && !/^\d{4,6}$/.test(cleanPin)) {
    errorMsg.value = '請輸入 4～6 碼數字 PIN 碼。';
    return;
  }

  loading.value = true;
  errorMsg.value = '';
  try {
    await authStore.bind(cleanName, cleanPhone, needPin.value ? cleanPin : undefined);
    const redirect =
      typeof route.query.redirect === 'string' && route.query.redirect.startsWith('/')
        ? route.query.redirect
        : '/locations';
    await router.replace(redirect);
  } catch (err) {
    if (err instanceof ApiClientError) {
      if (err.code === 'NEED_FULL_PHONE') {
        needFullPhone.value = true;
        errorMsg.value = '檢測到同名且末 4 碼相同的志工，請改輸入完整 10 碼手機號碼。';
      } else if (err.code === 'NEED_PIN') {
        needPin.value = true;
        errorMsg.value = err.message || '此帳號具管理／負責人權限，請輸入 4～6 碼 PIN 碼。';
      } else {
        errorMsg.value = err.message;
      }
    } else {
      errorMsg.value = '綁定失敗，請確認網路連線後再試一次。';
    }
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <div class="bind-wrapper">
    <div class="card bind-card">
      <div class="bind-brand">
        <div class="brand-icon">📖</div>
        <div>
          <h1 class="page-title">覺風物資盤點系統</h1>
          <p class="brand-sub">v3.0 志工實名綁定</p>
        </div>
      </div>

      <p class="page-desc">
        首次使用請輸入您的<strong>姓名</strong>與登記的<strong>手機末 4 碼</strong>，驗證一次即可長期免重登。
      </p>

      <div v-if="authStore.authNotice" class="alert alert-warn">
        {{ authStore.authNotice }}
      </div>

      <div v-if="needFullPhone" class="alert alert-info">
        ⚠️ 為確保帳號正確，請於下方欄位輸入您的<strong>完整 10 碼手機號碼</strong>（已保留您的姓名）。
      </div>

      <div v-if="errorMsg" class="alert alert-error">
        {{ errorMsg }}
      </div>

      <form @submit.prevent="handleBind">
        <div class="field">
          <label class="field-label" for="bindName">志工姓名</label>
          <input
            id="bindName"
            v-model="name"
            type="text"
            class="input"
            placeholder="請輸入真實姓名"
            autocomplete="name"
            :disabled="loading"
          />
        </div>

        <div class="field">
          <label class="field-label" for="bindPhone">{{ phoneLabel }}</label>
          <input
            id="bindPhone"
            v-model="phone"
            type="tel"
            inputmode="numeric"
            class="input"
            :placeholder="phonePlaceholder"
            autocomplete="tel"
            :disabled="loading"
          />
        </div>

        <div v-if="needPin" class="field">
          <label class="field-label" for="bindPin">🔒 安全 PIN 碼（4～6 碼）</label>
          <input
            id="bindPin"
            v-model="pin"
            type="password"
            inputmode="numeric"
            maxlength="6"
            autocomplete="off"
            class="input mono"
            placeholder="請輸入 4～6 碼 PIN 碼"
            :disabled="loading"
          />
        </div>

        <button
          type="submit"
          class="btn btn-primary btn-block submit-btn"
          :disabled="loading"
        >
          {{ loading ? '驗證身分中...' : '確認綁定並開始盤點' }}
        </button>
      </form>
    </div>
  </div>
</template>

<style scoped>
.bind-wrapper {
  padding-top: 24px;
}

.bind-card {
  padding: 22px 18px;
}

.bind-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-bottom: 14px;
}

.brand-icon {
  width: 56px;
  height: 56px;
  border-radius: 14px;
  background: var(--primary);
  color: #ffffff;
  font-size: 28px;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.brand-sub {
  font-size: 16px;
  color: var(--text-muted);
  font-weight: 600;
}

.submit-btn {
  margin-top: 6px;
  min-height: 54px;
  font-size: 19px;
}
</style>
