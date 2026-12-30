/**
 * 批次將 maps-raw/ 下各空間之 .DNG / .JPG / .JPEG / .PNG 圖片轉為輕量 WebP，
 * 輸出至 frontend/public/maps/<spaceCode>/。
 * 用法：
 *   node scripts/convert-maps.mjs          # 轉檔全部已設定空間
 *   node scripts/convert-maps.mjs DA-009   # 僅轉檔指定空間
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const sharp = require('../frontend/node_modules/sharp');

const MAX_WIDTH = 1200;

const SPACE_CONFIGS = {
  'DA-004': {
    srcRoot: path.resolve('maps-raw/DA-004/小教室'),
    outDir: path.resolve('frontend/public/maps/DA-004'),
    tasks: [
      { src: '小教室室內圖.png', out: 'floorplan.webp', nearLossless: true },
      { src: '書架藏書區/IMG_0963.DNG', out: 'DA-004-Z01_cover.webp' },
      { src: '書架旁置物櫃/IMG_0972.DNG', out: 'DA-004-Z02_cover.webp' },
      { src: '書架旁置物櫃/638937595174977538.jpg', out: 'DA-004-Z02_02.webp' },
      { src: '書架旁置物櫃/638937595174977538(1).jpg', out: 'DA-004-Z02_03.webp' },
      {
        src: '書架藏書區/IMG_0963.jpg',
        out: 'DA-004-Z03_cover.webp',
        quality: 80,
        extract: { left: 390, top: 2080, width: 3130, height: 810 }
      },
      {
        src: '流理台及下方抽屜櫃子/638952753171005720.jpg',
        out: 'DA-004-Z04_cover.webp',
        quality: 80,
        extract: { left: 0, top: 430, width: 1477, height: 678 }
      },
      { src: '流理台及下方抽屜櫃子/IMG_0970.DNG', out: 'DA-004-Z04_02.webp' },
      { src: '電視牆/IMG_9967.DNG', out: 'DA-004-Z05_cover.webp' },
      { src: '小教室參考瀏覽/IMG_0962.DNG', out: 'ref_01_IMG_0962.webp' },
      { src: '小教室參考瀏覽/IMG_0965.DNG', out: 'ref_02_IMG_0965.webp' },
      { src: '小教室參考瀏覽/IMG_0966.DNG', out: 'ref_03_IMG_0966.webp' },
      { src: '小教室參考瀏覽/IMG_0967.DNG', out: 'ref_04_IMG_0967.webp' },
      { src: '小教室參考瀏覽/IMG_0968.DNG', out: 'ref_05_IMG_0968.webp' },
      { src: '小教室參考瀏覽/IMG_0969.DNG', out: 'ref_06_IMG_0969.webp' }
    ]
  },
  'DA-009': {
    srcRoot: path.resolve('maps-raw/DA-009'),
    outDir: path.resolve('frontend/public/maps/DA-009'),
    tasks: [
      { src: '櫃台後方展示櫃及右方展示櫃.png', out: 'floorplan.webp', nearLossless: true },
      { src: '整體照片.DNG', out: 'ref_01_overall.webp', quality: 75 },
      {
        src: '櫃檯後方展示架及抽屜收納櫃.DNG',
        out: 'DA-009-Z01_cover.webp',
        quality: 75,
        allowSharedSrc: true
      },
      {
        src: '櫃檯後方展示架及抽屜收納櫃.DNG',
        out: 'DA-009-Z02_cover.webp',
        quality: 75,
        allowSharedSrc: true
      },
      { src: '左方收納櫃.DNG', out: 'DA-009-Z02_02.webp', quality: 75 },
      { src: '中間抽屜及收納櫃.DNG', out: 'DA-009-Z02_03.webp', quality: 75 },
      { src: '右方收納櫃.DNG', out: 'DA-009-Z02_04.webp', quality: 75 },
      {
        src: '櫃台右方展示櫃.DNG',
        out: 'DA-009-Z03_cover.webp',
        quality: 48,
        allowSharedSrc: true
      },
      {
        src: '櫃台右方展示櫃.DNG',
        out: 'DA-009-Z04_cover.webp',
        quality: 48,
        allowSharedSrc: true
      }
    ]
  }
};

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

/**
 * 備援：若 sharp 直接解析 DNG 異常，從 DNG 內嵌 JPEG 預覽中擷取最大一張
 */
