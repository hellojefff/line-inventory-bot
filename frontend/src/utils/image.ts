export interface CompressedImageResult {
  base64: string;
  mimeType: 'image/jpeg';
  previewUrl: string;
  approxBytes: number;
}

const DEFAULT_MAX_WIDTH = 900;
const DEFAULT_QUALITY = 0.65;
export const MAX_DUAL_BASE64_BYTES = Math.floor(1.5 * 1024 * 1024);

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('讀取照片失敗，請重新拍攝'));
    reader.readAsDataURL(file);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('解析照片失敗，請重新拍攝'));
    img.src = src;
  });
}

/**
 * 沿用舊版 Index.html 的瀏覽器端 Canvas 壓縮（最大寬度 900px、JPEG 品質 0.65），輸出純 Base64
 */
export async function compressImageToBase64(
  file: File,
  maxWidth = DEFAULT_MAX_WIDTH,
  quality = DEFAULT_QUALITY
): Promise<CompressedImageResult> {
  const dataUrl = await readFileAsDataUrl(file);
  const img = await loadImage(dataUrl);

  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;

  if (width > maxWidth) {
    height = Math.round((height * maxWidth) / width);
    width = maxWidth;
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('裝置不支援圖片壓縮，請更換瀏覽器重試');
  }
  ctx.drawImage(img, 0, 0, width, height);

  const outputDataUrl = canvas.toDataURL('image/jpeg', quality);
  const base64 = outputDataUrl.split(',')[1] || '';

  return {
    base64,
    mimeType: 'image/jpeg',
    previewUrl: outputDataUrl,
    approxBytes: base64.length
  };
}

/**
 * 檢查雙照總 Base64 大小是否超過 1.5 MB（避免觸發 GAS 逾時）
 */
export function checkDualPayloadSize(coverBase64: string, innerBase64: string): {
  totalBytes: number;
  exceedsLimit: boolean;
} {
  const totalBytes = (coverBase64?.length || 0) + (innerBase64?.length || 0);
  return {
    totalBytes,
    exceedsLimit: totalBytes > MAX_DUAL_BASE64_BYTES
  };
}
