'use strict';

// ccMixter 公开 API：Creative Commons 授权的音乐与翻唱 remix，不需要密钥。
//   /api/query?f=json&dataview=files&limit=N&search=关键词   检索
//   /api/query?f=json&ids=<upload_id>                     按 id 取详情（服务重启后补全下载元数据）
// 音频直链在 files[].download_url；该站有防盗链，必须带 ccMixter 自己的 Referer，否则 403。
// 时长在 files[].file_format_info.ps（如 "4:39"）。这里只收 mp3，保证车机能直接放。

const https = require('https');

const API = 'https://ccmixter.org/api/query';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

// 该站会把整份 JSON 再塞进 X-JSON 响应头（几十 KB），
// Node 默认 16KB 的响应头上限会直接报错（UND_ERR_HEADERS_OVERFLOW），
// 所以这里用 core https 并放宽 maxHeaderSize，而不是全局 fetch。
function requestText(url, timeoutMs) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': UA, Accept: '*/*' }, maxHeaderSize: 512 * 1024, timeout: timeoutMs },
      (res) => {
        if (res.statusCode < 200 || res.statusCode >= 300) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('请求超时')));
    req.on('error', reject);
  });
}

async function fetchJson(url, timeoutMs) {
  const text = await requestText(url, timeoutMs);
  return JSON.parse(text);
}

// "4:39" / "1:02:03" -> 毫秒
function parseDuration(ps) {
  if (!ps) return 0;
  const parts = String(ps).split(':');
  const nums = parts.map((p) => parseInt(p, 10));
  if (!nums.length || nums.some((n) => !isFinite(n))) return 0;
  return nums.reduce((acc, n) => acc * 60 + n, 0) * 1000;
}

function pickMp3(upload) {
  const files = (upload && upload.files) || [];
  return (
    files.find((f) => {
      if (!f || !f.download_url) return false;
      if (f.file_is_remote === 1) return false;
      const info = f.file_format_info || {};
      return (info.mime_type || '').includes('mpeg') || /\.mp3(\?|$)/i.test(f.download_url);
    }) || null
  );
}

function normalize(upload) {
  const file = pickMp3(upload);
  if (!file) return null;
  const extra = upload.upload_extra || {};
  return {
    uid: 'ccmixter:' + upload.upload_id,
    source: 'ccmixter',
    sourceName: 'ccMixter',
    id: String(upload.upload_id),
    title: upload.upload_name ? String(upload.upload_name) : '未知曲目',
    artist: upload.user_real_name || upload.user_name || '未知歌手',
    album: '',
    durationMs: parseDuration(file.file_format_info && file.file_format_info.ps),
    cover: '',
    preview: false,
    playable: true,
    sizeBytes: file.file_rawsize || 0,
    streamUrl: file.download_url,
    popularity: null,
    comments: typeof extra.num_reviews === 'number' ? extra.num_reviews : null,
    plays: null,
    // 作品标签（含系统标签），用于相关性判断：标题里没有关键词、但标签命中的也算相关
    tags: [extra.usertags, extra.systags].filter(Boolean).join(','),
  };
}

// 该站返回体积偏大时会直接 502（后端限制），dataview=files 只带必要字段、体积小得多
const MAX_RESULTS = 6;

async function search(keyword, limit = 20, offset = 0) {
  const query = encodeURIComponent(keyword);
  const base = API + '?f=json&dataview=files&limit=' + Math.min(limit, MAX_RESULTS) + '&offset=' + offset + '&';
  // tags 是按标签精确匹配，比 search（偏按时间排序）更贴题；search 只作为补充
  const attempts = ['tags=' + query, 'search=' + query];
  let lastError = null;
  for (const part of attempts) {
    try {
      const data = await fetchJson(base + part, 8000);
      const list = Array.isArray(data) ? data : data && data.upload_id ? [data] : [];
      const items = list.map(normalize).filter(Boolean);
      if (items.length) return items;
    } catch (err) {
      lastError = err;
    }
  }
  if (lastError) throw lastError;
  return [];
}

async function detail(id) {
  const data = await fetchJson(API + '?f=json&ids=' + encodeURIComponent(id), 12000);
  const list = Array.isArray(data) ? data : data && data.upload_id ? [data] : [];
  return list.map(normalize).filter(Boolean)[0] || null;
}

module.exports = { search, detail };
