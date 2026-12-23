'use strict';

// 生成应用图标：音符 + 品牌渐变圆角方块
// 输出：public/favicon.ico（供页面/窗口标题使用）、assets/app.ico（供 exe 图标使用）、assets/app-icon.png（预览）
// 用法：node build/make-icon.js

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');
const SIZE = 512;
const SS = 3; // 超采样倍数，用于抗锯齿
const BIG = SIZE * SS;

const C1 = [0x35, 0xe0, 0xb0]; // --accent
const C2 = [0x7c, 0x9c, 0xff]; // --accent-2

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mix(c1, c2, t) {
  return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
}

// 圆角矩形（含抗锯齿的覆盖率用超采样实现，这里只做内外判断）
function insideRoundedRect(x, y, w, h, r) {
  const rx = Math.min(Math.max(x, r), w - r);
  const ry = Math.min(Math.max(y, r), h - r);
  const dx = x - rx;
  const dy = y - ry;
  return dx * dx + dy * dy <= r * r;
}

function insideEllipse(x, y, cx, cy, rx, ry, rotate) {
  const cos = Math.cos(rotate);
  const sin = Math.sin(rotate);
  const px = x - cx;
  const py = y - cy;
  const ex = px * cos + py * sin;
  const ey = -px * sin + py * cos;
  return (ex * ex) / (rx * rx) + (ey * ey) / (ry * ry) <= 1;
}

// 二次贝塞尔采样
function quad(p0, p1, p2, t) {
  const mt = 1 - t;
  return [
    mt * mt * p0[0] + 2 * mt * t * p1[0] + t * t * p2[0],
    mt * mt * p0[1] + 2 * mt * t * p1[1] + t * t * p2[1],
  ];
}

function insidePolygon(x, y, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const xi = points[i][0];
    const yi = points[i][1];
    const xj = points[j][0];
    const yj = points[j][1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function main() {
  const w = BIG;
  const h = BIG;
  const buf = Buffer.alloc(w * h * 4);

  const radius = 0.225 * w;
  const noteColor = [255, 255, 255];
  const shadow = [10, 18, 26];

  // 音符几何（以 512 坐标系定义，再按超采样放大）
  const k = SS;
  const head = { cx: 192 * k, cy: 366 * k, rx: 74 * k, ry: 54 * k, rot: (-20 * Math.PI) / 180 };
  const stem = { x0: 246 * k, x1: 272 * k, y0: 150 * k, y1: 372 * k };
  const flagOuter = [
    [272 * k, 150 * k],
    [392 * k, 196 * k],
    [352 * k, 292 * k],
  ];
  const flagInner = [
    [352 * k, 292 * k],
    [312 * k, 288 * k],
    [272 * k, 272 * k],
  ];

  const flagPoints = [];
  for (let i = 0; i <= 32; i += 1) flagPoints.push(quad(flagOuter[0], flagOuter[1], flagOuter[2], i / 32));
  // 内缘沿符干收回，形成厚实的旗面（小尺寸下仍有体积感）
  for (let i = 0; i <= 20; i += 1) flagPoints.push(quad(flagInner[0], flagInner[1], flagInner[2], i / 20));

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const idx = (y * w + x) * 4;
      if (!insideRoundedRect(x + 0.5, y + 0.5, w, h, radius)) {
        buf[idx + 3] = 0;
        continue;
      }

      // 背景渐变：左上 -> 右下
      const t = Math.min(1, Math.max(0, (x / w) * 0.55 + (y / h) * 0.65 - 0.1));
      const bg = mix(C1, C2, t);

      // 顶部高光，增加质感
      const gloss = Math.max(0, 1 - y / (h * 0.55)) * 0.18;

      let r = bg[0] + (255 - bg[0]) * gloss;
      let g = bg[1] + (255 - bg[1]) * gloss;
      let b = bg[2] + (255 - bg[2]) * gloss;

      const inHead = insideEllipse(x + 0.5, y + 0.5, head.cx, head.cy, head.rx, head.ry, head.rot);
      const inStem =
        x + 0.5 >= stem.x0 && x + 0.5 <= stem.x1 && y + 0.5 >= stem.y0 && y + 0.5 <= stem.y1;
      const inFlag = insidePolygon(x + 0.5, y + 0.5, flagPoints);

      if (inHead || inStem || inFlag) {
        r = noteColor[0];
        g = noteColor[1];
        b = noteColor[2];
      }

      // 底部轻微压暗，避免与浅色任务栏糊在一起
      const bottom = Math.max(0, (y / h - 0.72)) * 0.35;
      r = r * (1 - bottom) + shadow[0] * bottom * 0.35;
      g = g * (1 - bottom) + shadow[1] * bottom * 0.35;
      b = b * (1 - bottom) + shadow[2] * bottom * 0.35;

      buf[idx] = Math.round(r);
      buf[idx + 1] = Math.round(g);
      buf[idx + 2] = Math.round(b);
      buf[idx + 3] = 255;
    }
  }

  // 超采样下采样到 512
  const base = downsample(buf, w, h, SIZE);

  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const images = sizes.map((size) => ({ size, png: encodePng(resize(base, SIZE, size), size) }));

  const ico = buildIco(images);
  const publicDir = path.join(ROOT, 'public');
  const assetDir = path.join(ROOT, 'assets');
  fs.mkdirSync(assetDir, { recursive: true });

  fs.writeFileSync(path.join(publicDir, 'favicon.ico'), ico);
  fs.writeFileSync(path.join(publicDir, 'icon-32.png'), encodePng(resize(base, SIZE, 32), 32));
  fs.writeFileSync(path.join(publicDir, 'icon-512.png'), encodePng(base, SIZE));
  fs.writeFileSync(path.join(assetDir, 'app-icon.png'), encodePng(base, SIZE));

  console.log('已生成图标：');
  console.log('  public/favicon.ico（' + ico.length + ' 字节，含 ' + sizes.join('/') + '）');
  console.log('  public/icon-32.png、public/icon-512.png（Chromium 窗口图标优先用 PNG）');
  console.log('  assets/app-icon.png（预览）');
}

