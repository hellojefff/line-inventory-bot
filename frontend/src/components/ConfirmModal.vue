<script setup lang="ts">
withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    message?: string;
    confirmText?: string;
    cancelText?: string;
    danger?: boolean;
    loading?: boolean;
  }>(),
  {
    message: '',
    confirmText: '確定',
    cancelText: '取消',
    danger: false,
    loading: false
  }
);

const emit = defineEmits<{
  confirm: [];
  cancel: [];
}>();
</script>

<template>
  <div v-if="open" class="modal-overlay" role="dialog" aria-modal="true">
    <div class="modal-panel" :class="{ 'modal-danger': danger }">
      <h3 class="section-title" :class="{ 'text-danger': danger }">{{ title }}</h3>
      <p v-if="message" class="confirm-msg">{{ message }}</p>
      <slot />
      <div class="btn-row modal-actions">
        <button
          type="button"
          class="btn btn-outline flex-1"
          :disabled="loading"
          @click="emit('cancel')"
        >
          {{ cancelText }}
        </button>
        <button
          type="button"
          class="btn flex-1"
          :class="danger ? 'btn-danger' : 'btn-primary'"
          :disabled="loading"
          @click="emit('confirm')"
        >
          {{ loading ? '處理中...' : confirmText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-danger {
  border: 2px solid var(--danger);
}

.text-danger {
  color: var(--danger);
}

.confirm-msg {
  font-size: 16px;
  color: var(--text);
  margin-bottom: 14px;
  line-height: 1.5;
}

.modal-actions {
  margin-top: 16px;
}

.flex-1 {
  flex: 1;
}
</style>
