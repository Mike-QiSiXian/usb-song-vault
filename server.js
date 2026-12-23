'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { exec, spawn } = require('child_process');

const netease = require('./lib/netease');
const itunes = require('./lib/itunes');
const library = require('./lib/library');
const drives = require('./lib/drives');
const sync = require('./lib/sync');
const { sha1, ensureDir, readJson, writeJsonAtomic, parseRange } = require('./lib/util');

// 绿色版 exe（Node SEA）运行时前端资源内嵌在可执行文件里
let sea = null;
try {
  sea = require('node:sea');
} catch (err) {
  sea = null;
}
const IS_SEA = !!(sea && typeof sea.isSea === 'function' && sea.isSea());

const PORT = Number(process.env.PORT || 5178);
const HOST = process.env.HOST || '127.0.0.1';
// 由桌面客户端启动时传入 --client：窗口全部关闭后自动退出后台服务
const CLIENT_MODE = process.argv.includes('--client') || IS_SEA;
const CLIENT_EXIT_GRACE_MS = 15000;
const CLIENT_STALE_MS = 60000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = path.join(ROOT, 'data', 'cache');
const SEARCH_TTL_MS = 30 * 60 * 1000;

// 绿色版以 GUI 方式运行（双击不弹控制台），日志改写到 data/exe.log
if (IS_SEA) {
  try {
    ensureDir(path.join(ROOT, 'data'));
    const stream = fs.createWriteStream(path.join(ROOT, 'data', 'exe.log'), { flags: 'a' });
    const toFile = (...args) => {
      try {
        stream.write(args.map((item) => String(item)).join(' ') + '\n');
      } catch (err) {
        /* 日志写失败不影响服务 */
      }
    };
    console.log = toFile;
    console.error = toFile;
    console.warn = toFile;
  } catch (err) {
    /* 打不开日志文件时保持控制台输出 */
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
};

// 从检索结果里拿到的条目，用于下载时补全元数据（重启后仍可用）
const uidIndex = new Map();

// 客户端窗口登记表：cid -> 最后活跃时间
const clientSessions = new Map();
let clientExitAt = 0;

function registerClient(cid) {
  if (!CLIENT_MODE || !cid) return;
  clientSessions.set(cid, Date.now());
  if (clientExitAt) {
    clientExitAt = 0;
    console.log('客户端窗口已重新连接，继续运行');
  }
}

function unregisterClient(cid) {
  if (!CLIENT_MODE) return;
  clientSessions.delete(cid);
  if (clientSessions.size === 0 && !clientExitAt) {
    clientExitAt = Date.now() + CLIENT_EXIT_GRACE_MS;
    console.log(
      '客户端窗口已关闭，' + Math.round(CLIENT_EXIT_GRACE_MS / 1000) + ' 秒后自动结束后台服务（重新打开窗口可取消）'
    );
  }
}

// 每 2 秒检查一次：窗口全关且无正在进行的同步任务时退出
setInterval(() => {
  if (!CLIENT_MODE) return;
  const now = Date.now();
  clientSessions.forEach((seen, cid) => {
    if (now - seen > CLIENT_STALE_MS) clientSessions.delete(cid);
  });
  if (!clientExitAt || now < clientExitAt) return;
  if (clientSessions.size > 0) {
    clientExitAt = 0;
    return;
  }
  if (sync.hasActiveJob()) {
    clientExitAt = now + 2000;
    return;
  }
  console.log('客户端已退出，后台服务结束');
  process.exit(0);
}, 2000).unref();

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function sendText(res, status, text) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1e6) req.destroy();
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (err) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

/* ------------------------------ 检索 ------------------------------ */

function cacheFile(keyword, sources, limit) {
  return path.join(CACHE_DIR, sha1(['v3', keyword, sources, limit].join('|')) + '.json');
}

function readSearchCache(keyword, sources, limit) {
  const data = readJson(cacheFile(keyword, sources, limit), null);
  if (!data || !data.payload) return null;
  if (Date.now() - data.savedAt > SEARCH_TTL_MS) return null;
  return data;
}

function writeSearchCache(keyword, sources, limit, payload) {
  ensureDir(CACHE_DIR);
  try {
    writeJsonAtomic(cacheFile(keyword, sources, limit), { savedAt: Date.now(), payload });
  } catch (err) {
    /* 缓存失败不影响检索 */
  }
}

