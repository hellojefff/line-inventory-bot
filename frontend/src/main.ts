import { createApp } from 'vue';
import { createPinia } from 'pinia';
import App from './App.vue';
import router from './router';
import { setAuthInvalidHandler } from './api/client';
import { useAuthStore } from './stores/auth';
import './styles/main.css';

const app = createApp(App);
const pinia = createPinia();

app.use(pinia);
app.use(router);

const authStore = useAuthStore();

setAuthInvalidHandler((_code, message) => {
  authStore.clearLocalAuth(message);
  const currentPath = router.currentRoute.value.fullPath;
  if (router.currentRoute.value.path !== '/bind') {
    router.replace({
      path: '/bind',
      query: { redirect: currentPath }
    });
  }
});

// 啟動時若本地已有 Token，於背景驗證是否仍有效或遭管理員停用
if (authStore.token) {
  void authStore.verifySession().then((valid) => {
    if (!valid && router.currentRoute.value.path !== '/bind') {
      router.replace({
        path: '/bind',
        query: { redirect: router.currentRoute.value.fullPath }
      });
    }
  });
}

app.mount('#app');