function extractLargestEmbeddedJpeg(filePath) {
  const buf = fs.readFileSync(filePath);
  const candidates = [];
  for (let i = 0; i < buf.length - 3; i++) {
    if (
      buf[i] === 0xff &&
      buf[i + 1] === 0xd8 &&
      buf[i + 2] === 0xff &&
      (buf[i + 3] === 0xe0 || buf[i + 3] === 0xe1 || buf[i + 3] === 0xdb || buf[i + 3] === 0xc0)
    ) {
      let end = -1;
      for (let j = i + 4; j < Math.min(buf.length - 1, i + 10 * 1024 * 1024); j++) {
        if (buf[j] === 0xff && buf[j + 1] === 0xd9) {
          end = j + 2;
          break;
        }
      }
      if (end > i + 20000) {
        candidates.push({ start: i, size: end - i });
        i = end;
      }
    }
  }
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.size - a.size);
  const best = candidates[0];
  return buf.subarray(best.start, best.start + best.size);
}

async function convertOne(srcRoot, outDir, srcRel, outName, options = {}) {
  const srcPath = path.join(srcRoot, srcRel);
  if (!fs.existsSync(srcPath)) {
    console.warn(`[SKIP] 找不到來源檔案：${srcRel}`);
    return null;
  }
  const outPath = path.join(outDir, outName);
  const webpOpts = options.nearLossless
    ? { quality: 92, nearLossless: true }
    : { quality: options.quality ?? 75 };

  let info;
  const runSharp = (input) => {
    let pipeline = sharp(input).rotate();
    if (options.extract) {
      pipeline = pipeline.extract(options.extract);
    }
    return pipeline
      .resize({ width: MAX_WIDTH, withoutEnlargement: true })
      .webp(webpOpts)
      .toFile(outPath);
  };
  try {
    info = await runSharp(srcPath);
  } catch (err) {
    if (path.extname(srcPath).toLowerCase() === '.dng') {
      const embedded = extractLargestEmbeddedJpeg(srcPath);
      if (!embedded) throw err;
      console.warn(`[FALLBACK] ${srcRel} 改用內嵌 JPEG 預覽`);
      info = await runSharp(embedded);
    } else {
      throw err;
    }
  }

  const stat = fs.statSync(outPath);
  const kb = (stat.size / 1024).toFixed(1);
  console.log(`[OK] ${srcRel} -> ${outName} (${info.width}x${info.height}, ${kb} KB)`);
  return { outName, width: info.width, height: info.height, bytes: stat.size };
}

async function processSpace(spaceCode, cfg) {
  console.log(`\n=== 開始轉檔 ${spaceCode} ===`);
  fs.mkdirSync(cfg.outDir, { recursive: true });

  const seenHashes = new Set();
  let totalBytes = 0;
  let count = 0;

  for (const t of cfg.tasks) {
    const full = path.join(cfg.srcRoot, t.src);
    if (!fs.existsSync(full)) {
      console.warn(`[SKIP] 找不到 ${t.src}`);
      continue;
    }
    if (!t.allowSharedSrc) {
      const h = sha256File(full);
      if (seenHashes.has(h)) {
        console.log(`[DEDUP] 略過完全重複檔案：${t.src}`);
        continue;
      }
      seenHashes.add(h);
    }
    const res = await convertOne(cfg.srcRoot, cfg.outDir, t.src, t.out, {
      nearLossless: t.nearLossless,
      quality: t.quality ?? 75,
      extract: t.extract
    });
    if (res) {
      totalBytes += res.bytes;
      count++;
    }
  }

  console.log(
    `完成 ${spaceCode}：共轉檔 ${count} 張 WebP，總大小 ${(totalBytes / 1024 / 1024).toFixed(2)} MB`
  );
}

async function main() {
  const args = process.argv.slice(2).map((s) => s.trim().toUpperCase()).filter(Boolean);
  const targets = args.length > 0 ? args : Object.keys(SPACE_CONFIGS);

  for (const code of targets) {
    const cfg = SPACE_CONFIGS[code];
    if (!cfg) {
      console.error(`未知的空間代碼：${code}（可用：${Object.keys(SPACE_CONFIGS).join(', ')}）`);
      process.exit(1);
    }
    await processSpace(code, cfg);
  }
}

main().catch((err) => {
  console.error('轉檔失敗：', err);
  process.exit(1);
});
