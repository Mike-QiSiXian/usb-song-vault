'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');

const netease = require('./lib/netease');
const itunes = require('./lib/itunes');
const audius = require('./lib/audius');
const ccmixter = require('./lib/ccmixter');
const library = require('./lib/library');
const playlist = require('./lib/playlist');
const playlistStore = require('./lib/playlist-store');
const lyrics = require('./lib/lyrics');
const desktopLyrics = require('./lib/desktop-lyrics');

// 桌面歌词的事件订阅者（页面打开时会连上来，歌词窗里的按钮动作通过它推给页面）
const dlClients = new Set();
const drives = require('./lib/drives');
const sync = require('./lib/sync');
const update = require('./lib/update');
const { sha1, ensureDir, readJson, writeJsonAtomic, parseRange } = require('./lib/util');

// 绿色版 exe（Node SEA）运行时前端资源内嵌在可执行文件里
let sea = null;
try {
  sea = require('node:sea');
} catch (err) {
  sea = null;
}
const IS_SEA = !!(sea && typeof sea.isSea === 'function' && sea.isSea());

const APP_ID = 'usb-song-vault';
// 默认端口；被占用时自动顺延到后面的空闲端口，绝不结束别的进程
const DEFAULT_PORT = Number(process.env.PORT || 5178);
const PORT_SCAN_LIMIT = 20;
let runtimePort = DEFAULT_PORT;
const HOST = process.env.HOST || '127.0.0.1';
// 由桌面客户端启动时传入 --client：窗口全部关闭后自动退出后台服务
const CLIENT_MODE = process.argv.includes('--client') || IS_SEA;
const CLIENT_EXIT_GRACE_MS = 15000;
const CLIENT_STALE_MS = 60000;
const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const CACHE_DIR = path.join(ROOT, 'data', 'cache');
const SEARCH_TTL_MS = 30 * 60 * 1000;
// 音源展示名，用于检索失败时给前端提示
const SOURCE_LABELS = { netease: '网易云', audius: 'Audius', ccmixter: 'ccMixter', itunes: 'iTunes' };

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
// 程序窗口全关时先把桌面歌词收起来（留一点余量，刷新页面时不至于闪一下）；
// 宽限期内重新打开窗口会自动恢复，真的退出了就由退出时的清理把歌词窗进程一起结束
const LYRICS_PAUSE_DELAY_MS = 1500;
let lyricsPauseTimer = 0;
let lyricsPausedForExit = false;

function scheduleLyricsPause() {
  if (lyricsPauseTimer) return;
  lyricsPauseTimer = setTimeout(() => {
    lyricsPauseTimer = 0;
    if (clientSessions.size > 0) return;
    if (!desktopLyrics.snapshot().config.enabled) return;
    lyricsPausedForExit = true;
    desktopLyrics.updateConfig({ enabled: false }, runtimePort);
  }, LYRICS_PAUSE_DELAY_MS);
  if (lyricsPauseTimer.unref) lyricsPauseTimer.unref();
}

function cancelLyricsPause() {
  if (lyricsPauseTimer) {
    clearTimeout(lyricsPauseTimer);
    lyricsPauseTimer = 0;
  }
  if (!lyricsPausedForExit) return;
  lyricsPausedForExit = false;
  desktopLyrics.updateConfig({ enabled: true }, runtimePort);
  console.log('客户端窗口已重新连接，桌面歌词已恢复显示');
}