async function searchNetease(keyword, limit) {
  const items = await netease.search(keyword, limit);
  if (items.some((it) => !it.cover)) await netease.fillCovers(items);
  // 可下载性校验与评论数（热度参考）并行，尽量不增加整体等待
  await Promise.all([
    Promise.all(items.map((it) => netease.checkPlayable(it))),
    netease.fillComments(items),
  ]);
  return items;
}

function markDownloaded(results) {
  return results.map((r) => {
    const saved = library.findByUid(r.uid);
    return Object.assign({}, r, { downloaded: !!saved, libraryId: saved ? saved.id : null });
  });
}

// 网易云搜索会在结果中夹带「相关歌曲」（搜晴天会混入江南、十年等），这里按关键词做相关性过滤
function isRelevant(item, keyword) {
  const compactKeyword = keyword.toLowerCase().replace(/[\s,，、/|]+/g, '');
  if (!compactKeyword) return true;
  const hay = ((item.title || '') + ' ' + (item.artist || '')).toLowerCase();
  const compactHay = hay.replace(/[\s,，、/|]+/g, '');
  if (compactHay.includes(compactKeyword)) return true;
  const tokens = keyword
    .toLowerCase()
    .split(/[\s,，、/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return tokens.some((t) => compactHay.includes(t));
}

function filterRelevant(items, keyword) {
  const kept = items.filter((item) => isRelevant(item, keyword));
  return kept.length ? kept : items;
}

function sortPlayableFirst(items) {
  const playable = items.filter((i) => i.playable);
  const rest = items.filter((i) => !i.playable);
  return playable.concat(rest);
}

async function handleSearch(query) {
  const keyword = (query.get('q') || '').trim();
  if (!keyword) throw new Error('请输入要搜索的歌曲名或歌手名');
  const sources = ['all', 'netease', 'itunes'].includes(query.get('sources')) ? query.get('sources') : 'all';
  const limit = Math.min(Math.max(parseInt(query.get('limit') || '20', 10) || 20, 5), 30);
  const refresh = query.get('refresh') === '1';
  const started = Date.now();

  if (!refresh) {
    const cached = readSearchCache(keyword, sources, limit);
    if (cached) {
      cached.payload.results.forEach((r) => uidIndex.set(r.uid, r));
      return {
        query: keyword,
        sources,
        cached: true,
        tookMs: Date.now() - started,
        results: markDownloaded(cached.payload.results),
      };
    }
  }

  const tasks = [];
  if (sources === 'all' || sources === 'netease') tasks.push(searchNetease(keyword, limit).catch(() => []));
  if (sources === 'all' || sources === 'itunes') tasks.push(itunes.search(keyword, Math.min(limit, 15)).catch(() => []));

  const groups = await Promise.all(tasks);
  let neteaseItems = [];
  let itunesItems = [];
  if (sources === 'netease') {
    neteaseItems = groups[0] || [];
  } else if (sources === 'itunes') {
    itunesItems = groups[0] || [];
  } else {
    neteaseItems = groups[0] || [];
    itunesItems = groups[1] || [];
  }

  neteaseItems = filterRelevant(neteaseItems, keyword);
  itunesItems = filterRelevant(itunesItems, keyword);

  // 网易云没有任何可下载曲目时，补一轮「翻唱」检索（翻唱作品多为免费完整音频）
  const playableCount = neteaseItems.filter((i) => i.playable).length;
  if (neteaseItems.length && playableCount < 2) {
    try {
      const extra = await searchNetease(keyword + ' 翻唱', Math.min(limit, 12));
      const seen = new Set(neteaseItems.map((i) => i.uid));
      filterRelevant(extra, keyword).forEach((i) => {
        if (i.playable && !seen.has(i.uid)) {
          i.supplement = true;
          neteaseItems.push(i);
        }
      });
    } catch (err) {
      /* 补充检索失败可忽略 */
    }
  }

  const results = sortPlayableFirst(neteaseItems).concat(itunesItems);
  results.forEach((r) => uidIndex.set(r.uid, r));
  writeSearchCache(keyword, sources, limit, { results });

  return { query: keyword, sources, cached: false, tookMs: Date.now() - started, results: markDownloaded(results) };
}

/* ------------------------------ 下载 ------------------------------ */

async function resolveItemByUid(uid) {
  if (uidIndex.has(uid)) return uidIndex.get(uid);
  const [source, id] = String(uid).split(':');
  if (source === 'netease') {
    const found = await netease.detail(id);
    if (found) {
      uidIndex.set(uid, found);
      return found;
    }
    throw new Error('找不到该曲目，请重新搜索');
  }
  if (source === 'itunes') {
    const res = await fetch('https://itunes.apple.com/lookup?id=' + encodeURIComponent(id));
    const data = await res.json();
    const r = (data.results || [])[0];
    if (!r || !r.previewUrl) throw new Error('找不到该曲目，请重新搜索');
    const item = {
      uid,
      source: 'itunes',
      sourceName: 'iTunes',
      id: String(id),
      title: r.trackName || '未知曲目',
      artist: r.artistName || '未知歌手',
      album: r.collectionName || '',
      durationMs: r.trackTimeMillis || 30000,
      cover: (r.artworkUrl100 || '').replace(/\/\d+x\d+bb\./, '/300x300bb.'),
      preview: true,
      playable: true,
      streamUrl: r.previewUrl,
    };
    uidIndex.set(uid, item);
    return item;
  }
  throw new Error('未知的曲目来源');
}

async function downloadTrack(uid) {
  const item = await resolveItemByUid(uid);
  const existing = library.findByUid(uid);
  if (existing) return { track: existing, duplicate: true };

  let audioUrl;
  if (item.source === 'netease') {
    audioUrl = await netease.resolveAudioUrl(item.id);
  } else {
    audioUrl = item.streamUrl || (await resolveItemByUid(uid)).streamUrl;
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let res;
  try {
    res = await fetch(audioUrl, {
      signal: ctrl.signal,
      headers: {
        Referer: 'https://music.163.com/',
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      },
    });
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) throw new Error('音频下载失败：HTTP ' + res.status);

  return library.saveFromResponse(item, res);
}

/* ------------------------------ 文件/流 ------------------------------ */

function serveFile(req, res, filePath, contentType, cacheControl) {
  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch (err) {
    return sendText(res, 404, 'Not Found');
  }
  const range = parseRange(req.headers.range, stat.size);
  if (range && range.invalid) {
    res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size });
    return res.end();
  }
  const baseHeaders = {
    'Content-Type': contentType || 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Cache-Control': cacheControl || 'public, max-age=3600',
  };
  if (range) {
    const len = range.end - range.start + 1;
    res.writeHead(206, Object.assign(baseHeaders, {
      'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + stat.size,
      'Content-Length': len,
    }));
    fs.createReadStream(filePath, { start: range.start, end: range.end }).pipe(res);
    return;
  }
  res.writeHead(200, Object.assign(baseHeaders, { 'Content-Length': stat.size }));
  fs.createReadStream(filePath).pipe(res);
}

function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const key = rel.replace(/^([/\\])+/, '');

  if (IS_SEA) {
    let buf;
    try {
      buf = Buffer.from(sea.getAsset(key));
    } catch (err) {
      console.error('[静态资源] 未找到内嵌资源：' + key + ' / ' + err.message);
      return sendText(res, 404, 'Not Found');
    }
    const ext = path.extname(key).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
    });
    return res.end(req.method === 'HEAD' ? undefined : buf);
  }

  const filePath = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!filePath.startsWith(PUBLIC_DIR)) return sendText(res, 403, 'Forbidden');
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) return sendText(res, 404, 'Not Found');
  const ext = path.extname(filePath).toLowerCase();
  // 页面/脚本/样式不缓存，避免改了前端还看到旧界面；图片等静态资源仍可缓存
  const cacheControl = ['.html', '.js', '.css', '.ico'].includes(ext) ? 'no-store' : 'public, max-age=3600';
  serveFile(req, res, filePath, MIME[ext], cacheControl);
}

