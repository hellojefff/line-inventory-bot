<script setup lang="ts">
import { ref, watch } from 'vue';

const props = withDefaults(
  defineProps<{
    src?: string;
    alt?: string;
    size?: 'sm' | 'md';
  }>(),
  {
    src: '',
    alt: '書籍封面',
    size: 'md'
  }
);

const failed = ref(false);

watch(
  () => props.src,
  () => {
    failed.value = false;
  }
);

function handleError() {
  failed.value = true;
}

function openFull() {
  if (props.src && !failed.value) {
    window.open(props.src, '_blank', 'noopener,noreferrer');
  }
}
</script>

<template>
  <img
    v-if="src && !failed"
    :src="src"
    :alt="alt"
    class="book-thumb"
    :class="`thumb-${size}`"
    loading="lazy"
    @error="handleError"
    @click="openFull"
  />
  <div
    v-else
    class="book-thumb book-thumb-placeholder"
    :class="`thumb-${size}`"
    :aria-label="alt"
  >
    <span class="placeholder-icon">📖</span>
    <span v-if="size === 'md'" class="placeholder-text">無封面</span>
  </div>
</template>

<style scoped>
.book-thumb {
  flex-shrink: 0;
  object-fit: cover;
  border-radius: 8px;
  border: 1px solid #cbd5e1;
  background: #f1f5f9;
}

.thumb-md {
  width: 66px;
  height: 90px;
  cursor: pointer;
}

.thumb-sm {
  width: 48px;
  height: 64px;
}

.book-thumb-placeholder {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  color: #64748b;
  background: #f8fafc;
  cursor: default;
}

.placeholder-icon {
  font-size: 24px;
  line-height: 1;
}

.placeholder-text {
  font-size: 12px;
  margin-top: 4px;
  font-weight: 600;
}
</style>
