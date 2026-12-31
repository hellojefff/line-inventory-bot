import { createRouter, createWebHashHistory } from 'vue-router';
import BindView from '@/views/BindView.vue';
import LocationPickerView from '@/views/LocationPickerView.vue';
import StocktakeView from '@/views/StocktakeView.vue';
import InboundView from '@/views/InboundView.vue';
import HotspotEditorView from '@/views/HotspotEditorView.vue';
import ReportsView from '@/views/ReportsView.vue';
import { TOKEN_STORAGE_KEY } from '@/api/client';
import { useAuthStore } from '@/stores/auth';

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      redirect: '/locations'
    },
    {
      path: '/bind',
      name: 'bind',
      component: BindView,
      meta: { public: true, title: '志工實名綁定' }
    },
    {
      path: '/locations',
      name: 'locations',
      component: LocationPickerView,
      meta: { title: '選擇盤點格位' }
    },
    {
      path: '/stocktake',
      name: 'stocktake',
      component: StocktakeView,
      meta: { title: '格位批次盤點' }
    },
    {
      path: '/inbound',
      name: 'inbound',
      component: InboundView,
      meta: { title: '零庫存雙照建檔' }
    },
    {
      path: '/reports',
      name: 'reports',
      component: ReportsView,
      meta: { title: '盤點進度統計報表' }
    },
    {
      path: '/admin/hotspot-editor',
      name: 'hotspot-editor',
      component: HotspotEditorView,
      meta: { title: '管理員熱區框選工具', requiresAdmin: true }
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/locations'
    }
  ]
});

router.beforeEach((to) => {
  const hasToken = Boolean(localStorage.getItem(TOKEN_STORAGE_KEY));
  if (!to.meta.public && !hasToken) {
    return {
      path: '/bind',
      query: { redirect: to.fullPath }
    };
  }
  if (to.path === '/bind' && hasToken) {
    const redirect =
      typeof to.query.redirect === 'string' && to.query.redirect.startsWith('/')
        ? to.query.redirect
        : '/locations';
    return redirect;
  }
  if (to.meta.requiresAdmin) {
    const authStore = useAuthStore();
    if (!authStore.isAdmin) {
      authStore.setPermissionNotice(
        '⚠️ 權限不足：「熱區框選工具」僅限系統管理員（admin）存取。'
      );
      return '/locations';
    }
  }
  return true;
});

router.afterEach((to) => {
  const title = to.meta.title ? `${String(to.meta.title)}｜覺風盤點` : '覺風盤點';
  document.title = title;
});

export default router;