// 代理在线音频（试听用），支持 Range 以便拖动进度
async function proxyAudio(req, res, target) {
  let url;
  try {
    url = /^https?:\/\//i.test(target) ? target : 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(target) + '.mp3';
  } catch (err) {
    return sendText(res, 400, 'Bad Request');
  }
  const headers = {
    Referer: 'https://music.163.com/',
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  };
  if (req.headers.range) headers.Range = req.headers.range;
  try {
    const upstream = await fetch(url, { headers, redirect: 'follow' });
    const ctype = upstream.headers.get('content-type') || '';
    if (!ctype.includes('audio')) {
      return sendJson(res, 404, { error: '该曲目无免费音频（可能需要会员或已下架）' });
    }
    // 统一成浏览器可直接解码的 MIME（iTunes 返回 audio/x-m4p）
    const outType = /m4p|mp4|aac/i.test(ctype) ? 'audio/mp4' : 'audio/mpeg';
    const outHeaders = {
      'Content-Type': outType,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    };
    ['content-length', 'content-range'].forEach((k) => {
      const v = upstream.headers.get(k);
      if (v) outHeaders[k === 'content-length' ? 'Content-Length' : 'Content-Range'] = v;
    });
    res.writeHead(upstream.status === 206 ? 206 : 200, outHeaders);
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch (err) {
    if (!res.headersSent) sendJson(res, 502, { error: '拉取音频失败：' + err.message });
    else res.end();
  }
}

/* ------------------------------ 路由 ------------------------------ */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname;

  try {
    if (pathname === '/api/client/open' && req.method === 'POST') {
      const body = await readBody(req);
      registerClient(body.cid);
      return sendJson(res, 200, { ok: true, clientMode: CLIENT_MODE });
    }

    if (pathname === '/api/client/ping' && req.method === 'POST') {
      const body = await readBody(req);
      registerClient(body.cid);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/client/close' && req.method === 'POST') {
      const body = await readBody(req);
      unregisterClient(body.cid);
      return sendJson(res, 200, { ok: true });
    }

    if (pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, library: library.stats() });
    }

    if (pathname === '/api/search' && req.method === 'GET') {
      return sendJson(res, 200, await handleSearch(url.searchParams));
    }

    if (pathname === '/api/download' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.uid) return sendJson(res, 400, { error: '缺少曲目标识 uid' });
      const result = await downloadTrack(body.uid);
      return sendJson(res, 200, {
        track: result.track,
        duplicate: result.duplicate,
        library: library.stats(),
      });
    }

    if (pathname === '/api/library/scan' && req.method === 'POST') {
      const result = library.scanDirectory();
      return sendJson(res, 200, {
        ok: true,
        added: result.added,
        removed: result.removed,
        tracks: library.list(''),
        stats: library.stats(),
      });
    }

    if (pathname === '/api/library' && req.method === 'GET') {
      return sendJson(res, 200, {
        tracks: library.list(url.searchParams.get('q') || ''),
        stats: library.stats(),
      });
    }

    if (pathname.startsWith('/api/library/') && req.method === 'DELETE') {
      const id = pathname.split('/').pop();
      const removed = library.remove(id);
      if (!removed) return sendJson(res, 404, { error: '曲库中没有这首歌' });
      return sendJson(res, 200, { ok: true, removed, stats: library.stats() });
    }

    if (pathname.startsWith('/api/stream/') && req.method === 'GET') {
      const id = pathname.split('/').pop();
      const track = library.findById(id);
      if (!track) return sendText(res, 404, 'Not Found');
      const filePath = path.join(library.LIB_DIR, track.file);
      return serveFile(req, res, filePath, MIME[path.extname(filePath).toLowerCase()] || 'audio/mpeg');
    }

    if (pathname === '/api/preview' && req.method === 'GET') {
      const target = url.searchParams.get('url');
      const uid = url.searchParams.get('uid');
      if (uid) {
        const item = await resolveItemByUid(uid);
        if (item.source === 'itunes') return proxyAudio(req, res, item.streamUrl);
        return proxyAudio(req, res, item.id);
      }
      if (!target) return sendText(res, 400, 'Bad Request');
      return proxyAudio(req, res, target);
    }

    if (pathname === '/api/drives' && req.method === 'GET') {
      return sendJson(res, 200, { drives: await drives.listDrives() });
    }

    if (pathname === '/api/sync' && req.method === 'POST') {
      const body = await readBody(req);
      if (!body.drive) return sendJson(res, 400, { error: '请选择目标磁盘' });
      const list = await drives.listDrives();
      const target = list.find((d) => d.id === body.drive);
      if (!target) return sendJson(res, 400, { error: '目标磁盘不存在，请重新选择' });
      if (!target.ready) return sendJson(res, 400, { error: '该磁盘未插入介质（容量为 0），请插入 U 盘后重试' });

      const tracks = library.list().map((t) => ({
        title: t.title,
        artist: t.artist,
        fileName: path.basename(t.file),
        srcPath: path.join(library.LIB_DIR, t.file),
        size: t.size || 0,
      }));
      if (!tracks.length) return sendJson(res, 400, { error: '曲库为空，先下载几首歌再同步' });

      const needBytes = tracks.reduce((sum, t) => sum + t.size, 0);
      if (target.freeBytes && needBytes > target.freeBytes) {
        return sendJson(res, 400, {
          error: 'U 盘空间不足：需要 ' + Math.ceil(needBytes / 1048576) + ' MB，剩余 ' + Math.floor(target.freeBytes / 1048576) + ' MB',
        });
      }

      const job = sync.startSync(tracks, target.id, body.folder);
      return sendJson(res, 200, { job });
    }

    if (pathname.startsWith('/api/sync/') && req.method === 'GET') {
      const job = sync.getJob(pathname.split('/').pop());
      if (!job) return sendJson(res, 404, { error: '同步任务不存在或已过期' });
      return sendJson(res, 200, { job });
    }

    if (pathname === '/api/normalize' && req.method === 'POST') {
      const result = await library.normalizeAll();
      return sendJson(res, 200, { result, stats: library.stats(), tracks: library.list() });
    }

    if (pathname === '/api/open-folder' && req.method === 'POST') {
      ensureDir(library.LIB_DIR);
      if (process.platform === 'win32') {
        exec('explorer "' + library.LIB_DIR + '"');
      } else if (process.platform === 'darwin') {
        exec('open "' + library.LIB_DIR + '"');
      } else {
        exec('xdg-open "' + library.LIB_DIR + '"');
      }
      return sendJson(res, 200, { ok: true, dir: library.LIB_DIR });
    }

    // 本地封面静态资源
    if (pathname.startsWith('/covers/')) {
      const name = path.basename(decodeURIComponent(pathname));
      const filePath = path.join(library.COVER_DIR, name);
      return serveFile(req, res, filePath, MIME[path.extname(filePath).toLowerCase()] || 'image/jpeg');
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }

    return sendJson(res, 405, { error: 'Method Not Allowed' });
  } catch (err) {
    const message = err && err.message ? err.message : '服务器内部错误';
    if (!res.headersSent) sendJson(res, 500, { error: message });
    else res.end();
  }
});