// 按块平均下采样
function downsample(src, sw, sh, target) {
  const scale = sw / target;
  const out = Buffer.alloc(target * target * 4);
  for (let y = 0; y < target; y += 1) {
    for (let x = 0; x < target; x += 1) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      const y0 = Math.floor(y * scale);
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * scale));
      const x0 = Math.floor(x * scale);
      const x1 = Math.max(x0 + 1, Math.floor((x + 1) * scale));
      for (let yy = y0; yy < y1; yy += 1) {
        for (let xx = x0; xx < x1; xx += 1) {
          const i = (yy * sw + xx) * 4;
          const alpha = src[i + 3] / 255;
          r += src[i] * alpha;
          g += src[i + 1] * alpha;
          b += src[i + 2] * alpha;
          a += alpha;
          n += 1;
        }
      }
      const o = (y * target + x) * 4;
      if (a > 0) {
        out[o] = Math.round(r / a);
        out[o + 1] = Math.round(g / a);
        out[o + 2] = Math.round(b / a);
        out[o + 3] = Math.round((a / n) * 255);
      }
    }
  }
  return out;
}

function resize(src, from, to) {
  if (from === to) return src;
  return downsample(src, from, from, to);
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(rgba, size) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y += 1) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildIco(images) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(0, 0);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(images.length, 4);

  const entries = [];
  let offset = 6 + images.length * 16;
  images.forEach((img) => {
    const entry = Buffer.alloc(16);
    entry[0] = img.size >= 256 ? 0 : img.size;
    entry[1] = img.size >= 256 ? 0 : img.size;
    entry[2] = 0;
    entry[3] = 0;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(img.png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += img.png.length;
    entries.push(entry);
  });

  return Buffer.concat([header, ...entries, ...images.map((img) => img.png)]);
}

main();
