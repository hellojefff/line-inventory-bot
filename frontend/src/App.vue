<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import TopStatusBar from '@/components/TopStatusBar.vue';

const route = useRoute();
const showTopBar = computed(() => !route.meta.public);
</script>

<template>
  <div class="app-shell">
    <TopStatusBar v-if="showTopBar" />
    <main class="page-container">
      <router-view />
    </main>
  </div>
</template>