ensureDir(library.LIB_DIR);
ensureDir(library.COVER_DIR);
ensureDir(CACHE_DIR);

// 启动时把手动拷进 library 目录的音频补登记进曲库
try {
  const scanned = library.scanDirectory();
  if (scanned.added) console.log('已从 library 目录导入本地歌曲 ' + scanned.added + ' 首');
} catch (err) {
  console.error('扫描 library 目录失败：' + err.message);
}

// 绿色版双击启动后自动打开应用窗口（无地址栏、默认最大化）
function findBrowserExe() {
  const bases = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
  const relatives = ['Microsoft\\Edge\\Application\\msedge.exe', 'Google\\Chrome\\Application\\chrome.exe'];
  for (const rel of relatives) {
    for (const base of bases) {
      const candidate = path.join(base, rel);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return null;
}

function openClientWindow() {
  const target = 'http://' + HOST + ':' + PORT;
  const browser = findBrowserExe();
  try {
    if (!browser) {
      spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore' }).unref();
      return;
    }
    const profileDir = path.join(ROOT, 'data', 'app-profile');
    ensureDir(profileDir);
    spawn(
      browser,
      [
        '--app=' + target,
        '--start-maximized',
        '--user-data-dir=' + profileDir,
        '--no-first-run',
        '--no-default-browser-check',
      ],
      { detached: true, stdio: 'ignore' }
    ).unref();
    console.log('已打开客户端窗口: ' + target);
  } catch (err) {
    console.error('打开客户端窗口失败：' + err.message);
  }
}

server.on('error', (err) => {
  if (err && err.code === 'EADDRINUSE' && IS_SEA) {
    // 已经有一份在运行：只把窗口叫出来，本次进程直接退出
    openClientWindow();
    setTimeout(() => process.exit(0), 2000);
    return;
  }
  console.error('服务启动失败：' + (err && err.message ? err.message : err));
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  U盘歌库 已启动');
  console.log('  访问地址:  http://' + HOST + ':' + PORT);
  console.log('  下载目录:  ' + library.LIB_DIR);
  if (IS_SEA) {
    console.log('  运行模式:  绿色版 exe（前端资源内嵌）');
    ['index.html', 'app.js', 'style.css'].forEach((name) => {
      let size = -1;
      try {
        size = Buffer.from(sea.getAsset(name)).length;
      } catch (err) {
        size = -1;
      }
      console.log('  内嵌资源:  ' + name + ' -> ' + (size < 0 ? '缺失' : size + ' 字节'));
    });
  }
  console.log('  停止服务:  Ctrl + C');
  console.log('');

  // 绿色版：双击 exe 就把应用窗口带出来
  if (IS_SEA) openClientWindow();
});
