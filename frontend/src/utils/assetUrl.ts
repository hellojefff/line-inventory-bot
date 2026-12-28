/**
 * 將相對於 public/ 的靜態資源路徑（如 "maps/DA-004/floorplan.webp"）
 * 安全解析為相容 Vite base: './' 與任何子路徑部署的網址。
 */
export function resolvePublicAssetUrl(relativePath: string): string {
  if (!relativePath) return '';
  if (/^(https?:|data:|blob:)/i.test(relativePath)) {
    return relativePath;
  }
  const clean = relativePath.replace(/^\/+/, '');
  const base = import.meta.env.BASE_URL || './';
  return `${base}${clean}`;
}