function registerClient(cid) {
  if (!CLIENT_MODE || !cid) return;
  clientSessions.set(cid, Date.now());
  cancelLyricsPause();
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
    // 程序窗口都关了，桌面上不该只剩歌词：稍等一下就把歌词收起来
    scheduleLyricsPause();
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

function sendJson(res, status, data, extraHeaders) {
  const body = JSON.stringify(data);
  res.writeHead(
    status,
    Object.assign(
      {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        'Cache-Control': 'no-store',
      },
      extraHeaders || {}
    )
  );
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

const SEARCH_ORDER = ['netease', 'audius', 'ccmixter', 'itunes'];
const SEARCH_MAX_OFFSET = 200;

function cacheFile(keyword, sources, limit, offset) {
  return path.join(CACHE_DIR, sha1(['v5', keyword, sources, limit, offset].join('|')) + '.json');
}

function readSearchCache(keyword, sources, limit, offset) {
  const data = readJson(cacheFile(keyword, sources, limit, offset), null);
  if (!data || !data.payload) return null;
  if (Date.now() - data.savedAt > SEARCH_TTL_MS) return null;
  return data;
}

function writeSearchCache(keyword, sources, limit, offset, payload) {
  ensureDir(CACHE_DIR);
  try {
    writeJsonAtomic(cacheFile(keyword, sources, limit, offset), { savedAt: Date.now(), payload });
  } catch (err) {
    /* 缓存失败不影响检索 */
  }
}

async function searchNetease(keyword, limit, offset) {
  const items = await netease.search(keyword, limit, offset);
  if (items.some((it) => !it.cover)) await netease.fillCovers(items);
  // 可下载性校验与评论数（热度参考）并行，尽量不增加整体等待
  await Promise.all([
    Promise.all(items.map((it) => netease.checkPlayable(it))),
    netease.fillComments(items),
  ]);
  return items;
}

// Audius 曲目可能被 gated/下架，逐条用 1 字节探测确认真的能取到音频
async function searchAudius(keyword, limit, offset) {
  const items = await audius.search(keyword, limit, offset);
  await Promise.all(items.map((it) => audius.checkPlayable(it)));
  return items;
}

/* ------------------------------ 歌词 ------------------------------ */

const lyricCache = new Map();
const LYRIC_TTL_MS = 30 * 60 * 1000;

// 把前端传来的 uid / libraryId 统一解析成 { uid, title, artist, file }
async function resolveLyricTrack(params) {
  const libraryId = params.get('libraryId');
  if (libraryId) {
    const track = library.findById(libraryId);
    if (track) return { uid: track.uid, title: track.title, artist: track.artist, file: track.file };
  }
  const uid = (params.get('uid') || '').trim();
  if (!uid) throw new Error('缺少曲目标识');
  const saved = library.findByUid(uid);
  if (saved) return { uid: saved.uid, title: saved.title, artist: saved.artist, file: saved.file };
  const item = await resolveItemByUid(uid);
  return { uid: item.uid, title: item.title, artist: item.artist, file: '' };
}

async function handleLyrics(params) {
  const track = await resolveLyricTrack(params);
  const key = track.uid + '|' + (track.file || '');
  const cached = lyricCache.get(key);
  if (cached && Date.now() - cached.at < LYRIC_TTL_MS) return Object.assign({}, cached.value);

  const result = await lyrics.getLyrics(library.LIB_DIR, track);
  const payload = Object.assign({ title: track.title, artist: track.artist }, result);
  lyricCache.set(key, { at: Date.now(), value: payload });
  if (lyricCache.size > 500) lyricCache.clear();
  return payload;
}

function markDownloaded(results) {
  return results.map((r) => {
    // 先按平台 uid 精确匹配；手动拷入/扫描进来的条目 uid 是 local:xxx，再按「歌名 + 歌手」兜底
    const saved = library.findByUid(r.uid) || library.findBySong(r.title, r.artist);
    return Object.assign({}, r, { downloaded: !!saved, libraryId: saved ? saved.id : null });
  });
}

// 平台结果里会夹带「相关歌曲」（搜晴天会混入江南、十年），按关键词匹配标题/歌手/标签
function isRelevant(item, keyword) {
  const compactKeyword = keyword.toLowerCase().replace(/[\s,，、/|]+/g, '');
  if (!compactKeyword) return true;
  const hay = [item.title, item.artist, item.tags].filter(Boolean).join(' ').toLowerCase();
  const compactHay = hay.replace(/[\s,，、/|]+/g, '');
  if (compactHay.includes(compactKeyword)) return true;
  const tokens = keyword
    .toLowerCase()
    .split(/[\s,，、/|]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2);
  return tokens.some((t) => compactHay.includes(t));
}

// 只保留真的能拿到音频的条目：可下载，或（iTunes）可试听
function isUsable(item) {
  return !!(item.preview || item.playable);
}

// 取一批结果：各音源并行，然后按关键词去噪、去掉拿不到音频的
async function fetchBatch(keyword, sources, offset, limit) {
  // 「全部来源」每源少取一点，单源时取满；ccMixter 体积超限会 502，页大小固定为 6
  const perSource =
    sources === 'all' ? Math.min(limit, 12) : sources === 'ccmixter' ? Math.min(limit, 6) : limit;
  const runners = {
    netease: () => searchNetease(keyword, perSource, offset),
    audius: () => searchAudius(keyword, perSource, offset),
    ccmixter: () => ccmixter.search(keyword, perSource, offset),
    itunes: () => itunes.search(keyword, perSource, offset),
  };
  const wanted = sources === 'all' ? SEARCH_ORDER : [sources];

  // 整站不可用（ccMixter 后端偶尔 502）时不影响其他音源，只把失败的来源报给前端
  const failedSources = [];
  const groups = await Promise.all(
    wanted.map((name) =>
      runners[name]().catch(() => {
        failedSources.push(SOURCE_LABELS[name]);
        return [];
      })
    )
  );

  const scanned = groups.reduce((sum, list) => sum + (list ? list.length : 0), 0);
  const results = [];
  wanted.forEach((name, index) => {
    (groups[index] || []).forEach((item) => {
      if (isRelevant(item, keyword) && isUsable(item)) results.push(item);
    });
  });

  // 网易云没有可下载曲目时补一轮「翻唱」检索（翻唱作品多为免费完整音频）
  const neteaseCount = results.filter((item) => item.source === 'netease').length;
  if (offset === 0 && (sources === 'all' || sources === 'netease') && neteaseCount < 2) {
    try {
      const extra = await searchNetease(keyword + ' 翻唱', Math.min(limit, 12), 0);
      const seen = new Set(results.map((item) => item.uid));
      extra.forEach((item) => {
        if (!seen.has(item.uid) && isRelevant(item, keyword) && isUsable(item)) {
          item.supplement = true;
          results.push(item);
        }
      });
    } catch (err) {
      /* 补充检索失败可忽略 */
    }
  }

  return { results, failedSources, scanned, window: perSource };
}

async function handleSearch(query) {
  const keyword = (query.get('q') || '').trim();
  if (!keyword) throw new Error('请输入要搜索的歌曲名或歌手名');
  const sources = ['all', 'netease', 'itunes', 'audius', 'ccmixter'].includes(query.get('sources'))
    ? query.get('sources')
    : 'all';
  const limit = Math.min(Math.max(parseInt(query.get('limit') || '20', 10) || 20, 5), 30);
  const offset = Math.min(Math.max(parseInt(query.get('offset') || '0', 10) || 0, 0), SEARCH_MAX_OFFSET);
  const refresh = query.get('refresh') === '1';
  const started = Date.now();

  if (!refresh) {
    const cached = readSearchCache(keyword, sources, limit, offset);
    if (cached) {
      cached.payload.results.forEach((r) => uidIndex.set(r.uid, r));
      return {
        query: keyword,
        sources,
        offset,
        nextOffset: cached.payload.nextOffset || 0,
        hasMore: !!cached.payload.hasMore,
        cached: true,
        failedSources: cached.payload.failedSources || [],
        tookMs: Date.now() - started,
        results: markDownloaded(cached.payload.results),
      };
    }
  }

  // 过滤后这一批可能没剩下东西，自动再往后取两批，避免「加载更多」看起来没反应
  let cursor = offset;
  let results = [];
  let scannedTotal = 0;
  let windowSize = 0;
  const failedSources = [];
  for (let round = 0; round < 3; round += 1) {
    const batch = await fetchBatch(keyword, sources, cursor, limit);
    windowSize = batch.window;
    scannedTotal += batch.scanned;
    batch.failedSources.forEach((name) => {
      if (!failedSources.includes(name)) failedSources.push(name);
    });
    if (batch.results.length) {
      results = batch.results;
      break;
    }
    if (!batch.scanned) break;
    cursor += batch.window;
    if (cursor > SEARCH_MAX_OFFSET) break;
  }

  const nextOffset = cursor + windowSize;
  const hasMore = scannedTotal > 0 && nextOffset <= SEARCH_MAX_OFFSET;

  results.forEach((r) => uidIndex.set(r.uid, r));
  writeSearchCache(keyword, sources, limit, offset, { results, failedSources, nextOffset, hasMore });

  return {
    query: keyword,
    sources,
    offset,
    nextOffset,
    hasMore,
    cached: false,
    failedSources,
    tookMs: Date.now() - started,
    results: markDownloaded(results),
  };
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
  if (source === 'audius') {
    const found = await audius.detail(id);
    if (found) {
      uidIndex.set(uid, found);
      return found;
    }
    throw new Error('找不到该曲目，请重新搜索');
  }
  if (source === 'ccmixter') {
    const found = await ccmixter.detail(id);
    if (found) {
      uidIndex.set(uid, found);
      return found;
    }
    throw new Error('找不到该曲目，请重新搜索');
  }
  throw new Error('未知的曲目来源');
}

// 部分音源有防盗链：取音频时必须带对应站点的 Referer
function audioReferer(source) {
  if (source === 'ccmixter') return 'https://ccmixter.org/';
  if (source === 'audius') return 'https://audius.co/';
  return 'https://music.163.com/';
}

async function downloadTrack(uid) {
  const item = await resolveItemByUid(uid);
  // 曲库里可能已经有同一首歌：uid 对不上时（手动拷入的副本）按歌名+歌手再找一次，避免重复下载
  const existing = library.findByUid(uid) || library.findBySong(item.title, item.artist);
  if (existing && !(existing.preview && !item.preview)) {
    // 顺手把在线 uid/来源/时长补到已有记录上，下次检索就能直接识别为「已下载」
    const adopted = library.adoptOnlineInfo(existing.id, item) || existing;
    return { track: adopted, duplicate: true };
  }

  let audioUrl;
  if (item.source === 'netease') {
    audioUrl = await netease.resolveAudioUrl(item.id);
  } else {
    audioUrl = item.streamUrl || (await resolveItemByUid(uid)).streamUrl;
  }
  if (!audioUrl) throw new Error('该曲目没有可用的音频地址，请重新搜索');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 90000);
  let res;
  try {
    res = await fetch(audioUrl, {
      signal: ctrl.signal,
      headers: {
        Referer: audioReferer(item.source),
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

/* ------------------------------ 歌单导入 ------------------------------ */

const importJobs = new Map();
const IMPORT_JOB_KEEP_MS = 30 * 60 * 1000;

function pruneImportJobs() {
  const now = Date.now();
  importJobs.forEach((job, id) => {
    if (job.finished && now - job.finishedAt > IMPORT_JOB_KEEP_MS) importJobs.delete(id);
  });
}

// 逐首下载歌单曲目：每首独立成败，失败记录原因后继续，避免整单中断
// onFail(track, message)：单首失败时的回调，用来把「没有音源」这类结果记进歌单快照
function startImportJob(tracks, playlistName, onFail) {
  pruneImportJobs();
  const job = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    playlist: playlistName,
    total: tracks.length,
    done: 0,
    ok: 0,
    duplicate: 0,
    failed: 0,
    current: '',
    errors: [],
    finished: false,
    error: null,
    startedAt: Date.now(),
  };
  importJobs.set(job.id, job);

  (async () => {
    for (const track of tracks) {
      job.current = track.title + ' - ' + track.artist;
      try {
        const result = await downloadTrack(track.uid);
        if (result.duplicate) job.duplicate += 1;
        else job.ok += 1;
      } catch (err) {
        job.failed += 1;
        if (job.errors.length < 20) job.errors.push(job.current + '：' + err.message);
        if (onFail) {
          try {
            onFail(track, err.message || '');
          } catch (hookErr) {
            /* 记录失败原因不影响整单任务 */
          }
        }
      }
      job.done += 1;
      // 让出事件循环，保证进度接口能及时响应
      await new Promise((resolve) => setImmediate(resolve));
    }
    job.current = '';
    job.finished = true;
    job.finishedAt = Date.now();
  })();

  return job;
}

// 歌单曲目与曲库比对：uid 优先，其次按「歌名 + 歌手」兜底；曲库只读一次，避免几百首逐条读索引
function markPlaylistDownloaded(tracks) {
  const saved = library.list();
  const byUid = new Map();
  saved.forEach((t) => {
    if (t.uid) byUid.set(t.uid, t);
  });
  return tracks.map((t) => {
    const hit = byUid.get(t.uid) || saved.find((lib) => library.sameSong(lib, t)) || null;
    return Object.assign({}, t, { downloaded: !!hit, libraryId: hit ? hit.id : null });
  });
}

// 歌单列表用的统计：共几首、其中已入库几首
function playlistSummary(record) {
  const tracks = record.tracks || [];
  const downloaded = markPlaylistDownloaded(tracks).filter((t) => t.downloaded).length;
  return {
    id: record.id,
    source: record.source || 'netease',
    name: record.name,
    cover: record.cover || '',
    creator: record.creator || '',
    trackCount: tracks.length,
    downloaded,
    truncated: !!record.truncated,
    addedAt: record.addedAt,
    updatedAt: record.updatedAt,
  };
}

function briefTrack(t) {
  return { uid: t.uid, title: t.title, artist: t.artist };
}

// 下载失败的原因是「没有可用音频」时，把这首标成无音源存进歌单快照，下次打开就直接显示
function isNoAudioError(message) {
  return /无免费音频|没有可用音源|没有音源|已下架|需要会员|需会员/.test(String(message || ''));
}

function jobPayload(job) {
  return {
    id: job.id,
    playlist: job.playlist,
    total: job.total,
    done: job.done,
    ok: job.ok,
    duplicate: job.duplicate,
    failed: job.failed,
    current: job.current,
    errors: job.errors,
    finished: job.finished,
    error: job.error,
  };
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
async function proxyAudio(req, res, target, source) {
  let url;
  try {
    url = /^https?:\/\//i.test(target) ? target : 'https://music.163.com/song/media/outer/url?id=' + encodeURIComponent(target) + '.mp3';
  } catch (err) {
    return sendText(res, 400, 'Bad Request');
  }
  const headers = {
    Referer: audioReferer(source),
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
      // 允许跨端口读取：更新后新实例若换了端口，旧页面靠它找到新版本并跳过去
      return sendJson(
        res,
        200,
        {
          app: APP_ID,
          version: update.currentVersion(),
          port: runtimePort,
          ok: true,
          library: library.stats(),
        },
        { 'Access-Control-Allow-Origin': '*' }
      );
    }

    // ---- 检查更新 / 自动更新 ----
    if (pathname === '/api/update/check' && req.method === 'GET') {
      return sendJson(res, 200, await update.check({ force: url.searchParams.get('force') === '1' }));
    }

    if (pathname === '/api/update/status') {
      return sendJson(res, 200, update.statusSnapshot());
    }

    if (pathname === '/api/update/download' && req.method === 'POST') {
      const info = await update.check({});
      if (!info.hasUpdate) return sendJson(res, 400, { error: '当前已是最新版本' });
      try {
        update.startDownload();
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      return sendJson(res, 200, update.statusSnapshot());
    }

    if (pathname === '/api/update/apply' && req.method === 'POST') {
      try {
        await update.apply();
      } catch (err) {
        return sendJson(res, 400, { error: err.message });
      }
      // 已写下替换标记并拉起了一个自身副本；本进程退出后由它完成替换并重启新版本
      sendJson(res, 200, { ok: true, restart: true });
      setTimeout(() => process.exit(0), 800);
      return;
    }

    if (pathname === '/api/lyrics' && req.method === 'GET') {
      return sendJson(res, 200, await handleLyrics(url.searchParams));
    }

    // 桌面歌词：状态（悬浮窗自己每 300ms 拉一次，前端打开弹窗时也用它）
    if (pathname === '/api/desktop-lyrics' && req.method === 'GET') {
      return sendJson(res, 200, desktopLyrics.snapshot());
    }

    // 桌面歌词：改配置（开关 / 行数 / 字号 / 配色 / 锁定 / 拖动后的坐标）
    if (pathname === '/api/desktop-lyrics/config' && req.method === 'POST') {
      const body = await readBody(req);
      try {
        return sendJson(res, 200, desktopLyrics.updateConfig(body, runtimePort));
      } catch (err) {
        return sendJson(res, 500, { error: err.message || '启动桌面歌词失败' });
      }
    }

    // 桌面歌词：前端把「当前行 / 下一句」推过来
    if (pathname === '/api/desktop-lyrics/lines' && req.method === 'POST') {
      const body = await readBody(req);
      desktopLyrics.updateLines(body);
      return sendJson(res, 200, { ok: true });
    }

    // 桌面歌词：歌词窗右上角的齿轮被点了 -> 通知页面把设置弹窗打开
    if (pathname === '/api/desktop-lyrics/action' && req.method === 'POST') {
      const body = await readBody(req);
      const action = String(body.action || '');
      const payload = 'data: ' + JSON.stringify({ action }) + '\n\n';
      for (const client of dlClients) {
        try {
          client.res.write(payload);
        } catch (err) {
          dlClients.delete(client);
        }
      }
      return sendJson(res, 200, { ok: true, clients: dlClients.size });
    }

    // 桌面歌词：页面订阅的事件流（SSE），窗口里的按钮动作会推过来
    if (pathname === '/api/desktop-lyrics/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      });
      res.write(': connected\n\n');
      const client = { res };
      dlClients.add(client);
      // 隔一会儿发个注释行，避免连接被中间层当成空闲断掉
      const keepAlive = setInterval(() => {
        try {
          res.write(': ping\n\n');
        } catch (err) {
          /* 连接已断，close 里统一清理 */
        }
      }, 25000);
      req.on('close', () => {
        clearInterval(keepAlive);
        dlClients.delete(client);
      });
      return;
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

    if (pathname === '/api/playlists' && req.method === 'GET') {
      return sendJson(res, 200, { playlists: playlistStore.list().map(playlistSummary) });
    }

    // 导入歌单：解析链接 -> 读取远端 -> 快照存进「我的歌单」。已存过则更新快照
    if (pathname === '/api/playlists' && req.method === 'POST') {
      const body = await readBody(req);
      const id = playlist.parsePlaylistId(body.url);
      if (!id) return sendJson(res, 400, { error: '没识别出歌单 ID，请粘贴网易云歌单链接或数字 ID' });
      const existed = !!playlistStore.findById(id);
      const data = await playlist.fetchPlaylist(id);
      if (!data.tracks.length) return sendJson(res, 400, { error: '该歌单里没有可读取的曲目' });
      const record = playlistStore.save(data);
      return sendJson(res, 200, {
        existed,
        playlist: playlistSummary(record),
        tracks: markPlaylistDownloaded(record.tracks),
      });
    }

    if (pathname.startsWith('/api/playlists/job/') && req.method === 'GET') {
      const job = importJobs.get(pathname.split('/').pop());
      if (!job) return sendJson(res, 404, { error: '任务不存在或已过期' });
      return sendJson(res, 200, jobPayload(job));
    }

    const playlistRoute = pathname.match(/^\/api\/playlists\/([^/]+)(\/sync|\/download|\/track|\/availability)?$/);
    if (playlistRoute) {
      const playlistId = decodeURIComponent(playlistRoute[1]);
      const action = playlistRoute[2] || '';
      const record = playlistStore.findById(playlistId);
      if (!record) return sendJson(res, 404, { error: '这个歌单已不在「我的歌单」里' });

      // 详情：只用本地快照，离线也能看
      if (!action && req.method === 'GET') {
        return sendJson(res, 200, {
          playlist: playlistSummary(record),
          tracks: markPlaylistDownloaded(record.tracks || []),
        });
      }

      // 同步：重新读远端，和上次快照比对出新增 / 移出，只更新快照，不自动下载
      if (action === '/sync' && req.method === 'POST') {
        const data = await playlist.fetchPlaylist(record.id);
        if (!data.tracks.length) {
          return sendJson(res, 400, { error: '远端歌单已没有可读取的曲目，可能被删除或转为私有' });
        }
        const prev = record.tracks || [];
        const prevUids = new Set(prev.map((t) => t.uid));
        const nextUids = new Set(data.tracks.map((t) => t.uid));
        const added = data.tracks.filter((t) => !prevUids.has(t.uid)).map(briefTrack);
        const removed = prev.filter((t) => !nextUids.has(t.uid)).map(briefTrack);
        const saved = playlistStore.save(data);
        return sendJson(res, 200, {
          playlist: playlistSummary(saved),
          tracks: markPlaylistDownloaded(saved.tracks),
          added,
          removed,
        });
      }

      // 按需下载：默认只下快照里还没入库的曲目，也可用 uids 指定；已知没有音源的直接跳过
      if (action === '/download' && req.method === 'POST') {
        const body = await readBody(req);
        const all = markPlaylistDownloaded(record.tracks || []);
        const skipped = all.filter((t) => !t.downloaded && t.playable === false).length;
        const pending = all.filter((t) => !t.downloaded && t.playable !== false);
        const wanted =
          Array.isArray(body.uids) && body.uids.length
            ? pending.filter((t) => body.uids.includes(t.uid))
            : pending;
        if (!wanted.length) {
          return sendJson(res, 400, {
            error: skipped
              ? '还没入库的 ' + skipped + ' 首都没有可用音源，已跳过'
              : '这个歌单的曲目都已经在曲库里了',
          });
        }
        const job = startImportJob(wanted, record.name, (track, message) => {
          if (isNoAudioError(message)) playlistStore.updateTrack(record.id, track.uid, { playable: false });
        });
        return sendJson(res, 200, { jobId: job.id, total: job.total, skipped, playlist: record.name });
      }

      // 补全音源状态：旧版本保存的歌单没有 playable 字段，这里按需查一次网易云权限补上
      if (action === '/availability' && req.method === 'POST') {
        const unknown = (record.tracks || []).filter((t) => t.playable === null || t.playable === undefined);
        if (!unknown.length) {
          return sendJson(res, 200, {
            updated: 0,
            playable: 0,
            blocked: 0,
            tracks: markPlaylistDownloaded(record.tracks || []),
          });
        }
        const privileges = await playlist.fetchAvailability(unknown.map((t) => t.id));
        const stats = playlistStore.updatePlayable(record.id, privileges) || { playable: 0, blocked: 0 };
        const fresh = playlistStore.findById(record.id) || record;
        return sendJson(res, 200, {
          updated: unknown.length,
          playable: stats.playable,
          blocked: stats.blocked,
          tracks: markPlaylistDownloaded(fresh.tracks || []),
        });
      }

      // 记录单首曲目的音源状态：下载/试听时发现没有音源，就存进歌单快照
      if (action === '/track' && req.method === 'POST') {
        const body = await readBody(req);
        const uid = String(body.uid || '');
        if (!uid) return sendJson(res, 400, { error: '缺少曲目标识' });
        const patched = playlistStore.updateTrack(record.id, uid, {
          playable: body.playable !== false,
        });
        if (!patched) return sendJson(res, 404, { error: '歌单里没有这首曲目' });
        return sendJson(res, 200, { ok: true, uid });
      }

      // 移除歌单记录：只从「我的歌单」里拿掉，已下载的歌曲仍留在曲库
      if (!action && req.method === 'DELETE') {
        const removed = playlistStore.remove(playlistId);
        return sendJson(res, 200, { ok: true, removed: removed.name });
      }

      return sendJson(res, 405, { error: 'Method Not Allowed' });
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
        // 网易云用 id 走 outer 直链，其余音源（iTunes/Audius/ccMixter）都自带 streamUrl
        if (item.source === 'netease') return proxyAudio(req, res, item.id, item.source);
        return proxyAudio(req, res, item.streamUrl, item.source);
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

      // 增量：目标端已存在且大小一致的歌会跳过，空间只需按待拷贝部分算
      const prepared = sync.planSync(tracks, target.id, body.folder);
      if (target.freeBytes && prepared.needBytes > target.freeBytes) {
        return sendJson(res, 400, {
          error:
            'U 盘空间不足：需要 ' + Math.ceil(prepared.needBytes / 1048576) + ' MB' +
            (prepared.skipped.length ? '（已跳过 ' + prepared.skipped.length + ' 首相同歌曲）' : '') +
            '，剩余 ' + Math.floor(target.freeBytes / 1048576) + ' MB',
        });
      }

      const job = sync.startSync(tracks, target.id, body.folder);
      return sendJson(res, 200, { job, skipped: prepared.skipped.length });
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
      // 走系统 shell（cmd 的 start，等同双击文件夹）最稳；windowsHide 保证 GUI 版 exe 不闪控制台。
      // 直接 spawn explorer.exe 在本机实测经常只是起个进程、不弹窗口，故不采用。
      try {
        let child;
        if (process.platform === 'win32') {
          child = spawn('cmd', ['/c', 'start', '', library.LIB_DIR], { windowsHide: true, stdio: 'ignore' });
        } else {
          const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
          child = spawn(opener, [library.LIB_DIR], { detached: true, stdio: 'ignore' });
        }
        child.on('error', (err) => console.error('打开目录失败：' + err.message));
        child.on('exit', (code) => {
          if (code) console.error('打开目录命令退出码：' + code);
        });
        child.unref();
      } catch (err) {
        console.error('打开目录异常：' + err.message);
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
  if (scanned.repaired) console.log('已补全 ' + scanned.repaired + ' 首本地歌曲的时长信息');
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

// 关掉更新前残留的旧窗口：旧版本的页面不会自己刷新，会一直停在已经退出的服务上。
// 优先按上次登记的窗口进程号精确关闭；再按命令行里的 --app=http://127.0.0.1 兜底
// （挂窗口的浏览器进程命令行里必然带这个地址，纯 ASCII，不受中文编码影响）
function closeStaleWindows() {
  return new Promise((resolve) => {
    const parts = [];
    const recorded = readJson(path.join(ROOT, 'data', 'window.json'), null);
    if (recorded && recorded.pid) {
      const pid = Number(recorded.pid) || 0;
      // 只在这个进程号确实还是浏览器时关掉它，避免进程号被系统复用后误杀别的程序
      parts.push(
        '$p = Get-Process -Id ' + pid + ' -ErrorAction SilentlyContinue; ' +
          "if ($p -and $p.ProcessName -match '^(msedge|chrome|brave|firefox|360se|360chrome)$') " +
          '{ Stop-Process -Id ' + pid + ' -Force -ErrorAction SilentlyContinue };'
      );
    }
    parts.push(
      'Get-CimInstance Win32_Process -ErrorAction SilentlyContinue | ' +
        "Where-Object { @('msedge.exe','chrome.exe','brave.exe','firefox.exe','360se.exe','360chrome.exe') -contains $_.Name " +
        "-and $_.CommandLine -like '*--app=http://127.0.0.1*' } | " +
        'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'
    );
    const script = parts.join(' ');
    let child;
    try {
      child = spawn(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script],
        { stdio: 'ignore', windowsHide: true }
      );
    } catch (err) {
      console.error('关闭旧窗口失败：' + err.message);
      return resolve();
    }
    // 等它跑完再开新窗口，避免刚开出来的窗口被误当成旧窗口关掉
    const timer = setTimeout(resolve, 15000);
    child.on('error', (err) => {
      console.error('关闭旧窗口失败：' + err.message);
      clearTimeout(timer);
      resolve();
    });
    child.on('exit', () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

// 这次启动是不是由自动更新触发的：exe 旁边有 .old 备份，且当前 exe 比备份新、又是最近才出现的。
// 注意不能用 .old 的时间判断——重命名会把旧 exe 原来的文件时间带过来，可能是几分钟前甚至几天前
function justUpdated() {
  if (!IS_SEA) return false;
  try {
    const backup = process.execPath + '.old';
    if (!fs.existsSync(backup)) return false;
    const exeTime = fs.statSync(process.execPath).mtimeMs;
    const backupTime = fs.statSync(backup).mtimeMs;
    if (exeTime <= backupTime) return false;
    if (Date.now() - exeTime > 10 * 60 * 1000) return false;
    const seenFile = path.join(ROOT, 'data', 'update', 'window-seen.json');
    if (readJson(seenFile, 0) === exeTime) return false;
    ensureDir(path.dirname(seenFile));
    writeJsonAtomic(seenFile, exeTime);
    return true;
  } catch (err) {
    return false;
  }
}

// 等旧窗口刷新并重新登记（新版本页面更新后会自己 reload，就不需要再开窗口了）
function waitForClient(ms) {
  return new Promise((resolve) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (clientSessions.size > 0) {
        clearInterval(timer);
        resolve(true);
      } else if (Date.now() - started >= ms) {
        clearInterval(timer);
        resolve(false);
      }
    }, 200);
    if (timer.unref) timer.unref();
  });
}

function openClientWindow(port) {
  const target = 'http://' + HOST + ':' + (port || runtimePort);
  const browser = findBrowserExe();
  try {
    if (!browser) {
      spawn('cmd', ['/c', 'start', '', target], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
      return;
    }
    const profileDir = path.join(ROOT, 'data', 'app-profile');
    ensureDir(profileDir);
    const child = spawn(
      browser,
      [
        '--app=' + target,
        '--start-maximized',
        '--user-data-dir=' + profileDir,
        '--no-first-run',
        '--no-default-browser-check',
      ],
      { detached: true, stdio: 'ignore' }
    );
    child.unref();
    // 记下窗口所属的浏览器进程，下次更新时按进程号精确关闭旧窗口
    if (child.pid) {
      try {
        writeJsonAtomic(path.join(ROOT, 'data', 'window.json'), { pid: child.pid, port: port || runtimePort, at: Date.now() });
      } catch (err) {
        /* 记录失败不影响打开窗口 */
      }
    }
    console.log('已打开客户端窗口: ' + target);
  } catch (err) {
    console.error('打开客户端窗口失败：' + err.message);
  }
}

// 端口上跑的是不是本应用的另一份实例：用 /api/health 的 app 标识判断，避免把别的服务误认成自己
function probeOwnApp(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: HOST, port, path: '/api/health', timeout: 900 }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => (raw += chunk));
      res.on('end', () => {
        try {
          const data = JSON.parse(raw);
          // 旧版本没有 app 字段，用 ok + library 兜底识别
          resolve(!!(data && (data.app === APP_ID || (data.ok === true && data.library))));
        } catch (err) {
          resolve(false);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.on('error', () => resolve(false));
  });
}

function tryListen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

// 记录实际使用的端口，供启动脚本与排查使用
function recordInstance(port) {
  try {
    ensureDir(path.join(ROOT, 'data'));
    fs.writeFileSync(path.join(ROOT, 'data', 'port.txt'), String(port), 'utf8');
    writeJsonAtomic(path.join(ROOT, 'data', 'instance.json'), {
      app: APP_ID,
      port,
      pid: process.pid,
      startedAt: new Date().toISOString(),
    });
  } catch (err) {
    /* 记录失败不影响服务 */
  }
}

function clearInstance() {
  try {
    const file = path.join(ROOT, 'data', 'instance.json');
    const data = readJson(file, null);
    if (data && data.pid === process.pid) {
      fs.unlinkSync(file);
      fs.unlinkSync(path.join(ROOT, 'data', 'port.txt'));
    }
  } catch (err) {
    /* 清理失败可忽略 */
  }
}
process.on('exit', clearInstance);

// 默认端口被占用时自动顺延，找到空闲端口；占用者是本应用实例时复用它而不是重复启动
async function listenWithFallback(server) {
  for (let i = 0; i < PORT_SCAN_LIMIT; i += 1) {
    const candidate = DEFAULT_PORT + i;
    try {
      await tryListen(server, candidate);
      return { port: candidate };
    } catch (err) {
      if (err.code !== 'EADDRINUSE') throw err;
      if (await probeOwnApp(candidate)) return { existing: candidate };
      console.log('端口 ' + candidate + ' 已被其他程序占用，换下一个端口');
    }
  }
  // 常见端口都被占用时，交给系统分配
  await tryListen(server, 0);
  return { port: server.address().port };
}

// 等某个进程退出（更新重启时用），超时也放行，避免永远卡住
function waitProcessExit(pid, timeoutMs) {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      let alive = false;
      try {
        process.kill(pid, 0);
        alive = true;
      } catch (err) {
        alive = false;
      }
      if (!alive || Date.now() > deadline) {
        clearInterval(timer);
        resolve();
      }
    }, 200);
  });
}

(async () => {
  // 待替换的新 exe：启动阶段换掉自己（这时还没监听端口，exe 可以改名挪走）
  // 「立即更新」时旧进程会带 --update-restart <旧PID> 再拉一个自己，等旧进程退出后再拉起新版
  const restartIndex = process.argv.indexOf('--update-restart');
  const waitPid = restartIndex > 0 ? Number(process.argv[restartIndex + 1]) || 0 : 0;
  if (update.applyPending()) {
    console.log('已换上新版本，准备重启');
    if (waitPid) await waitProcessExit(waitPid, 15000);
    const child = spawn(process.execPath, [], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (err) => console.error('重启新版本失败：' + err.message));
    child.unref();
    setTimeout(() => process.exit(0), 200);
    return;
  }

  // 上次异常退出可能留下桌面歌词窗口：清掉，并且默认不自动打开
  desktopLyrics.initOnBoot();

  let chosen;
  try {
    chosen = await listenWithFallback(server);
  } catch (err) {
    console.error('服务启动失败：' + (err && err.message ? err.message : err));
    process.exit(1);
  }

  if (chosen.existing) {
    // 已有一份本应用实例在跑：不重复启动，也不动它，只按需把窗口叫出来
    console.log('已有实例在运行（端口 ' + chosen.existing + '），本次启动退出');
    if (CLIENT_MODE) openClientWindow(chosen.existing);
    const delay = CLIENT_MODE ? 1500 : 0;
    setTimeout(() => process.exit(0), delay);
    return;
  }

  runtimePort = chosen.port;
  recordInstance(runtimePort);
  server.on('error', (err) => {
    console.error('服务异常：' + (err && err.message ? err.message : err));
  });

  console.log('');
  console.log('  U盘歌库 已启动');
  console.log('  访问地址:  http://' + HOST + ':' + runtimePort);
  console.log('  下载目录:  ' + library.LIB_DIR);
  // 桌面歌词窗口先偷偷起好（完全透明），这样点开关时是瞬间出现的；
  // PowerShell + WPF 冷启动要 2~3 秒，放在这里预热就不占用户等待时间
  setTimeout(() => {
    try {
      desktopLyrics.preload(runtimePort);
    } catch (err) {
      /* 预热失败不影响正常开关 */
    }
  }, 3000);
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

  // 绿色版 exe 双击、或启动脚本带 --client：把应用窗口带出来
  if (CLIENT_MODE) {
    if (justUpdated()) {
      // 刚被自动更新过：优先让原窗口自己刷新成新版本（新版本页面会主动 reload），
      // 等不到再接续——关掉停在旧服务上的窗口，开一个新的
      console.log('检测到刚完成自动更新，等待旧窗口接续…');
      waitForClient(5000).then(async (reused) => {
        if (reused) {
          console.log('旧窗口已刷新到新版本，不再另开窗口');
          return;
        }
        console.log('没有窗口接续，关闭旧窗口并打开新窗口');
        await closeStaleWindows();
        openClientWindow(runtimePort);
      });
    } else {
      openClientWindow(runtimePort);
    }
  }
})();
