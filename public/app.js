'use strict';

const state = {
  view: 'search',
  results: [],
  resultsRaw: [],
  library: [],
  queue: [],
  index: -1,
  current: null,
  playing: false,
  searching: false,
  playMode: 'list',
  // 检索分页：下一批的起始偏移与是否还有更多
  searchNextOffset: 0,
  hasMore: false,
  loadingMore: false,
  // 歌单导入 / 我的歌单
  playlists: [],
  playlist: null,
  playlistTracks: [],
  playlistJobTimer: null,
  availDetecting: false,
  // 播放器样式：bar 底部条 / float 悬浮小窗 / stage 全屏唱片
  playerLayout: 'bar',
  // 歌词面板
  lyricsOpen: false,
  lyricsLines: [],
  lyricIndex: -1,
  lyricsKey: '',
  lyricsCache: new Map(),
  // 检查更新是否正在进行（连点时只发一次请求）
  updateChecking: false,
  // 桌面歌词：配置、是否已开启、当前推过去的这两行
  dlConfig: null,
  dlEnabled: false,
  dlSupported: true,
  dlError: '',
  dlCurrent: '',
  dlNext: '',
};

const $ = (sel) => document.querySelector(sel);
const audio = $('#audio');

const el = {
  searchForm: $('#searchForm'),
  searchInput: $('#searchInput'),
  sourceSelect: $('#sourceSelect'),
  sortSelect: $('#sortSelect'),
  btnSearch: $('#btnSearch'),
  searchList: $('#searchList'),
  searchMoreWrap: $('#searchMoreWrap'),
  btnLoadMore: $('#btnLoadMore'),
  searchHint: $('#searchHint'),
  libList: $('#libList'),
  libSearchInput: $('#libSearchInput'),
  btnLibRefresh: $('#btnLibRefresh'),
  btnNormalize: $('#btnNormalize'),
  btnSync: $('#btnSync'),
  syncMask: $('#syncMask'),
  btnSyncClose: $('#btnSyncClose'),
  btnSyncCancel: $('#btnSyncCancel'),
  btnSyncStart: $('#btnSyncStart'),
  driveSelect: $('#driveSelect'),
  syncFolder: $('#syncFolder'),
  syncHint: $('#syncHint'),
  syncProgress: $('#syncProgress'),
  syncFill: $('#syncFill'),
  syncText: $('#syncText'),
  playlistMask: $('#playlistMask'),
  playlistTitle: $('#playlistTitle'),
  btnPlaylistClose: $('#btnPlaylistClose'),
  playlistUrl: $('#playlistUrl'),
  btnPlaylistImport: $('#btnPlaylistImport'),
  playlistHint: $('#playlistHint'),
  playlistSyncNote: $('#playlistSyncNote'),
  playlistInfo: $('#playlistInfo'),
  playlistTracks: $('#playlistTracks'),
  playlistSearch: $('#playlistSearch'),
  playlistOnlyPending: $('#playlistOnlyPending'),
  playlistCount: $('#playlistCount'),
  playlistActions: $('#playlistActions'),
  btnPlaylistSync: $('#btnPlaylistSync'),
  btnPlaylistStart: $('#btnPlaylistStart'),
  playlistProgress: $('#playlistProgress'),
  playlistFill: $('#playlistFill'),
  playlistText: $('#playlistText'),
  plList: $('#plList'),
  plBadge: $('#plBadge'),
  plSearchInput: $('#plSearchInput'),
  btnPlImport: $('#btnPlImport'),
  btnPlRefresh: $('#btnPlRefresh'),
  btnQueue: $('#btnQueue'),  btnLyrics: $('#btnLyrics'),
  btnLayout: $('#btnLayout'),
  layoutMenu: $('#layoutMenu'),
  player: $('#player'),
  lyricsPanel: $('#lyricsPanel'),
  lyricsBody: $('#lyricsBody'),
  lyricsSource: $('#lyricsSource'),
  btnLyricsClose: $('#btnLyricsClose'),
  queueCount: $('#queueCount'),
  queuePanel: $('#queuePanel'),
  queueTotal: $('#queueTotal'),
  queueList: $('#queueList'),
  btnQueueClose: $('#btnQueueClose'),
  btnQueueClear: $('#btnQueueClear'),
  libDirPath: $('#libDirPath'),
  statCount: $('#statCount'),
  statSize: $('#statSize'),
  libBadge: $('#libBadge'),
  btnOpenFolder: $('#btnOpenFolder'),
  btnUpdate: $('#btnUpdate'),
  updateDot: $('#updateDot'),
  updateMask: $('#updateMask'),
  btnUpdateClose: $('#btnUpdateClose'),
  btnUpdateLater: $('#btnUpdateLater'),
  btnUpdatePage: $('#btnUpdatePage'),
  btnUpdateApply: $('#btnUpdateApply'),
  verCurrent: $('#verCurrent'),
  verLatest: $('#verLatest'),
  updateHint: $('#updateHint'),
  updateNotes: $('#updateNotes'),
  updateProgress: $('#updateProgress'),
  updateFill: $('#updateFill'),
  updateText: $('#updateText'),
  btnTheme: $('#btnTheme'),
  iconSun: $('#iconSun'),
  iconMoon: $('#iconMoon'),
  nowCover: $('#nowCover'),
  nowTitle: $('#nowTitle'),
  nowArtist: $('#nowArtist'),
  nowBadge: $('#nowBadge'),
  btnNowDownload: $('#btnNowDownload'),
  btnPlay: $('#btnPlay'),
  btnPrev: $('#btnPrev'),
  btnNext: $('#btnNext'),
  btnMode: $('#btnMode'),
  iconMode: $('#iconMode'),
  iconPlay: $('#iconPlay'),
  iconPause: $('#iconPause'),
  progress: $('#progress'),
  progressFill: $('#progressFill'),
  progressBuffer: $('#progressBuffer'),
  timeCur: $('#timeCur'),
  timeDur: $('#timeDur'),
  volume: $('#volume'),
  volumeTip: $('#volumeTip'),
  btnVol: $('#btnVol'),
  iconVol: $('#iconVol'),
  iconVolMuted: $('#iconVolMuted'),
  toast: $('#toast'),
  playerNotice: $('#playerNotice'),
  playerNoticeText: $('#playerNoticeText'),
  playerNoticeClose: $('#playerNoticeClose'),
  btnDeskLyrics: $('#btnDeskLyrics'),
  dlMask: $('#dlMask'),
  btnDlClose: $('#btnDlClose'),
  btnDlClose2: $('#btnDlClose2'),
  dlEnabled: $('#dlEnabled'),
  dlLocked: $('#dlLocked'),
  dlLines: $('#dlLines'),
  dlOrientation: $('#dlOrientation'),
  dlFontSize: $('#dlFontSize'),
  dlFontSizeVal: $('#dlFontSizeVal'),
  dlColor: $('#dlColor'),
  dlSubColor: $('#dlSubColor'),
  dlOutline: $('#dlOutline'),
  dlPreviewMain: $('#dlPreviewMain'),
  dlPreviewSub: $('#dlPreviewSub'),
  dlHint: $('#dlHint'),
  dlPreview: $('#dlPreview'),
};

/* ------------------------------ 工具函数 ------------------------------ */

function esc(text) {
  return String(text == null ? '' : text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtClock(seconds) {
  if (!isFinite(seconds) || seconds < 0) return '0:00';
  const m = Math.floor(seconds / 60);
  const s = Math.floor(seconds % 60);
  return m + ':' + String(s).padStart(2, '0');
}

function fmtDuration(ms) {
  if (!ms) return '--:--';
  return fmtClock(ms / 1000);
}

function fmtSize(bytes) {
  if (!bytes) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let v = bytes;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return (i === 0 ? v : v.toFixed(1)) + ' ' + units[i];
}

function fmtCount(n) {
  if (typeof n !== 'number') return '';
  if (n >= 100000000) return (n / 100000000).toFixed(1) + '亿';
  if (n >= 10000) return (n / 10000).toFixed(1) + '万';
  return n.toLocaleString('zh-CN');
}

// 热度=平台热度分（0-100），评论=评论总数；两者都不可得时显示占位
function metricsHtml(item) {
  const parts = [];
  if (typeof item.popularity === 'number') {
    const pop = Math.max(0, Math.min(100, item.popularity));
    parts.push(
      '<span class="heat" title="平台热度分（0-100）">' +
        '<span class="heat-track"><span class="heat-fill" style="width:' + pop + '%"></span></span>' +
        '热度 ' + pop +
        '</span>'
    );
  }
  if (typeof item.comments === 'number') {
    parts.push('<span title="评论总数">评论 ' + fmtCount(item.comments) + '</span>');
  }
  if (typeof item.plays === 'number') {
    parts.push('<span title="平台公开的播放次数">播放 ' + fmtCount(item.plays) + '</span>');
  }
  if (!parts.length) parts.push('<span class="metrics-none">无热度数据</span>');
  return parts.join('');
}

let toastTimer = null;
function toast(message, isError) {
  el.toast.textContent = message;
  el.toast.className = 'toast show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.className = 'toast';
  }, 3200);
}

// 常驻提示：像「这首没有可用音源，已跳过」这种必须让用户看到的信息，不能只靠 3 秒就消失的 toast，
// 否则自动切下一首时提示一闪而过，用户只能再点一次才知道是哪首出了问题
function showNotice(message) {
  if (!el.playerNotice) return;
  el.playerNoticeText.textContent = message;
  el.playerNotice.classList.remove('hidden');
  document.body.classList.add('has-notice');
}

function clearNotice() {
  if (!el.playerNotice) return;
  el.playerNotice.classList.add('hidden');
  el.playerNoticeText.textContent = '';
  document.body.classList.remove('has-notice');
}

async function api(path, options) {
  const res = await fetch(path, Object.assign({ headers: { 'Content-Type': 'application/json' } }, options));
  let data = null;
  try {
    data = await res.json();
  } catch (err) {
    data = null;
  }
  if (!res.ok) throw new Error((data && data.error) || '请求失败（HTTP ' + res.status + '）');
  return data || {};
}

function coverHtml(url, cls) {
  const klass = 'cover' + (cls ? ' ' + cls : '');
  if (url) {
    return '<div class="' + klass + '"><img src="' + esc(url) + '" alt="" loading="lazy" onerror="this.parentNode.innerHTML=\'<span>♪</span>\'" /></div>';
  }
  return '<div class="' + klass + '"><span>♪</span></div>';
}

/* ------------------------------ 曲库 ------------------------------ */

async function loadLibrary() {
  try {
    const data = await api('/api/library');
    state.library = data.tracks || [];
    renderStats(data.stats);
    renderLibrary();
    updateRowsSavedState();
    updateNowDownload();
  } catch (err) {
    toast('读取本地曲库失败：' + err.message, true);
  }
}

function renderStats(stats) {
  if (!stats) return;
  el.statCount.textContent = stats.count;
  el.statSize.textContent = fmtSize(stats.bytes) || '0 MB';
  el.libBadge.textContent = stats.count;
  if (stats.dir) el.libDirPath.textContent = stats.dir;
}

function libraryFiltered() {
  const q = (el.libSearchInput.value || '').trim().toLowerCase();
  if (!q) return state.library;
  return state.library.filter((t) =>
    [t.title, t.artist, t.album, t.sourceName].filter(Boolean).join(' ').toLowerCase().includes(q)
  );
}

// 发布说明是 Markdown（##、**加粗**、- 列表这些）：渲染成简单 HTML 再显示，
// 先整体转义再做替换，保证远端内容不会被当成 HTML/脚本执行
function renderMarkdown(source) {
  const inline = (text) =>
    esc(text)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let list = '';
  let para = [];
  let code = null;
  const flushPara = () => {
    if (para.length) {
      out.push('<p>' + para.join('<br>') + '</p>');
      para = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push('</' + list + '>');
      list = '';
    }
  };
  const flushAll = () => {
    flushPara();
    flushList();
  };
  lines.forEach((raw) => {
    const line = raw.replace(/\s+$/, '');
    if (code) {
      if (/^```/.test(line)) {
        out.push('<pre><code>' + code.join('\n') + '</code></pre>');
        code = null;
      } else {
        code.push(esc(line));
      }
      return;
    }
    if (/^```/.test(line)) {
      flushAll();
      code = [];
      return;
    }
    if (!line.trim()) {
      flushAll();
      return;
    }
    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      flushAll();
      const tag = heading[1].length <= 2 ? 'h4' : 'h5';
      out.push('<' + tag + '>' + inline(heading[2]) + '</' + tag + '>');
      return;
    }
    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushAll();
      out.push('<hr>');
      return;
    }
    const bullet = line.match(/^\s*[-*+]\s+(.*)$/);
    if (bullet) {
      flushPara();
      if (list !== 'ul') {
        flushList();
        out.push('<ul>');
        list = 'ul';
      }
      out.push('<li>' + inline(bullet[1]) + '</li>');
      return;
    }
    const numbered = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (numbered) {
      flushPara();
      if (list !== 'ol') {
        flushList();
        out.push('<ol>');
        list = 'ol';
      }
      out.push('<li>' + inline(numbered[1]) + '</li>');
      return;
    }
    if (/^>\s?/.test(line)) {
      flushAll();
      out.push('<blockquote>' + inline(line.replace(/^>\s?/, '')) + '</blockquote>');
      return;
    }
    flushList();
    para.push(inline(line));
  });
  if (code) out.push('<pre><code>' + code.join('\n') + '</code></pre>');
  flushAll();
  return out.join('');
}

function renderLibrary() {
  const tracks = libraryFiltered();
  if (!state.library.length) {
    el.libList.innerHTML =
      '<div class="empty"><strong>曲库还是空的</strong>先去「在线检索」找一首免费音频，点「下载」后会出现在这里，攒够了整体拷进车载 U 盘就能放。</div>';
    return;
  }
  if (!tracks.length) {
    el.libList.innerHTML = '<div class="empty"><strong>没有匹配的本地歌曲</strong>换个关键词试试。</div>';
    return;
  }
  el.libList.innerHTML = tracks
    .map((t) => {
      const badge = t.preview
        ? '<span class="badge badge-preview">试听片段</span>'
        : '<span class="badge badge-ok">已下载</span>';
      const playingCls = state.current && state.current.libraryId === t.id ? ' playing' : '';
      const cover = t.cover ? '/covers/' + encodeURIComponent(t.cover.split('/').pop()) : '';
      return (
        '<div class="row' + playingCls + '" data-id="' + esc(t.id) + '">' +
        coverHtml(cover) +
        '<div class="row-main">' +
        '<div class="row-title">' + esc(t.title) + '</div>' +
        '<div class="row-sub">' + esc(t.artist) + (t.album ? ' · ' + esc(t.album) : '') + '</div>' +
        '</div>' +
        '<div class="row-dur">' + fmtDuration(t.durationMs) + '</div>' +
        '<div>' + badge + ' <span class="badge-source">' + fmtSize(t.size) + '</span></div>' +
        '<div class="row-actions">' +
        '<button class="mini-btn accent" data-act="play">播放</button>' +
        '<button class="mini-btn danger" data-act="delete">删除</button>' +
        '</div>' +
        '</div>'
      );
    })
    .join('');
}

/* ------------------------------ 检索 ------------------------------ */

// 排序：默认保持「可下载优先」的原始顺序；热度/评论排序时无数据的条目排在最后
function sortResults(list, mode) {
  const num = (v) => (typeof v === 'number' ? v : -1);
  const arr = list.slice();
  if (mode === 'heat') {
    // 平台热度分优先；没有分的（Audius/ccMixter）用公开播放量、评论数兜底
    arr.sort(
      (a, b) =>
        num(b.popularity) - num(a.popularity) ||
        num(b.plays) - num(a.plays) ||
        num(b.comments) - num(a.comments)
    );
  } else if (mode === 'comments') {
    arr.sort((a, b) => num(b.comments) - num(a.comments) || num(b.popularity) - num(a.popularity));
  }
  return arr;
}

function renderSearch() {
  if (!state.results.length) return;
  el.searchList.innerHTML = state.results
    .map((r) => {
      // 结果里只会留下能拿到音频的条目
      const badge = r.preview
        ? '<span class="badge badge-preview">30 秒试听</span>'
        : '<span class="badge badge-ok">可下载</span>';

      const savedBadge = r.downloaded ? '<span class="badge badge-saved">已在曲库</span>' : '';
      const playLabel = state.current && state.current.uid === r.uid && state.playing ? '暂停' : '试听';

      return (
        '<div class="row" data-uid="' + esc(r.uid) + '">' +
        coverHtml(r.cover) +
        '<div class="row-main">' +
        '<div class="row-title">' + esc(r.title) + ' ' + savedBadge + '</div>' +
        '<div class="row-sub">' + esc(r.artist) + (r.album ? ' · ' + esc(r.album) : '') + ' · ' + esc(r.sourceName) + '</div>' +
        '</div>' +
        '<div class="row-dur">' + fmtDuration(r.durationMs) + '</div>' +
        '<div class="row-meta">' +
        '<div>' + badge + '</div>' +
        '<div class="metrics">' + metricsHtml(r) + '</div>' +
        '</div>' +
        '<div class="row-actions">' +
        '<button class="mini-btn" data-act="preview">' + playLabel + '</button>' +
        (r.downloaded
          ? '<button class="mini-btn" data-act="saved" disabled>已下载</button>'
          : '<button class="mini-btn accent" data-act="download">下载</button>') +
        '</div>' +
        '</div>'
      );
    })
    .join('');
}

function renderSearchHint(data) {
  const failed = data.failedSources || [];
  el.searchHint.innerHTML =
    '关键词「' + esc(data.query) + '」 · 已加载 ' + state.results.length + ' 条可获取音频的结果 · 本次耗时 ' + data.tookMs + ' ms' +
    (data.cached ? ' · 命中检索缓存' : '') +
    (failed.length ? ' · <span class="badge badge-off">' + esc(failed.join('、')) + ' 本次无响应，可稍后重试</span>' : '') +
    ' · 只显示能试听 / 下载的条目，不够可点底部「加载更多」';
}

function renderMoreButton() {
  const show = state.hasMore && state.results.length > 0;
  el.searchMoreWrap.classList.toggle('hidden', !show);
}

// 检索或加载下一批：append=true 时把新结果追加到现有列表后面
async function runSearch(offset, append) {
  const keyword = el.searchInput.value.trim();
  if (!keyword) {
    toast('请输入歌曲名或歌手名', true);
    return;
  }
  if (append) {
    state.loadingMore = true;
    el.btnLoadMore.disabled = true;
    el.btnLoadMore.textContent = '加载中';
  } else {
    state.searching = true;
    el.btnSearch.disabled = true;
    el.btnSearch.textContent = '检索中';
    state.resultsRaw = [];
    state.results = [];
    state.hasMore = false;
    el.searchMoreWrap.classList.add('hidden');
    el.searchList.innerHTML =
      '<div class="empty"><strong>正在检索免费音频…</strong>会在网易云、Audius、ccMixter、iTunes 中查找，逐首校验能否真的拿到音频，并过滤掉不相关的曲目。</div>';
  }

  try {
    const params = new URLSearchParams({
      q: keyword,
      sources: el.sourceSelect.value,
      limit: '20',
      offset: String(offset),
    });
    const data = await api('/api/search?' + params.toString());
    const incoming = data.results || [];
    state.searchNextOffset = data.nextOffset || 0;

    if (append) {
      const seen = new Set(state.resultsRaw.map((r) => r.uid));
      const fresh = incoming.filter((r) => !seen.has(r.uid));
      state.resultsRaw = state.resultsRaw.concat(fresh);
      if (!fresh.length) {
        state.hasMore = false;
        toast('没有更多相关结果了，换个关键词试试');
      } else {
        state.hasMore = !!data.hasMore;
      }
    } else {
      state.resultsRaw = incoming;
      state.hasMore = !!data.hasMore;
    }

    state.results = sortResults(state.resultsRaw, el.sortSelect.value);
    if (!state.results.length) {
      el.searchList.innerHTML =
        '<div class="empty"><strong>没有找到能获取的音频</strong>换个写法试试：只填歌名、加上「翻唱」「钢琴版」，或换个音源。</div>';
    } else {
      renderSearch();
    }
    renderSearchHint(data);
    renderMoreButton();
  } catch (err) {
    if (append) {
      toast('加载更多失败：' + err.message, true);
    } else {
      el.searchList.innerHTML = '<div class="empty"><strong>检索失败</strong>' + esc(err.message) + '</div>';
      toast(err.message, true);
    }
  } finally {
    state.loadingMore = false;
    el.btnLoadMore.disabled = false;
    el.btnLoadMore.textContent = '加载更多';
    state.searching = false;
    el.btnSearch.disabled = false;
    el.btnSearch.textContent = '检索';
  }
}

function doSearch(event) {
  if (event) event.preventDefault();
  runSearch(0, false);
}

async function loadMore() {
  if (state.loadingMore || !state.hasMore) return;
  await runSearch(state.searchNextOffset, true);
}

async function downloadItem(uid, btn) {
  const item = state.results.find((r) => r.uid === uid);
  if (!item) return;
  const original = btn.textContent;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>下载中';
  try {
    const data = await api('/api/download', { method: 'POST', body: JSON.stringify({ uid }) });
    item.downloaded = true;
    item.libraryId = data.track.id;
    renderStats(data.library);
    toast((data.duplicate ? '曲库中已存在：' : '已保存到本地：') + data.track.title);
    await loadLibrary();
    renderSearch();
    if (state.current && state.current.uid === uid) updateNowDownload();
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
    btn.textContent = original;
  }
}

/* ------------------------------ 播放器样式 ------------------------------ */

const LAYOUT_LABELS = { bar: '底部播放条', float: '悬浮小窗', stage: '全屏唱片' };

let floatPos = null; // 悬浮小窗拖到过的位置
let dragState = null;
let lyricsAutoOpened = false; // 歌词是否由全屏模式自动带出
let lyricsHome = null; // 歌词面板原本的 DOM 位置（全屏模式会把它并进播放器）

// 全屏唱片时把歌词面板并入播放器，让歌词真正落在唱片右侧的布局区域
function mountLyricsInStage() {
  if (!lyricsHome) lyricsHome = { parent: el.lyricsPanel.parentNode, next: el.lyricsPanel.nextSibling };
  if (el.lyricsPanel.parentNode !== el.player) el.player.appendChild(el.lyricsPanel);
}

function unmountLyricsFromStage() {
  if (!lyricsHome) return;
  if (el.lyricsPanel.parentNode !== lyricsHome.parent) {
    lyricsHome.parent.insertBefore(el.lyricsPanel, lyricsHome.next);
  }
}

function readFloatPos() {
  try {
    const raw = localStorage.getItem('playerFloatPos');
    if (!raw) return null;
    const pos = JSON.parse(raw);
    if (typeof pos.left === 'number' && typeof pos.top === 'number') return pos;
  } catch (err) {
    /* 忽略损坏的位置数据 */
  }
  return null;
}

function clampFloat(left, top) {
  const w = el.player.offsetWidth || 348;
  const h = el.player.offsetHeight || 200;
  return {
    left: Math.min(Math.max(8, left), Math.max(8, window.innerWidth - w - 8)),
    top: Math.min(Math.max(8, top), Math.max(8, window.innerHeight - h - 8)),
  };
}

function applyFloatPos(pos) {
  floatPos = pos ? clampFloat(pos.left, pos.top) : null;
  if (floatPos) {
    el.player.style.left = floatPos.left + 'px';
    el.player.style.top = floatPos.top + 'px';
    el.player.style.right = 'auto';
    el.player.style.bottom = 'auto';
  } else {
    el.player.style.left = '';
    el.player.style.top = '';
    el.player.style.right = '';
    el.player.style.bottom = '';
  }
  updateFloatLyrics();
}

// 悬浮小窗时歌词面板贴着卡片：优先放上方，上方放不下就放下方
function updateFloatLyrics() {
  const panel = el.lyricsPanel;
  const isFloat = state.playerLayout === 'float';
  if (!isFloat || panel.classList.contains('hidden')) {
    panel.style.left = '';
    panel.style.top = '';
    panel.style.right = '';
    panel.style.bottom = '';
    panel.style.width = '';
    return;
  }
  const rect = el.player.getBoundingClientRect();
  const width = Math.min(348, window.innerWidth - 16);
  const height = panel.offsetHeight || 240;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - width - 8));
  let top = rect.top - height - 10;
  if (top < 8) top = Math.min(window.innerHeight - height - 8, rect.bottom + 10);
  panel.style.left = left + 'px';
  panel.style.top = Math.max(8, top) + 'px';
  panel.style.right = 'auto';
  panel.style.bottom = 'auto';
  panel.style.width = width + 'px';
}

function applyLayout(layout, silent) {
  const next = LAYOUT_LABELS[layout] ? layout : 'bar';
  state.playerLayout = next;
  document.documentElement.dataset.layout = next;
  el.layoutMenu.querySelectorAll('[data-layout]').forEach((btn) => {
    btn.classList.toggle('current', btn.dataset.layout === next);
  });
  try {
    localStorage.setItem('playerLayout', next);
  } catch (err) {
    /* 隐私模式下忽略 */
  }
  el.layoutMenu.classList.add('hidden');

  // 悬浮小窗恢复上次拖到的位置；其它布局清掉内联定位
  applyFloatPos(next === 'float' ? readFloatPos() : null);

  // 全屏唱片：歌词并入播放器布局；其它样式放回原位置
  if (next === 'stage') mountLyricsInStage();
  else unmountLyricsFromStage();

  // 全屏唱片自动带出右侧歌词；退出时若歌词是自动打开的，顺手收起
  if (next === 'stage') {
    if (!state.lyricsOpen) {
      setLyricsOpen(true);
      lyricsAutoOpened = true;
    }
  } else if (lyricsAutoOpened) {
    setLyricsOpen(false);
    lyricsAutoOpened = false;
  }

  updateFloatLyrics();
  if (!silent) toast('播放器样式：' + LAYOUT_LABELS[next]);
}

el.btnLayout.addEventListener('click', (event) => {
  event.stopPropagation();
  el.layoutMenu.classList.toggle('hidden');
});
el.layoutMenu.addEventListener('click', (event) => {
  const btn = event.target.closest('[data-layout]');
  if (btn) applyLayout(btn.dataset.layout);
});
document.addEventListener('click', (event) => {
  if (!event.target.closest('.layout-wrap')) el.layoutMenu.classList.add('hidden');
});

/* 悬浮小窗拖动：按住封面/标题等空白处拖，按钮与进度条不参与 */
el.player.addEventListener('pointerdown', (event) => {
  if (state.playerLayout !== 'float') return;
  if (event.target.closest('button, input, select, textarea, a, .progress, .lyrics-panel')) return;
  const rect = el.player.getBoundingClientRect();
  dragState = { dx: event.clientX - rect.left, dy: event.clientY - rect.top, moved: false };
  el.player.classList.add('dragging');
  try {
    el.player.setPointerCapture(event.pointerId);
  } catch (err) {
    /* 合成事件下可能失败，忽略 */
  }
});

el.player.addEventListener('pointermove', (event) => {
  if (!dragState) return;
  dragState.moved = true;
  const pos = clampFloat(event.clientX - dragState.dx, event.clientY - dragState.dy);
  el.player.style.left = pos.left + 'px';
  el.player.style.top = pos.top + 'px';
  el.player.style.right = 'auto';
  el.player.style.bottom = 'auto';
  updateFloatLyrics();
});

function endFloatDrag(event) {
  if (!dragState) return;
  const moved = dragState.moved;
  dragState = null;
  el.player.classList.remove('dragging');
  try {
    el.player.releasePointerCapture(event.pointerId);
  } catch (err) {
    /* 忽略 */
  }
  if (!moved) return;
  const rect = el.player.getBoundingClientRect();
  floatPos = { left: Math.round(rect.left), top: Math.round(rect.top) };
  try {
    localStorage.setItem('playerFloatPos', JSON.stringify(floatPos));
  } catch (err) {
    /* 忽略 */
  }
  updateFloatLyrics();
}
el.player.addEventListener('pointerup', endFloatDrag);
el.player.addEventListener('pointercancel', endFloatDrag);

window.addEventListener('resize', () => {
  if (state.playerLayout === 'float' && floatPos) applyFloatPos(floatPos);
  else updateFloatLyrics();
});

/* ------------------------------ 我的歌单 ------------------------------ */

function fmtAgo(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  if (diff < 60000) return '刚刚';
  if (diff < 3600000) return Math.floor(diff / 60000) + ' 分钟前';
  if (diff < 86400000) return Math.floor(diff / 3600000) + ' 小时前';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return d.getMonth() + 1 + '-' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
}

function playlistFiltered() {
  const q = (el.plSearchInput.value || '').trim().toLowerCase();
  if (!q) return state.playlists;
  return state.playlists.filter((p) =>
    [p.name, p.creator].filter(Boolean).join(' ').toLowerCase().includes(q)
  );
}

async function loadSavedPlaylists() {
  try {
    const data = await api('/api/playlists');
    state.playlists = data.playlists || [];
    renderSavedPlaylists();
  } catch (err) {
    el.plList.innerHTML = '<div class="empty"><strong>读取歌单失败</strong>' + esc(err.message) + '</div>';
  }
}

function renderSavedPlaylists() {
  el.plBadge.textContent = state.playlists.length;
  if (!state.playlists.length) {
    el.plList.innerHTML =
      '<div class="empty"><strong>还没有导入歌单</strong>点「导入歌单」粘贴网易云歌单链接或数字 ID，歌单会保存在这里，随时可以和远端比对同步。</div>';
    return;
  }
  const list = playlistFiltered();
  if (!list.length) {
    el.plList.innerHTML = '<div class="empty"><strong>没有匹配的歌单</strong>换个关键词试试。</div>';
    return;
  }
  el.plList.innerHTML = list
    .map((p) => {
      const sub = [
        p.creator || '网易云',
        '共 ' + p.trackCount + ' 首',
        '已入库 ' + p.downloaded + ' 首',
        '更新于 ' + fmtAgo(p.updatedAt),
      ].join(' · ');
      return (
        '<div class="row pl-card" data-id="' + esc(p.id) + '">' +
        coverHtml(p.cover) +
        '<div class="row-main">' +
        '<div class="row-title">' + esc(p.name) + ' <span class="badge badge-source">网易云</span></div>' +
        '<div class="row-sub">' + esc(sub) + '</div>' +
        '</div>' +
        '<div class="row-actions">' +
        '<button class="mini-btn" data-act="open">查看</button>' +
        '<button class="mini-btn accent" data-act="sync">同步</button>' +
        '<button class="mini-btn danger" data-act="remove">删除</button>' +
        '</div>' +
        '</div>'
      );
    })
    .join('');
}

function hidePlaylistNote() {
  el.playlistSyncNote.classList.add('hidden');
  el.playlistSyncNote.textContent = '';
}

function openPlaylistModal() {
  el.playlistMask.classList.remove('hidden');
  el.playlistUrl.focus();
}

function closePlaylistModal() {
  el.playlistMask.classList.add('hidden');
}

// 歌单内筛选：关键词匹配歌名 / 歌手 / 专辑，可只看还没入库的
function playlistVisibleTracks() {
  const q = (el.playlistSearch.value || '').trim().toLowerCase();
  const onlyPending = el.playlistOnlyPending.checked;
  return state.playlistTracks.filter((t) => {
    if (onlyPending && t.downloaded) return false;
    if (!q) return true;
    return [t.title, t.artist, t.album].filter(Boolean).join(' ').toLowerCase().includes(q);
  });
}

function renderPlaylistDetail() {
  const info = state.playlist;
  if (!info) {
    el.playlistTitle.textContent = '导入网易云歌单';
    el.playlistInfo.classList.add('hidden');
    el.playlistActions.classList.add('hidden');
    el.playlistTracks.innerHTML = '';
    el.playlistCount.textContent = '';
    return;
  }
  const total = state.playlistTracks.length;
  const downloaded = state.playlistTracks.filter((t) => t.downloaded).length;
  // 已知没有音源的（会员专享 / 已下架 / 无版权）：单独统计，不参与「下载全部未入库」
  const noSource = state.playlistTracks.filter((t) => !t.downloaded && t.playable === false).length;
  // playable 字段是后加的：旧快照里没有（或为 null），打开歌单时自动补全一次
  const unknown = state.playlistTracks.filter((t) => t.playable == null).length;
  const pending = total - downloaded - noSource;
  el.playlistTitle.textContent = info.name || '歌单';
  el.playlistInfo.classList.remove('hidden');
  el.playlistInfo.innerHTML =
    coverHtml(info.cover, 'cover-sm') +
    '<div class="playlist-meta"><strong>' + esc(info.name) + '</strong>' +
    '<span>' + esc((info.creator ? info.creator + ' · ' : '') + '共 ' + total + ' 首 · 已入库 ' + downloaded + ' 首' +
      (noSource ? ' · 无音源 ' + noSource + ' 首' : '') +
      (info.truncated ? '（单次最多读取 ' + total + ' 首）' : '')) + '</span>' +
    '<span>最近同步：' + esc(fmtAgo(info.updatedAt)) +
      (unknown ? ' · 正在补全音源状态…' : '') + '</span></div>';

  const visible = playlistVisibleTracks();
  const order = new Map(state.playlistTracks.map((t, i) => [t.uid, i + 1]));
  el.playlistCount.textContent = visible.length === total ? '共 ' + total + ' 首' : '显示 ' + visible.length + ' / ' + total + ' 首';
  if (!visible.length) {
    el.playlistTracks.innerHTML =
      '<div class="empty"><strong>没有匹配的曲目</strong>换个关键词，或取消「只看未入库」。</div>';
  } else {
    el.playlistTracks.innerHTML = visible
      .map((t) => {
        const isCurrent = state.current && state.current.kind === 'online' && state.current.uid === t.uid;
        const playLabel = isCurrent && state.playing ? '暂停' : '试听';
        // 网易云没有音源的曲目：不许试听、不给下载按钮，和检索页一样明确标出来
        const noSource = t.playable === false && !t.downloaded;
        const actions = t.downloaded
          ? '<span class="badge badge-saved">已在曲库</span>'
          : noSource
            ? '<span class="badge badge-off" title="网易云没有可用音源：会员专享、已下架或无版权">无音源</span>'
            : '<button class="mini-btn accent" data-act="download">下载</button>';
        return (
          '<div class="playlist-row' + (noSource ? ' no-source' : '') + '" data-uid="' + esc(t.uid) + '">' +
          '<span class="pl-index">' + (order.get(t.uid) || '') + '</span>' +
          '<span class="pl-title" title="' + esc(t.title) + '">' + esc(t.title) + '</span>' +
          '<span class="pl-artist" title="' + esc(t.artist) + '">' + esc(t.artist) + '</span>' +
          '<span class="pl-dur">' + fmtDuration(t.durationMs) + '</span>' +
          '<span class="pl-actions">' +
          '<button class="mini-btn" data-act="preview"' +
            (noSource ? ' disabled title="没有可用音源，无法试听"' : '') + '>' + playLabel + '</button>' +
          actions +
          '</span>' +
          '</div>'
        );
      })
      .join('');
  }

  el.playlistActions.classList.remove('hidden');
  el.btnPlaylistSync.disabled = false;
  el.btnPlaylistSync.textContent = '与远端同步';
  el.btnPlaylistStart.disabled = pending === 0;
  el.btnPlaylistStart.textContent = pending
    ? '下载全部未入库 ' + pending + ' 首' + (noSource ? '（跳过 ' + noSource + ' 首无音源）' : '')
    : noSource
      ? '未入库的曲目都没有音源'
      : '曲目均已入库';
}

// 播放/暂停状态变化时只切换按钮文案，避免整表重绘
function updatePlaylistPlayButtons() {
  if (el.playlistMask.classList.contains('hidden')) return;
  const activeUid = state.current && state.current.kind === 'online' ? state.current.uid : '';
  el.playlistTracks.querySelectorAll('.playlist-row[data-uid]').forEach((row) => {
    const btn = row.querySelector('button[data-act="preview"]');
    if (!btn) return;
    const isCurrent = state.playing && row.dataset.uid === activeUid;
    btn.textContent = isCurrent ? '暂停' : '试听';
  });
}

// 点歌单里某一首：以当前筛选结果为播放队列，方便连听
function playPlaylistTrack(uid) {
  if (state.current && state.current.kind === 'online' && state.current.uid === uid) {
    if (state.playing) audio.pause();
    else audio.play().catch((err) => toast('无法播放：' + err.message, true));
    return;
  }
  const track = state.playlistTracks.find((t) => t.uid === uid);
  // 已知没有音源的曲目不去请求音频，直接把原因留在播放器上（toast 一闪而过，看不清是哪首）
  if (track && track.playable === false) {
    showNotice('「' + (track.title || '这首') + '」没有可用音源（会员专享 / 已下架 / 无版权），无法试听');
    return;
  }
  const visible = playlistVisibleTracks();
  const list = visible.some((t) => t.uid === uid) ? visible : state.playlistTracks;
  // 队列里剔掉已知没有音源的曲目，连播时不会因为它们突然中断
  const items = list.filter((t) => t.playable !== false).map(queueItemFromResult);
  const index = items.findIndex((item) => item.uid === uid);
  if (index < 0) return;
  startQueue(items, index);
}

// 把「这首没有音源」记进歌单快照，下次打开列表还能看到标记
function savePlaylistTrackState(uid, playable) {
  if (!state.playlist) return;
  api('/api/playlists/' + encodeURIComponent(state.playlist.id) + '/track', {
    method: 'POST',
    body: JSON.stringify({ uid, playable }),
  }).catch(() => {});
}

// 单首按需下载：与检索结果页的下载行为一致，下完就标成「已在曲库」
async function downloadPlaylistTrack(uid, btn) {
  const track = state.playlistTracks.find((t) => t.uid === uid);
  if (!track) return;
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span>';
  try {
    const data = await api('/api/download', { method: 'POST', body: JSON.stringify({ uid }) });
    track.downloaded = true;
    track.libraryId = data.track.id;
    renderStats(data.library);
    toast((data.duplicate ? '曲库中已存在：' : '已保存到本地：') + data.track.title);
    await loadLibrary();
    renderPlaylistDetail();
    await loadSavedPlaylists();
  } catch (err) {
    // 会员专享 / 已下架这类「没有音源」的错误，直接把这行标成无音源，省得反复点
    if (/无免费音频|没有音源|已下架|需会员|需要会员/.test(err.message || '')) {
      track.playable = false;
      renderPlaylistDetail();
      savePlaylistTrackState(uid, false);
    } else {
      btn.disabled = false;
      btn.textContent = '下载';
    }
    toast(err.message, true);
  }
}

// keepStatus：保留同步/下载的提示与进度，用于刷新列表时不让用户看不到结果
function applyPlaylistDetail(data, keepStatus) {
  const switched = !state.playlist || state.playlist.id !== data.playlist.id;
  state.playlist = data.playlist;
  state.playlistTracks = data.tracks || [];
  if (switched) {
    el.playlistSearch.value = '';
    el.playlistOnlyPending.checked = false;
  }
  if (!keepStatus) {
    hidePlaylistNote();
    el.playlistProgress.classList.add('hidden');
  }
  renderPlaylistDetail();
  detectPlaylistAvailability();
}

// 旧版本保存的歌单没有音源信息：打开时自动补全一次，之后就能看到哪些曲目没有音源
async function detectPlaylistAvailability() {
  const info = state.playlist;
  if (!info || state.availDetecting) return;
  const unknown = state.playlistTracks.filter((t) => t.playable == null).length;
  if (!unknown) return;
  state.availDetecting = true;
  el.playlistSyncNote.classList.remove('hidden');
  el.playlistSyncNote.textContent = '正在补全音源状态（' + unknown + ' 首，首次可能稍慢）…';
  try {
    const data = await api('/api/playlists/' + encodeURIComponent(info.id) + '/availability', {
      method: 'POST',
    });
    if (!state.playlist || state.playlist.id !== info.id) return;
    state.playlistTracks = data.tracks || state.playlistTracks;
    hidePlaylistNote();
    renderPlaylistDetail();
    toast(
      '已补全音源状态：' + (data.updated || 0) + ' 首，其中 ' + (data.blocked || 0) + ' 首没有音源'
    );
  } catch (err) {
    el.playlistSyncNote.textContent = '补全音源状态失败：' + err.message + '（可点「与远端同步」重试）';
  } finally {
    state.availDetecting = false;
  }
}

// 导入即保存：快照进「我的歌单」，是否下载由用户再决定
async function importPlaylist() {
  const url = el.playlistUrl.value.trim();
  if (!url) {
    toast('请粘贴歌单链接或 ID', true);
    return;
  }
  el.btnPlaylistImport.disabled = true;
  el.btnPlaylistImport.innerHTML = '<span class="spinner"></span>读取';
  try {
    const data = await api('/api/playlists', { method: 'POST', body: JSON.stringify({ url }) });
    applyPlaylistDetail(data);
    el.playlistUrl.value = '';
    await loadSavedPlaylists();
    toast((data.existed ? '已更新歌单快照：' : '已导入歌单：') + data.playlist.name);
  } catch (err) {
    toast('读取歌单失败：' + err.message, true);
  } finally {
    el.btnPlaylistImport.disabled = false;
    el.btnPlaylistImport.textContent = '导入';
  }
}

async function openSavedPlaylist(id) {
  try {
    // 详情只读本地快照，断网也能看；要更新再去点「与远端同步」
    const data = await api('/api/playlists/' + encodeURIComponent(id));
    applyPlaylistDetail(data);
    openPlaylistModal();
  } catch (err) {
    toast('读取歌单失败：' + err.message, true);
  }
}

function renderSyncNote(data) {
  const added = data.added || [];
  const removed = data.removed || [];
  el.playlistSyncNote.classList.remove('hidden');
  if (!added.length && !removed.length) {
    el.playlistSyncNote.textContent = '已与远端同步：曲目没有变化。';
    return;
  }
  const brief = (list) => list.slice(0, 3).map((t) => t.title).join('、') + (list.length > 3 ? ' 等' : '');
  const parts = [];
  if (added.length) parts.push('新增 ' + added.length + ' 首（' + brief(added) + '）');
  if (removed.length) parts.push('移出 ' + removed.length + ' 首（' + brief(removed) + '）');
  el.playlistSyncNote.textContent = '已与远端同步：' + parts.join('，') + '。';
}

async function syncPlaylist() {
  const info = state.playlist;
  if (!info) return;
  el.btnPlaylistSync.disabled = true;
  el.btnPlaylistSync.textContent = '同步中';
  el.playlistProgress.classList.add('hidden');
  try {
    const data = await api('/api/playlists/' + encodeURIComponent(info.id) + '/sync', { method: 'POST' });
    applyPlaylistDetail(data, true);
    renderSyncNote(data);
    await loadSavedPlaylists();
    const added = (data.added || []).length;
    const removed = (data.removed || []).length;
    toast(added || removed ? '已同步：新增 ' + added + ' 首，移出 ' + removed + ' 首' : '已同步：曲目没有变化');
  } catch (err) {
    toast('同步失败：' + err.message, true);
  } finally {
    el.btnPlaylistSync.disabled = false;
    el.btnPlaylistSync.textContent = '与远端同步';
  }
}

async function syncSavedPlaylist(id, btn) {
  if (btn) {
    btn.disabled = true;
    btn.textContent = '同步中';
  }
  try {
    const data = await api('/api/playlists/' + encodeURIComponent(id) + '/sync', { method: 'POST' });
    if (state.playlist && state.playlist.id === id) {
      applyPlaylistDetail(data, true);
      renderSyncNote(data);
    }
    await loadSavedPlaylists();
    const added = (data.added || []).length;
    const removed = (data.removed || []).length;
    toast(
      '已同步《' + data.playlist.name + '》：' + (added || removed ? '新增 ' + added + ' 首，移出 ' + removed + ' 首' : '曲目没有变化')
    );
  } catch (err) {
    toast('同步失败：' + err.message, true);
    await loadSavedPlaylists();
  }
}

function stopPlaylistWatch() {
  if (state.playlistJobTimer) {
    clearInterval(state.playlistJobTimer);
    state.playlistJobTimer = null;
  }
}

async function downloadPlaylistPending() {
  const info = state.playlist;
  if (!info) return;
  stopPlaylistWatch();
  el.btnPlaylistStart.disabled = true;
  el.playlistProgress.classList.remove('hidden');
  el.playlistFill.style.width = '0%';
  el.playlistText.textContent = '准备下载…';
  try {
    const data = await api('/api/playlists/' + encodeURIComponent(info.id) + '/download', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    el.playlistText.textContent =
      '开始下载 0/' + data.total + (data.skipped ? '（跳过 ' + data.skipped + ' 首无音源）' : '');
    state.playlistJobTimer = setInterval(() => watchPlaylistJob(info.id, data.jobId), 700);
  } catch (err) {
    el.btnPlaylistStart.disabled = false;
    el.playlistText.textContent = '启动失败：' + err.message;
    toast('歌单下载启动失败：' + err.message, true);
  }
}

async function watchPlaylistJob(playlistId, jobId) {
  try {
    const job = await api('/api/playlists/job/' + jobId);
    const pct = job.total ? Math.round((job.done / job.total) * 100) : 0;
    el.playlistFill.style.width = pct + '%';
    el.playlistText.textContent = job.finished
      ? '完成：新增 ' + job.ok + ' 首，已在曲库 ' + job.duplicate + ' 首，失败 ' + job.failed + ' 首'
      : '下载中 ' + job.done + '/' + job.total + (job.current ? ' · ' + job.current : '');
    if (!job.finished) return;
    stopPlaylistWatch();
    if (job.errors.length) {
      el.playlistSyncNote.classList.remove('hidden');
      el.playlistSyncNote.textContent =
        '失败 ' + job.failed + ' 首（多为会员曲目或已下架）：' + job.errors.slice(0, 3).join('；');
    }
    await loadLibrary();
    // 重新取详情，刷新「已在曲库」标记与可下载数量
    const data = await api('/api/playlists/' + encodeURIComponent(playlistId));
    applyPlaylistDetail(data, true);
    await loadSavedPlaylists();
    toast('歌单下载完成：新增 ' + job.ok + ' 首，失败 ' + job.failed + ' 首', job.failed > 0);
  } catch (err) {
    stopPlaylistWatch();
    el.playlistText.textContent = '获取进度失败：' + err.message;
  }
}

async function removeSavedPlaylist(id) {
  const found = state.playlists.find((p) => p.id === id);
  const name = found ? found.name : '该歌单';
  if (!confirm('从「我的歌单」中移除《' + name + '》？已下载的歌曲仍保留在曲库。')) return;
  try {
    await api('/api/playlists/' + encodeURIComponent(id), { method: 'DELETE' });
    if (state.playlist && state.playlist.id === id) {
      state.playlist = null;
      state.playlistTracks = [];
      renderPlaylistDetail();
      closePlaylistModal();
    }
    await loadSavedPlaylists();
    toast('已移除歌单：' + name);
  } catch (err) {
    toast(err.message, true);
  }
}

function openImportModal() {
  el.playlistUrl.value = '';
  openPlaylistModal();
}

el.btnPlImport.addEventListener('click', openImportModal);
el.btnPlaylistClose.addEventListener('click', closePlaylistModal);
el.playlistMask.addEventListener('click', (event) => {
  if (event.target === el.playlistMask) closePlaylistModal();
});
el.btnPlaylistImport.addEventListener('click', importPlaylist);
el.btnPlaylistSync.addEventListener('click', syncPlaylist);
el.btnPlaylistStart.addEventListener('click', downloadPlaylistPending);
el.playlistUrl.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    importPlaylist();
  }
});
el.btnPlRefresh.addEventListener('click', async () => {
  await loadSavedPlaylists();
  toast('歌单列表已刷新');
});
el.plSearchInput.addEventListener('input', renderSavedPlaylists);
el.playlistSearch.addEventListener('input', renderPlaylistDetail);
el.playlistOnlyPending.addEventListener('change', renderPlaylistDetail);
el.playlistTracks.addEventListener('click', (event) => {
  const row = event.target.closest('.playlist-row');
  if (!row) return;
  const uid = row.dataset.uid;
  const btn = event.target.closest('button[data-act]');
  if (!btn) return playPlaylistTrack(uid);
  if (btn.dataset.act === 'preview') playPlaylistTrack(uid);
  if (btn.dataset.act === 'download') downloadPlaylistTrack(uid, btn);
});
el.plList.addEventListener('click', (event) => {
  const row = event.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  const btn = event.target.closest('button[data-act]');
  const act = btn ? btn.dataset.act : 'open';
  if (act === 'sync') return syncSavedPlaylist(id, btn);
  if (act === 'remove') return removeSavedPlaylist(id);
  return openSavedPlaylist(id);
});

/* ------------------------------ 歌词 ------------------------------ */

// 解析 LRC：支持一行多个时间标签与 [mm:ss.xxx] / [mm:ss:xx]
function parseLrc(text) {
  const lines = [];
  String(text || '')
    .split(/\r?\n/)
    .forEach((raw) => {
      const stamps = raw.match(/\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]/g);
      if (!stamps) return;
      const content = raw.replace(/\[[^\]]*\]/g, '').trim();
      if (!content) return;
      stamps.forEach((stamp) => {
        const m = stamp.match(/\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/);
        const ms =
          (Number(m[1]) * 60 + Number(m[2])) * 1000 + (m[3] ? Number(m[3].padEnd(3, '0')) : 0);
        lines.push({ t: ms, text: content });
      });
    });
  lines.sort((a, b) => a.t - b.t);
  return lines;
}

function setLyricsOpen(open) {
  state.lyricsOpen = !!open;
  el.lyricsPanel.classList.toggle('hidden', !state.lyricsOpen);
  el.btnLyrics.classList.toggle('active', state.lyricsOpen);
  try {
    localStorage.setItem('lyricsOpen', state.lyricsOpen ? '1' : '0');
  } catch (err) {
    /* 隐私模式下忽略 */
  }
  if (state.lyricsOpen) {
    if (state.current) loadLyrics(state.current);
    else el.lyricsBody.innerHTML = '<div class="lyrics-empty">播放一首歌后显示歌词</div>';
  }
  updateFloatLyrics();
}

async function loadLyrics(item) {
  if (!item) return;
  const key = item.kind === 'local' ? 'local:' + item.libraryId : 'online:' + item.uid;
  state.lyricsKey = key;
  if (state.lyricsCache.has(key)) {
    applyLyrics(state.lyricsCache.get(key));
    return;
  }
  el.lyricsSource.textContent = '';
  el.lyricsBody.innerHTML = '<div class="lyrics-empty">正在加载歌词…</div>';
  try {
    const params = new URLSearchParams();
    if (item.kind === 'local') params.set('libraryId', item.libraryId);
    if (item.uid) params.set('uid', item.uid);
    const data = await api('/api/lyrics?' + params.toString());
    if (state.lyricsKey !== key) return; // 已经切歌了
    state.lyricsCache.set(key, data);
    applyLyrics(data);
  } catch (err) {
    if (state.lyricsKey !== key) return;
    el.lyricsBody.innerHTML = '<div class="lyrics-empty">歌词加载失败：' + esc(err.message) + '</div>';
  }
}

function applyLyrics(data) {
  const lines = parseLrc(data && data.lrc);
  state.lyricsLines = lines;
  state.lyricIndex = -1;
  el.lyricsSource.textContent = (data && data.sourceLabel) || '';
  if (!lines.length) {
    el.lyricsBody.innerHTML =
      '<div class="lyrics-empty">暂无歌词：可把同名 .lrc 文件放进 library 目录，或换一首有歌词的歌。</div>';
    // 这首没有歌词：把桌面歌词清空，别停在上首的最后一句
    pushDesktopLyricsLines();
    return;
  }
  el.lyricsBody.innerHTML = lines
    .map((line, i) => '<div class="lyric-line" data-i="' + i + '">' + esc(line.text) + '</div>')
    .join('');
  syncLyrics(audio.currentTime || 0, true);
  updateFloatLyrics();
}

// 按播放进度高亮当前行并滚动到中间
function syncLyrics(seconds, force) {
  const lines = state.lyricsLines;
  if (!lines.length) return;
  const ms = (seconds || 0) * 1000;
  let index = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].t <= ms + 120) index = i;
    else break;
  }
  if (index === state.lyricIndex && !force) return;
  state.lyricIndex = index;
  // 桌面歌词窗跟着歌词行一起更新
  pushDesktopLyricsLines();
  const nodes = el.lyricsBody.children;
  for (let i = 0; i < nodes.length; i += 1) nodes[i].classList.toggle('active', i === index);
  if (index >= 0 && nodes[index]) {
    const body = el.lyricsBody;
    // 用相对滚动容器的位置计算，避免 offsetParent 因布局切换而改变导致滚动错位
    const bodyRect = body.getBoundingClientRect();
    const nodeRect = nodes[index].getBoundingClientRect();
    const offset = nodeRect.top - bodyRect.top + body.scrollTop;
    const top = offset - body.clientHeight / 2 + nodeRect.height / 2;
    body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
}

function bindLyrics() {
  el.btnLyrics.addEventListener('click', () => setLyricsOpen(!state.lyricsOpen));
  el.btnLyricsClose.addEventListener('click', () => setLyricsOpen(false));
  el.lyricsBody.addEventListener('click', (event) => {
    const node = event.target.closest('.lyric-line');
    if (!node) return;
    const line = state.lyricsLines[Number(node.dataset.i)];
    if (!line) return;
    audio.currentTime = line.t / 1000;
    syncLyrics(audio.currentTime, true);
  });
}

/* ------------------------------ 桌面歌词 ------------------------------ */

// 真正浮在桌面上的歌词窗由后台用 PowerShell + WPF 拉起（浏览器窗口做不到置顶 + 透明），
// 这里只负责：把「当前行 / 下一句」推过去，以及编辑它的样式配置
const DL_DEFAULTS = {
  enabled: false,
  lines: 2,
  fontSize: 30,
  color: '#35e0b0',
  subColor: '#ffffff',
  outline: '#000000',
  locked: false,
  orientation: 'horizontal',
};

function dlConfig() {
  return Object.assign({}, DL_DEFAULTS, state.dlConfig || {});
}

function applyDlState(data) {
  if (!data) return;
  state.dlConfig = Object.assign({}, DL_DEFAULTS, data.config || {});
  state.dlSupported = data.supported !== false;
  // 开关以「配置开启 + 窗口真的在跑」为准：窗口被意外关掉时界面不会一直显示已开启
  state.dlEnabled = !!(state.dlConfig.enabled && data.running);
  state.dlError = data.error || '';
  watchDlRunning();
}

// 桌面歌词窗右上角的 × 会直接把它关掉（服务端结束进程），这里隔几秒对一下状态，
// 免得设置弹窗里的勾选框还显示「已开启」
let dlWatchTimer = null;
function watchDlRunning() {
  if (!state.dlEnabled) {
    clearInterval(dlWatchTimer);
    dlWatchTimer = null;
    return;
  }
  if (dlWatchTimer) return;
  dlWatchTimer = setInterval(checkDlRunning, 4000);
}

async function checkDlRunning() {
  let data = null;
  try {
    data = await api('/api/desktop-lyrics');
  } catch (err) {
    return;
  }
  if (!data || data.running) return;
  clearInterval(dlWatchTimer);
  dlWatchTimer = null;
  applyDlState(data);
  renderDlForm();
  toast('桌面歌词已关闭');
}

function renderDlForm() {
  const cfg = dlConfig();
  el.dlEnabled.checked = !!cfg.enabled;
  el.dlLocked.checked = !!cfg.locked;
  el.dlFontSize.value = String(cfg.fontSize);
  el.dlFontSizeVal.textContent = String(cfg.fontSize);
  el.dlColor.value = cfg.color;
  el.dlSubColor.value = cfg.subColor;
  el.dlOutline.value = cfg.outline;
  el.dlLines.querySelectorAll('button[data-lines]').forEach((btn) => {
    btn.classList.toggle('active', Number(btn.dataset.lines) === (Number(cfg.lines) === 1 ? 1 : 2));
  });
  el.dlOrientation.querySelectorAll('button[data-orientation]').forEach((btn) => {
    btn.classList.toggle('active', (btn.dataset.orientation || 'horizontal') === (cfg.orientation || 'horizontal'));
  });
  updateDlPreview();
  el.dlHint.textContent = state.dlError
    ? state.dlError
    : state.dlSupported
      ? state.dlEnabled
        ? '桌面歌词已开启：鼠标移到歌词上会出现控制按钮，拖住可以移动，双击切换锁定。'
        : '关闭时不会启动任何额外进程。'
      : '桌面歌词目前只支持 Windows。';
}

function updateDlPreview() {
  const cfg = dlConfig();
  // 预览按弹窗宽度缩小一档，和在桌面上的观感接近
  el.dlPreviewMain.style.color = cfg.color;
  el.dlPreviewMain.style.fontSize = Math.round(cfg.fontSize * 0.62) + 'px';
  el.dlPreviewMain.style.textShadow = '0 0 7px ' + cfg.outline + ', 0 0 2px ' + cfg.outline;
  el.dlPreviewSub.style.fontSize = Math.round(cfg.fontSize * 0.45) + 'px';
  el.dlPreviewSub.style.color = cfg.subColor;
  el.dlPreviewSub.style.textShadow = '0 0 5px ' + cfg.outline;
  el.dlPreviewSub.classList.toggle('hidden', Number(cfg.lines) === 1);
}

// 改配置统一走这里：连续拖动滑块/取色时合并成一次请求
let dlPostTimer = null;
let dlPending = {};
async function postDlConfig(patch, immediate) {
  dlPending = Object.assign(dlPending, patch);
  // 带上页面窗口所在那块屏幕的工作区：多屏时歌词就出现在这块屏幕上（并按它算默认位置）
  try {
    if (window.screen && typeof screen.availWidth === 'number' && screen.availWidth > 200) {
      dlPending.screenLeft = Number(screen.availLeft) || 0;
      dlPending.screenTop = Number(screen.availTop) || 0;
      dlPending.screenW = screen.availWidth;
      dlPending.screenH = screen.availHeight;
    }
  } catch (err) {
    /* 拿不到就不传，服务端按主屏处理 */
  }
  clearTimeout(dlPostTimer);
  const send = async () => {
    const body = dlPending;
    dlPending = {};
    try {
      const data = await api('/api/desktop-lyrics/config', { method: 'POST', body: JSON.stringify(body) });
      applyDlState(data);
      renderDlForm();
      return data;
    } catch (err) {
      toast(err.message, true);
      return null;
    }
  };
  if (immediate) return send();
  dlPostTimer = setTimeout(send, 200);
  return null;
}

async function loadDeskLyrics() {
  try {
    const data = await api('/api/desktop-lyrics');
    applyDlState(data);
    renderDlForm();
  } catch (err) {
    el.dlHint.textContent = '读取桌面歌词设置失败：' + err.message;
  }
}

function openDlModal() {
  el.dlMask.classList.remove('hidden');
  renderDlForm();
  loadDeskLyrics();
}

function closeDlModal() {
  el.dlMask.classList.add('hidden');
}

// 把当前行与下一句推给桌面歌词窗（换行或播放状态变化时才发，跟着播放进度走也不会太频繁）
function pushDesktopLyricsLines() {
  if (!state.dlEnabled) return;
  const list = state.lyricsLines || [];
  const index = state.lyricIndex;
  const current = index >= 0 && list[index] ? list[index].text : '';
  const next = index + 1 < list.length && list[index + 1] ? list[index + 1].text : '';
  const playing = !!state.playing;
  if (current === state.dlCurrent && next === state.dlNext && playing === state.dlPlaying) return;
  state.dlCurrent = current;
  state.dlNext = next;
  state.dlPlaying = playing;
  api('/api/desktop-lyrics/lines', { method: 'POST', body: JSON.stringify({ current, next, playing }) }).catch(() => {});
}

// 顶栏/播放器上的按钮：一下开、一下关，不弹设置窗
async function toggleDeskLyrics() {
  if (state.dlEnabled) {
    await setDlEnabled(false);
    return;
  }
  await setDlEnabled(true);
}

async function setDlEnabled(on) {
  if (on && state.dlSupported === false) {
    toast('桌面歌词目前只支持 Windows', true);
    renderDlForm();
    return;
  }
  el.dlEnabled.disabled = true;
  try {
    const data = await api('/api/desktop-lyrics/config', { method: 'POST', body: JSON.stringify({ enabled: on }) });
    applyDlState(data);
    renderDlForm();
    if (on) {
      if (!state.dlEnabled) {
        toast(state.dlError || '桌面歌词启动失败', true);
        return;
      }
      toast('桌面歌词已开启，鼠标移到歌词上会出现控制按钮');
      if (state.current) loadLyrics(state.current);
      pushDesktopLyricsLines();
    } else {
      toast('桌面歌词已关闭');
    }
  } catch (err) {
    toast(err.message, true);
    await loadDeskLyrics();
  } finally {
    el.dlEnabled.disabled = false;
  }
}

function bindDeskLyrics() {
  // 点一下就开/关桌面歌词（不再先弹设置窗）；要改配色、字号，点歌词框右上角的齿轮，或右键这个按钮
  el.btnDeskLyrics.addEventListener('click', () => {
    toggleDeskLyrics();
  });
  el.btnDeskLyrics.addEventListener('contextmenu', (event) => {
    event.preventDefault();
    openDlModal();
  });
  // 歌词框右上角的齿轮被点 -> 服务端用 SSE 推一条事件过来，这里把设置弹窗打开
  if (typeof EventSource !== 'undefined') {
    const events = new EventSource('/api/desktop-lyrics/events');
    events.onmessage = (event) => {
      let data = null;
      try {
        data = JSON.parse(event.data);
      } catch (err) {
        return;
      }
      if (!data || !data.action) return;
      if (data.action === 'settings') {
        openDlModal();
        window.focus();
      } else if (data.action === 'prev') {
        goPrev();
      } else if (data.action === 'next') {
        goNext(false);
      } else if (data.action === 'toggle') {
        togglePlayPause();
      }
    };
  }
  el.btnDlClose.addEventListener('click', closeDlModal);
  el.btnDlClose2.addEventListener('click', closeDlModal);
  el.dlMask.addEventListener('click', (event) => {
    if (event.target === el.dlMask) closeDlModal();
  });
  el.dlEnabled.addEventListener('change', () => setDlEnabled(el.dlEnabled.checked));
  el.dlLocked.addEventListener('change', () => postDlConfig({ locked: el.dlLocked.checked }, true));
  el.dlLines.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-lines]');
    if (!btn) return;
    postDlConfig({ lines: Number(btn.dataset.lines) }, true);
  });
  el.dlOrientation.addEventListener('click', (event) => {
    const btn = event.target.closest('button[data-orientation]');
    if (!btn) return;
    postDlConfig({ orientation: btn.dataset.orientation }, true);
  });
  el.dlFontSize.addEventListener('input', () => {
    el.dlFontSizeVal.textContent = el.dlFontSize.value;
    state.dlConfig = Object.assign(dlConfig(), { fontSize: Number(el.dlFontSize.value) });
    updateDlPreview();
    postDlConfig({ fontSize: Number(el.dlFontSize.value) });
  });
  ['dlColor', 'dlSubColor', 'dlOutline'].forEach((key) => {
    el[key].addEventListener('input', () => {
      state.dlConfig = Object.assign(dlConfig(), {
        color: el.dlColor.value,
        subColor: el.dlSubColor.value,
        outline: el.dlOutline.value,
      });
      updateDlPreview();
      postDlConfig({ color: el.dlColor.value, subColor: el.dlSubColor.value, outline: el.dlOutline.value });
    });
  });
}


/* ------------------------------ 播放器 ------------------------------ */

function updatePlayIcon() {
  el.iconPlay.classList.toggle('hidden', state.playing);
  el.iconPause.classList.toggle('hidden', !state.playing);
}

function setNowPlaying(item) {
  el.nowTitle.textContent = item.title;
  el.nowArtist.textContent = item.artist + (item.album ? ' · ' + item.album : '');
  el.nowBadge.textContent = item.sourceName || '';
  const coverUrl = item.coverPath || item.cover || '';
  el.nowCover.innerHTML = coverUrl
    ? '<img src="' + esc(coverUrl) + '" alt="" onerror="this.parentNode.innerHTML=\'<span>♪</span>\'" />'
    : '<span>♪</span>';
  updateNowDownload();
}

// 正在播放的若还是线上曲目、且曲库里没有，就在播放器上给个「下载」按钮，方便快速入库
function findSavedTrack(item) {
  if (!item) return null;
  if (item.kind === 'local') return state.library.find((t) => t.id === item.libraryId) || null;
  return (
    state.library.find((t) => t.uid === item.uid) ||
    state.library.find((t) => t.title === item.title && t.artist === item.artist) ||
    null
  );
}

function updateNowDownload() {
  const btn = el.btnNowDownload;
  if (!btn) return;
  const item = state.current;
  // 已知没有音源的曲目不该出现下载按钮（点了也只会报错），曲库里已有的同理
  if (!item || item.kind !== 'online' || item.playable === false || findSavedTrack(item)) {
    btn.classList.add('off');
    btn.classList.remove('downloading');
    return;
  }
  btn.classList.remove('off');
  btn.classList.remove('downloading');
  btn.disabled = false;
  btn.title = item.preview
    ? '这首只有 30 秒试听，下载下来的也是试听片段'
    : '下载到本地曲库（' + item.title + '）';
}

function coverPathOf(track) {
  return track.cover ? '/covers/' + encodeURIComponent(track.cover.split('/').pop()) : '';
}

// 统一队列条目：kind = 'local'（已下载）| 'online'（在线试听）
// playable === false 表示已知没有音源（歌单快照里标过的），播放时直接跳过、也不给下载按钮
function queueItemFromResult(result) {
  return {
    kind: 'online',
    uid: result.uid,
    preview: !!result.preview,
    playable: result.playable !== false,
    title: result.title,
    artist: result.artist,
    album: result.album || '',
    durationMs: result.durationMs || 0,
    sourceName: result.sourceName || '',
    cover: result.cover || '',
  };
}

function queueItemFromTrack(track) {
  return {
    kind: 'local',
    libraryId: track.id,
    uid: track.uid,
    title: track.title,
    artist: track.artist,
    album: track.album || '',
    durationMs: track.durationMs || 0,
    sourceName: track.sourceName || '',
    coverPath: coverPathOf(track),
  };
}

function itemKey(item) {
  return item.kind === 'local' ? 'local:' + item.libraryId : 'online:' + item.uid;
}

function queueFromSearch() {
  return state.results.filter((r) => r.playable || r.preview).map(queueItemFromResult);
}

function queueFromLibrary() {
  return libraryFiltered().map(queueItemFromTrack);
}

// 队列里已知没有音源的线上曲目：不加载音频（设成「当前」会让人以为在播，还会冒出下载按钮）
function isDeadItem(item) {
  return !!(item && item.kind === 'online' && item.playable === false);
}

// 随机挑一首（队列只有一首时就是它自己）
function randomIndex(from) {
  const total = state.queue.length;
  if (total <= 1) return 0;
  let next = from;
  while (next === from) next = Math.floor(Math.random() * total);
  return next;
}

// 下一首的索引：随机模式随机挑；顺序模式到末尾返回 -1；其余模式回绕
function nextIndexFrom(from) {
  const total = state.queue.length;
  if (!total) return -1;
  if (state.playMode === 'shuffle') return randomIndex(from);
  if (from + 1 < total) return from + 1;
  if (state.playMode === 'sequential') return -1;
  return 0;
}

// 找不到音源时同步进歌单快照：列表里立刻变成「无音源」，下载按钮也随之消失，下次打开还在
function markPlaylistTrackUnavailable(uid) {
  const track = state.playlistTracks.find((t) => t.uid === uid);
  if (!track || track.playable === false) return;
  track.playable = false;
  savePlaylistTrackState(uid, false);
  if (!el.playlistMask.classList.contains('hidden')) renderPlaylistDetail();
}

// 连播时才发现的「没有音源」：标记这首歌、留一条常驻提示，然后自动跳到下一首。
// 连续好几首都失败就停下来（队列里可能全是失效链接，没必要一直请求）
let runtimeFailStreak = 0;
function handleUnavailableItem(item, reason) {
  if (!item || item.kind !== 'online' || item.playable === false) return false;
  item.playable = false;
  runtimeFailStreak += 1;
  markPlaylistTrackUnavailable(item.uid);
  updateNowDownload();
  renderSearch();
  renderQueue();
  const note = '「' + item.title + '」' + (reason || '没有可用音源');
  if (runtimeFailStreak > 3) {
    state.playing = false;
    updatePlayIcon();
    showNotice('连续 ' + runtimeFailStreak + ' 首都没有可用音源，已停止播放');
    return true;
  }
  showNotice(note + '，已自动跳过');
  goNext(true);
  return true;
}

async function playQueueAt(index, options) {
  const opts = options || {};
  if (index < 0 || index >= state.queue.length) return;
  // 已知没有音源的曲目直接跳过：先把它们从「要播的这首」里排除掉，别让连播到这里卡住
  const first = index;
  const skipped = [];
  let idx = index;
  while (idx >= 0 && isDeadItem(state.queue[idx])) {
    skipped.push(state.queue[idx]);
    idx = nextIndexFrom(idx);
    if (idx === first || skipped.length >= state.queue.length) {
      idx = -1;
      break;
    }
  }
  const skippedNote = skipped.length
    ? '「' + skipped[0].title + '」' + (skipped.length > 1 ? ' 等 ' + skipped.length + ' 首' : '') +
      '没有可用音源'
    : '';
  if (idx < 0) {
    state.playing = false;
    updatePlayIcon();
    renderQueue();
    showNotice(skippedNote ? skippedNote + '，队列里没有能播放的了' : '队列里没有能播放的曲目了');
    return;
  }
  if (skippedNote) showNotice(skippedNote + '，已自动跳过');
  else if (!opts.auto) clearNotice();
  index = idx;
  const item = state.queue[index];
  state.index = index;
  state.current = item;
  setNowPlaying(item);
  // 歌词面板开着就顺手取这首的歌词，收起时清掉旧歌词避免串行显示
  // 歌词面板 / 桌面歌词任一开启，都要加载歌词
  if (state.lyricsOpen || state.dlEnabled) loadLyrics(item);
  else {
    state.lyricsLines = [];
    state.lyricIndex = -1;
    state.lyricsKey = '';
  }
  audio.src =
    item.kind === 'local'
      ? '/api/stream/' + encodeURIComponent(item.libraryId)
      : '/api/preview?uid=' + encodeURIComponent(item.uid);
  audio.currentTime = 0;
  try {
    await audio.play();
    state.playing = true;
    runtimeFailStreak = 0;
  } catch (err) {
    state.playing = false;
    // 被下一首打断（AbortError）属于正常切换，不算这首歌有问题
    if (!(err && err.name === 'AbortError')) {
      if (item.kind === 'online') handleUnavailableItem(item, '没有可用音源');
      else toast('无法播放：' + (err.message || '音频加载失败'), true);
    }
  }
  updatePlayIcon();
  renderSearch();
  renderLibrary();
  renderQueue(true);
}

function startQueue(items, index) {
  if (!items.length) return;
  state.queue = items;
  playQueueAt(Math.max(0, Math.min(index, items.length - 1)));
}

function playFromSearch(uid) {
  if (state.current && itemKey(state.current) === 'online:' + uid) {
    if (state.playing) audio.pause();
    else audio.play();
    return;
  }
  const playable = state.results.filter((r) => r.playable || r.preview);
  const index = playable.findIndex((r) => r.uid === uid);
  if (index < 0) return;
  startQueue(playable.map(queueItemFromResult), index);
}

function playFromLibrary(id) {
  if (state.current && itemKey(state.current) === 'local:' + id) {
    if (state.playing) audio.pause();
    else audio.play();
    return;
  }
  const filtered = libraryFiltered();
  let index = filtered.findIndex((t) => t.id === id);
  if (index >= 0) {
    startQueue(filtered.map(queueItemFromTrack), index);
    return;
  }
  const allIndex = state.library.findIndex((t) => t.id === id);
  if (allIndex < 0) return;
  startQueue(state.library.map(queueItemFromTrack), allIndex);
}

/* ------------------------------ 播放模式 ------------------------------ */

const PLAY_MODE_ORDER = ['list', 'single', 'shuffle', 'sequential'];

const PLAY_MODE_META = {
  list: {
    label: '列表循环',
    svg:
      '<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>' +
      '<path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>',
  },
  single: {
    label: '单曲循环',
    svg:
      '<path d="M17 1l4 4-4 4"/><path d="M3 11V9a4 4 0 0 1 4-4h14"/>' +
      '<path d="M7 23l-4-4 4-4"/><path d="M21 13v2a4 4 0 0 1-4 4H3"/>' +
      '<text x="9.2" y="15.6" font-size="7" font-family="sans-serif" stroke="none" fill="currentColor">1</text>',
  },
  shuffle: {
    label: '随机播放',
    svg:
      '<path d="M16 3h5v5"/><path d="M4 20L21 3"/>' +
      '<path d="M21 16v5h-5"/><path d="M15 15l6 6"/><path d="M4 4l5 5"/>',
  },
  sequential: {
    label: '顺序播放',
    svg: '<path d="M4 12h13"/><path d="M12 6l6 6-6 6"/><path d="M20 5v14"/>',
  },
};

function applyPlayMode(mode, silent) {
  state.playMode = PLAY_MODE_META[mode] ? mode : 'list';
  const meta = PLAY_MODE_META[state.playMode];
  el.iconMode.innerHTML = meta.svg;
  el.btnMode.dataset.mode = state.playMode;
  el.btnMode.title = '播放模式：' + meta.label + '（点击切换）';
  try {
    localStorage.setItem('playMode', state.playMode);
  } catch (err) {
    /* 隐私模式下忽略 */
  }
  if (!silent) toast('播放模式：' + meta.label);
}

function cyclePlayMode() {
  const current = PLAY_MODE_ORDER.indexOf(state.playMode);
  applyPlayMode(PLAY_MODE_ORDER[(current + 1) % PLAY_MODE_ORDER.length]);
}

/* ------------------------------ 明亮 / 暗色模式 ------------------------------ */

const THEME_FADE_MS = 260;

function applyTheme(theme, silent) {
  const next = theme === 'light' ? 'light' : 'dark';
  const paint = () => {
    document.documentElement.dataset.theme = next;
    el.iconSun.classList.toggle('hidden', next === 'light');
    el.iconMoon.classList.toggle('hidden', next !== 'light');
    el.btnTheme.title = next === 'light' ? '切换到暗色模式' : '切换到明亮模式';
  };
  const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  if (!silent && !reduceMotion && typeof document.startViewTransition === 'function') {
    // 整页一次性替换并交叉淡入淡出，避免深色底与浅色底之间硬切造成的刺眼闪烁
    document.startViewTransition(paint);
  } else if (!silent && !reduceMotion) {
    // 老内核回退：临时打开根节点上的颜色过渡
    const root = document.documentElement;
    root.classList.add('theme-fade');
    paint();
    setTimeout(() => root.classList.remove('theme-fade'), THEME_FADE_MS + 60);
  } else {
    paint();
  }

  try {
    localStorage.setItem('theme', next);
  } catch (err) {
    /* 隐私模式下忽略 */
  }
  if (!silent) toast(next === 'light' ? '已切换到明亮模式' : '已切换到暗色模式');
}

// 下一首：随机模式下随机挑一首；顺序模式到末尾即停；其余模式回绕
function goNext(auto) {
  if (!state.queue.length) return;
  const next = nextIndexFrom(state.index);
  if (next < 0) {
    state.playing = false;
    updatePlayIcon();
    if (auto) toast('已播放到队列末尾（顺序播放）');
    return;
  }
  playQueueAt(next, { auto: !!auto });
}

function goPrev() {
  if (!state.queue.length) return;
  if (state.playMode === 'shuffle') {
    playQueueAt(randomIndex(state.index));
    return;
  }
  playQueueAt(state.index <= 0 ? state.queue.length - 1 : state.index - 1);
}

/* ------------------------------ 播放队列面板 ------------------------------ */

function renderQueue(scrollToActive) {
  const count = state.queue.length;
  el.queueCount.textContent = count;
  el.queueTotal.textContent = count + ' 首';

  if (!count) {
    el.queueList.innerHTML =
      '<div class="empty"><strong>队列是空的</strong>在检索结果或曲库里点「播放 / 试听」，当前列表会自动成为播放队列。</div>';
    return;
  }

  el.queueList.innerHTML = state.queue
    .map((item, index) => {
      const active = index === state.index;
      const dead = isDeadItem(item);
      return (
        '<div class="q-row' + (active ? ' active' : '') + (dead ? ' no-source' : '') + '" data-index="' + index + '">' +
        '<span class="q-index">' + (active ? '♪' : index + 1) + '</span>' +
        '<div class="row-main">' +
        '<div class="row-title">' + esc(item.title) + '</div>' +
        '<div class="row-sub">' + esc(item.artist) + (item.sourceName ? ' · ' + esc(item.sourceName) : '') +
        (dead ? ' · <span class="badge badge-off">无音源</span>' : '') + '</div>' +
        '</div>' +
        '<span class="row-dur">' + fmtDuration(item.durationMs) + '</span>' +
        '<div class="q-actions">' +
        '<button class="mini-btn" data-act="up"' + (index === 0 ? ' disabled' : '') + ' title="上移">↑</button>' +
        '<button class="mini-btn" data-act="down"' + (index === count - 1 ? ' disabled' : '') + ' title="下移">↓</button>' +
        '<button class="mini-btn danger" data-act="remove"' + (active ? ' disabled' : '') + ' title="移出队列">移除</button>' +
        '</div>' +
        '</div>'
      );
    })
    .join('');

  if (scrollToActive) {
    const activeRow = el.queueList.querySelector('.q-row.active');
    if (activeRow) activeRow.scrollIntoView({ block: 'center' });
  }
}

function toggleQueuePanel(show) {
  const willShow = typeof show === 'boolean' ? show : el.queuePanel.classList.contains('hidden');
  el.queuePanel.classList.toggle('hidden', !willShow);
  if (willShow) {
    renderQueue(false);
    // 面板刚从 display:none 变成可见，要等一帧才有布局，才能滚到正在播放的那一首
    requestAnimationFrame(() => {
      const activeRow = el.queueList.querySelector('.q-row.active');
      if (activeRow) activeRow.scrollIntoView({ block: 'center' });
    });
  }
}

/* ------------------------------ 同步到 U 盘 / 规范化 ------------------------------ */

const SYNC_DRIVE_TYPE = { removable: '可移动磁盘', fixed: '本地磁盘', cdrom: '光驱', network: '网络磁盘', unknown: '磁盘' };

function driveLabel(drive) {
  const type = SYNC_DRIVE_TYPE[drive.type] || '磁盘';
  const space = drive.ready ? '剩余 ' + fmtSize(drive.freeBytes) : '未插入介质';
  return drive.id + (drive.name ? ' ' + drive.name : '') + ' · ' + type + ' · ' + space;
}

let syncBusy = false;
let syncOutcome = null; // null：未同步 | done：已完成 | error：失败待重试

function resetSyncButton() {
  syncBusy = false;
  syncOutcome = null;
  el.btnSyncStart.disabled = false;
  el.btnSyncStart.textContent = '开始同步';
}

// 同步结束后按钮改为「完成 / 重试」，避免看起来像没执行过
function finishSyncButton(outcome) {
  syncBusy = false;
  syncOutcome = outcome;
  el.btnSyncStart.disabled = false;
  el.btnSyncStart.textContent = outcome === 'done' ? '完成' : '重试';
}

async function openSyncModal() {
  el.syncMask.classList.remove('hidden');
  el.syncProgress.classList.add('hidden');
  el.syncText.textContent = '';
  el.syncText.classList.remove('sync-error');
  el.syncFill.style.width = '0%';
  el.driveSelect.innerHTML = '<option>正在读取磁盘…</option>';
  resetSyncButton();
  el.syncHint.textContent = '曲库共 ' + state.library.length + ' 首，会原样复制到所选磁盘（文件名与标签已规范化）。';

  try {
    const data = await api('/api/drives');
    const list = data.drives || [];
    if (!list.length) {
      el.driveSelect.innerHTML = '<option value="">未检测到可用磁盘</option>';
      return;
    }
    el.driveSelect.innerHTML = list
      .map(
        (d) =>
          '<option value="' + esc(d.id) + '"' + (d.ready ? '' : ' disabled') + '>' + esc(driveLabel(d)) + '</option>'
      )
      .join('');
    const preferred = list.find((d) => d.ready && d.type === 'removable') || list.find((d) => d.ready);
    if (preferred) el.driveSelect.value = preferred.id;
    if (!preferred) el.syncHint.textContent = '没检测到已插好的 U 盘，请插入后再点击「开始同步」。';
  } catch (err) {
    el.driveSelect.innerHTML = '<option value="">读取磁盘失败</option>';
    toast(err.message, true);
  }
}

function closeSyncModal() {
  if (syncBusy) {
    toast('正在同步中，等复制完成后再关闭', true);
    return;
  }
  el.syncMask.classList.add('hidden');
}

function watchSyncJob(jobId) {
  return new Promise((resolve) => {
    const timer = setInterval(async () => {
      try {
        const data = await api('/api/sync/' + encodeURIComponent(jobId));
        const job = data.job;
        const handled = job.copied + job.failed + (job.skipped || 0);
        const ratio = job.total ? handled / job.total : 1;
        el.syncFill.style.width = Math.round(ratio * 100) + '%';
        el.syncText.textContent =
          '已复制 ' + job.copied + ' 首' + (job.skipped ? ' · 跳过 ' + job.skipped + ' 首（U 盘已有）' : '') +
          ' · 共 ' + job.total + ' 首 · ' + fmtSize(job.bytes) +
          (job.current ? ' · 正在复制：' + job.current : '');
        if (job.done) {
          clearInterval(timer);
          el.syncFill.style.width = '100%';
          if (job.error) {
            el.syncText.classList.add('sync-error');
            el.syncText.textContent = job.error;
            finishSyncButton('error');
            toast(job.error, true);
          } else {
            const parts = ['新增 ' + job.copied + ' 首'];
            if (job.skipped) parts.push('跳过 ' + job.skipped + ' 首（U 盘已有）');
            if (job.failed) parts.push('失败 ' + job.failed + ' 首');
            const message = '同步完成：' + parts.join('，') + ' → ' + job.targetDir;
            el.syncText.textContent = message + (job.errors.length ? '（' + job.errors[0] + '）' : '');
            el.syncHint.textContent = '已同步到 ' + job.targetDir + '，可直接拔下 U 盘使用。';
            finishSyncButton(job.failed ? 'error' : 'done');
            toast('同步完成，新增 ' + job.copied + ' 首' + (job.skipped ? '，跳过 ' + job.skipped + ' 首' : ''), job.failed > 0);
          }
          resolve(job);
        }
      } catch (err) {
        clearInterval(timer);
        finishSyncButton('error');
        el.syncText.classList.add('sync-error');
        el.syncText.textContent = '读取同步进度失败：' + err.message;
        resolve(null);
      }
    }, 500);
  });
}

async function startSync() {
  // 已完成时按钮变成「完成」，此时点击直接关闭弹窗
  if (syncOutcome === 'done') {
    closeSyncModal();
    resetSyncButton();
    return;
  }
  const drive = el.driveSelect.value;
  if (!drive) {
    toast('请选择目标磁盘', true);
    return;
  }
  syncBusy = true;
  syncOutcome = null;
  el.btnSyncStart.disabled = true;
  el.btnSyncStart.innerHTML = '<span class="spinner"></span>同步中';
  el.syncProgress.classList.remove('hidden');
  el.syncText.classList.remove('sync-error');
  el.syncFill.style.width = '0%';
  try {
    const data = await api('/api/sync', {
      method: 'POST',
      body: JSON.stringify({ drive, folder: el.syncFolder.value }),
    });
    await watchSyncJob(data.job.id);
  } catch (err) {
    finishSyncButton('error');
    el.syncText.classList.add('sync-error');
    el.syncText.textContent = err.message;
    toast(err.message, true);
  }
}

/* ------------------------------ 检查更新 ------------------------------ */

// updateInfo：最近一次检查结果；updateBusy：正在下载/替换，避免重复点击
let updateInfo = null;
let updateBusy = false;

function openUpdateModal() {
  el.updateMask.classList.remove('hidden');
}

function closeUpdateModal() {
  el.updateMask.classList.add('hidden');
}

function setUpdateHint(text, isError) {
  el.updateHint.textContent = text;
  el.updateHint.classList.toggle('update-error', !!isError);
}

function resetUpdateProgress() {
  el.updateProgress.classList.add('hidden');
  el.updateFill.style.width = '0%';
  el.updateText.textContent = '';
}

// 把检查结果渲染到弹窗：版本号、发布说明、按钮可用性
function renderUpdateInfo(data) {
  el.verCurrent.textContent = 'v' + data.current;
  el.verLatest.textContent = data.latest ? 'v' + String(data.latest).replace(/^v/i, '') : '—';
  el.updateNotes.classList.add('hidden');
  el.updateNotes.textContent = '';
  el.btnUpdatePage.classList.add('hidden');
  el.btnUpdateApply.disabled = true;
  el.updateDot.classList.toggle('hidden', !data.hasUpdate);

  if (data.error) {
    setUpdateHint(data.error, true);
    return;
  }
  const notice = data.notice ? '（' + data.notice + '）' : '';
  if (!data.hasUpdate) {
    setUpdateHint('当前已是最新版本（v' + data.current + '）。' + notice);
    return;
  }
  if (data.notes) {
    el.updateNotes.innerHTML = renderMarkdown(data.notes);
    el.updateNotes.classList.remove('hidden');
  }
  if (data.htmlUrl) el.btnUpdatePage.classList.remove('hidden');
  if (data.mode === 'exe') {
    setUpdateHint('发现新版本 v' + String(data.latest).replace(/^v/i, '') + '，点「立即更新」自动下载并重启程序。' + notice);
    el.btnUpdateApply.disabled = false;
  } else {
    // 源码运行模式不能替换自己，只提示去拉代码或下 exe
    setUpdateHint(
      '发现新版本 v' + String(data.latest).replace(/^v/i, '') + '。当前是源码运行模式，请在项目目录执行 git pull 更新，或改用绿色版 exe。' + notice
    );
  }
}

async function checkUpdate(options) {
  const opts = options || {};
  // 连点按钮时只保留一次请求，避免重复占用额度
  if (state.updateChecking) return;
  state.updateChecking = true;
  el.btnUpdate.classList.add('spin');
  if (!opts.silent) {
    setUpdateHint('正在从 GitHub 获取最新版本…');
    el.btnUpdateApply.disabled = true;
  }
  try {
    const data = await api('/api/update/check' + (opts.force ? '?force=1' : ''));
    updateInfo = data;
    renderUpdateInfo(data);
    await syncUpdateProgress();
    if (opts.silent && data.hasUpdate) {
      toast('发现新版本 v' + String(data.latest).replace(/^v/i, '') + '，点顶栏的更新按钮可升级');
    }
  } catch (err) {
    if (!opts.silent) setUpdateHint('检查更新失败：' + err.message, true);
  } finally {
    state.updateChecking = false;
    el.btnUpdate.classList.remove('spin');
  }
}

// 轮询下载进度，直到下完或出错
function watchUpdateDownload() {
  return new Promise((resolve, reject) => {
    const timer = setInterval(async () => {
      try {
        const st = await api('/api/update/status');
        if (st.total) {
          const pct = Math.min(100, Math.round((st.received / st.total) * 100));
          el.updateFill.style.width = pct + '%';
          el.updateText.textContent =
            '已下载 ' + fmtSize(st.received) + ' / ' + fmtSize(st.total) + '（' + pct + '%）';
        } else {
          el.updateText.textContent = '已下载 ' + fmtSize(st.received);
        }
        if (st.stage === 'downloaded') {
          clearInterval(timer);
          el.updateFill.style.width = '100%';
          el.updateText.textContent = '更新包已就绪（' + fmtSize(st.received) + '）';
          resolve();
        } else if (st.stage === 'error') {
          clearInterval(timer);
          reject(new Error(st.error || '下载更新包失败'));
        }
      } catch (err) {
        clearInterval(timer);
        reject(err);
      }
    }, 400);
  });
}

// 更新后：新进程一启动，本页直接刷新成新版本，不再另开窗口；
// 万一新实例换了端口，就扫一遍端口找过去
async function awaitRestarted(fromVersion) {
  const startedAt = Date.now();
  const deadline = startedAt + 120000;
  let nextScanAt = startedAt + 3000;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    try {
      const res = await fetch('/api/health?t=' + Date.now(), { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.version && data.version !== fromVersion) {
          location.reload();
          return;
        }
      }
    } catch (err) {
      /* 服务还没起来，继续等 */
    }
    if (Date.now() >= nextScanAt) {
      nextScanAt = Date.now() + 4000;
      const port = await findRestartPort(fromVersion);
      if (port) {
        location.replace('http://127.0.0.1:' + port + '/');
        return;
      }
    }
  }
}

async function findRestartPort(fromVersion) {
  for (let port = 5178; port <= 5197; port += 1) {
    if (String(port) === location.port) continue;
    try {
      const res = await fetch('http://127.0.0.1:' + port + '/api/health', { cache: 'no-store' });
      if (!res.ok) continue;
      const data = await res.json();
      if (data && data.app === 'usb-song-vault' && data.version && data.version !== fromVersion) {
        return port;
      }
    } catch (err) {
      /* 端口没开 */
    }
  }
  return 0;
}

// 后台真实的下载进度：关掉弹窗再打开、或者中途刷新过页面，都要能接着看到，
// 否则界面又显示「有新版本 + 立即更新」，点下去只会被后台的「正在下载」挡掉，看起来像点了没反应
async function syncUpdateProgress() {
  let st = null;
  try {
    st = await api('/api/update/status');
  } catch (err) {
    return;
  }
  if (!st) return;
  if (st.stage === 'downloading') {
    const pct = st.total ? Math.min(100, Math.round((st.received / st.total) * 100)) : 0;
    el.updateProgress.classList.remove('hidden');
    el.updateFill.style.width = pct + '%';
    el.updateText.textContent = st.total
      ? '已下载 ' + fmtSize(st.received) + ' / ' + fmtSize(st.total) + '（' + pct + '%）'
      : '已下载 ' + fmtSize(st.received);
    el.btnUpdateApply.disabled = true;
    el.btnUpdateApply.textContent = '更新中…';
    setUpdateHint('正在下载更新包，请保持网络畅通；完成后会自动替换并重启，这个窗口先别关。');
    // 本页没有在盯进度（比如中途刷新过页面）：由这里接着盯完并完成安装
    if (!updateBusy) resumeUpdateFlow();
  } else if (st.stage === 'downloaded' && updateInfo && updateInfo.hasUpdate) {
    el.updateProgress.classList.remove('hidden');
    el.updateFill.style.width = '100%';
    el.updateText.textContent = '更新包已就绪（' + fmtSize(st.received) + '）';
    el.btnUpdateApply.disabled = false;
    el.btnUpdateApply.textContent = '立即安装';
    setUpdateHint('更新包已下载完成，点「立即安装」替换程序并重启。');
  }
}

// 盯进度 -> 替换 -> 等重启：同一页面同一时间只跑一个，避免重复安装
let updateFlow = null;
function ensureUpdateFlow() {
  if (updateFlow) return updateFlow;
  // 弹窗关掉后也要能看出「还在下」：顶栏更新按钮转圈
  el.btnUpdate.classList.add('downloading');
  el.btnUpdate.title = '正在后台下载更新，点这里查看进度';
  updateFlow = (async () => {
    await watchUpdateDownload();
    setUpdateHint('下载完成，正在替换程序并重启…');
    await api('/api/update/apply', { method: 'POST' });
    const fromVersion = (updateInfo && updateInfo.current) || '';
    setUpdateHint('更新已生效，正在等待新版本启动，本页会自动刷新，请稍等（不用手动关窗口）…');
    el.updateText.textContent = '';
    el.btnUpdateApply.textContent = '已更新';
    el.btnUpdateApply.disabled = true;
    el.updateDot.classList.add('hidden');
    awaitRestarted(fromVersion);
  })();
  const done = () => {
    updateFlow = null;
    el.btnUpdate.classList.remove('downloading');
    el.btnUpdate.title = '检查更新';
  };
  updateFlow.then(done, done);
  return updateFlow;
}

function resumeUpdateFlow() {
  updateBusy = true;
  ensureUpdateFlow()
    .catch((err) => {
      setUpdateHint('下载更新包失败：' + err.message, true);
      el.btnUpdateApply.disabled = false;
      el.btnUpdateApply.textContent = '立即更新';
    })
    .finally(() => {
      updateBusy = false;
    });
}

async function startUpdate() {
  if (updateBusy) {
    // 之前已经在下（或正在重启）：给个明确反馈，别让按钮看起来像失灵
    toast('更新正在进行，完成后会自动重启，请稍候', true);
    return;
  }
  if (!updateInfo || !updateInfo.hasUpdate) {
    toast('当前已是最新版本', true);
    return;
  }
  updateBusy = true;
  el.btnUpdateApply.disabled = true;
  el.btnUpdateApply.textContent = '更新中…';
  el.updateProgress.classList.remove('hidden');
  try {
    // 更新包可能已经下好了（上次中途关了弹窗、或刷新过页面）：直接安装，不用重下
    let st = null;
    try {
      st = await api('/api/update/status');
    } catch (err) {
      st = null;
    }
    if (st && st.stage === 'downloaded') {
      el.updateFill.style.width = '100%';
      el.updateText.textContent = '更新包已就绪（' + fmtSize(st.received) + '）';
    } else {
      setUpdateHint('正在下载更新包，请保持网络畅通…');
      await api('/api/update/download', { method: 'POST' });
    }
    await ensureUpdateFlow();
  } catch (err) {
    setUpdateHint(err.message, true);
    el.btnUpdateApply.disabled = false;
    el.btnUpdateApply.textContent = '立即更新';
  } finally {
    updateBusy = false;
  }
}

/* ------------------------------ 事件绑定 ------------------------------ */

el.searchForm.addEventListener('submit', doSearch);
el.btnLoadMore.addEventListener('click', loadMore);

el.sortSelect.addEventListener('change', () => {
  if (!state.resultsRaw.length) return;
  state.results = sortResults(state.resultsRaw, el.sortSelect.value);
  renderSearch();
});

el.searchList.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-act]');
  const row = event.target.closest('.row');
  if (!row) return;
  const uid = row.dataset.uid;
  if (!btn) {
    const item = state.results.find((r) => r.uid === uid);
    if (item && (item.playable || item.preview)) playFromSearch(uid);
    return;
  }
  const act = btn.dataset.act;
  if (act === 'preview') playFromSearch(uid);
  if (act === 'download') downloadItem(uid, btn);
});

el.libList.addEventListener('click', async (event) => {
  const row = event.target.closest('.row');
  if (!row) return;
  const id = row.dataset.id;
  const btn = event.target.closest('button[data-act]');
  if (!btn) return playFromLibrary(id);
  if (btn.dataset.act === 'play') return playFromLibrary(id);
  if (btn.dataset.act === 'delete') {
    const track = state.library.find((t) => t.id === id);
    if (!track) return;
    if (!confirm('确定从本地删除《' + track.title + '》？文件会一并删除。')) return;
    try {
      const data = await api('/api/library/' + encodeURIComponent(id), { method: 'DELETE' });
      if (state.current && state.current.libraryId === id) {
        audio.pause();
        audio.removeAttribute('src');
        state.current = null;
        state.playing = false;
        updatePlayIcon();
        el.nowTitle.textContent = '未在播放';
        el.nowArtist.textContent = '从检索结果或本地曲库中选择一首';
        el.nowCover.innerHTML = '<span>♪</span>';
        el.nowBadge.textContent = '';
      }
      renderStats(data.stats);
      toast('已删除：' + track.title);
      state.queue = state.queue.filter((item) => !(item.kind === 'local' && item.libraryId === id));
      if (state.index >= state.queue.length) state.index = state.queue.length - 1;
      renderQueue();
      await loadLibrary();
      renderSearch();
    } catch (err) {
      toast(err.message, true);
    }
  }
});

el.libSearchInput.addEventListener('input', renderLibrary);
el.btnLibRefresh.addEventListener('click', async () => {
  el.btnLibRefresh.disabled = true;
  try {
    const data = await api('/api/library/scan', { method: 'POST' });
    const added = data.added || 0;
    const removed = data.removed || 0;
    state.library = data.tracks || [];
    renderStats(data.stats);
    renderLibrary();
    renderSearch();
    if (added) toast('已导入 ' + added + ' 首本地音频' + (removed ? '，清理 ' + removed + ' 条失效记录' : ''));
    else if (removed) toast('已清理 ' + removed + ' 条失效记录');
    else toast('曲库已是最新');
  } catch (err) {
    toast('刷新失败：' + err.message, true);
    await loadLibrary();
  } finally {
    el.btnLibRefresh.disabled = false;
  }
});

el.btnSync.addEventListener('click', openSyncModal);
el.btnSyncClose.addEventListener('click', closeSyncModal);
el.btnSyncCancel.addEventListener('click', closeSyncModal);
el.btnSyncStart.addEventListener('click', startSync);
el.syncMask.addEventListener('click', (event) => {
  if (event.target === el.syncMask) closeSyncModal();
});

el.btnNormalize.addEventListener('click', async () => {
  if (!state.library.length) {
    toast('曲库为空，先下载几首歌', true);
    return;
  }
  const ok = confirm(
    '将把 ' + state.library.length + ' 首歌的文件名统一为「歌手 - 歌名」，并为 MP3 写入标题/歌手/专辑/封面标签。\n' +
      '文件名会变化，播放列表不受影响。继续？'
  );
  if (!ok) return;
  el.btnNormalize.disabled = true;
  el.btnNormalize.innerHTML = '<span class="spinner"></span>处理中';
  try {
    const data = await api('/api/normalize', { method: 'POST' });
    const result = data.result || {};
    const failedText = result.failed && result.failed.length ? '，' + result.failed.length + ' 个失败' : '';
    toast(
      '已处理 ' + (result.total || 0) + ' 首：重命名 ' + (result.renamed || 0) +
        ' 个，写入标签 ' + (result.tagged || 0) + ' 首' + failedText
    );
    if (result.failed && result.failed.length) console.warn('规范化失败明细：', result.failed);
    renderStats(data.stats);
    await loadLibrary();
  } catch (err) {
    toast(err.message, true);
  } finally {
    el.btnNormalize.disabled = false;
    el.btnNormalize.textContent = '规范化名称与标签';
  }
});

el.btnOpenFolder.addEventListener('click', async () => {
  try {
    await api('/api/open-folder', { method: 'POST' });
    toast('已打开下载目录');
  } catch (err) {
    toast('打开目录失败：' + err.message, true);
  }
});

el.btnUpdate.addEventListener('click', () => {
  openUpdateModal();
  resetUpdateProgress();
  el.btnUpdateApply.textContent = '立即更新';
  // 先接上后台真实进度（下载在后台跑着时，弹窗一打开就能看到百分比）
  syncUpdateProgress();
  // 主动点按钮就是想马上知道有没有新版本，必须绕过后台的 10 分钟缓存重新查一次；
  // 缓存只服务于程序启动时的静默检查（省 GitHub 匿名调用额度）
  checkUpdate({ force: true });
});
// 下载中也可以关窗：更新转到后台继续，完成后自动替换重启；
// 再点顶栏更新按钮时 syncUpdateProgress() 会把实时进度接回来
function closeUpdateModalSafely() {
  if (updateBusy) {
    toast('更新在后台继续下载，完成后会自动重启；再点更新按钮可查看进度');
  }
  closeUpdateModal();
}
el.btnUpdateClose.addEventListener('click', closeUpdateModalSafely);
el.btnUpdateLater.addEventListener('click', closeUpdateModalSafely);
el.btnUpdateApply.addEventListener('click', startUpdate);
el.btnUpdatePage.addEventListener('click', () => {
  const url = (updateInfo && (updateInfo.htmlUrl || updateInfo.releasePage)) || '';
  if (url) window.open(url, '_blank', 'noopener');
});
el.updateMask.addEventListener('click', (event) => {
  if (event.target === el.updateMask) closeUpdateModalSafely();
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    state.view = tab.dataset.view;
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === 'view-' + state.view));
    if (state.view === 'library') loadLibrary();
    if (state.view === 'playlists') loadSavedPlaylists();
  });
});

el.btnPlay.addEventListener('click', togglePlayPause);

function togglePlayPause() {
  if (!audio.src) {
    if (state.library.length) playFromLibrary(state.library[0].id);
    return;
  }
  if (audio.paused) {
    audio.play().catch((err) => toast('播放失败：' + err.message, true));
  } else {
    audio.pause();
  }
}

el.btnPrev.addEventListener('click', () => goPrev());
el.btnNext.addEventListener('click', () => goNext(false));
el.btnMode.addEventListener('click', cyclePlayMode);
if (el.playerNoticeClose) el.playerNoticeClose.addEventListener('click', clearNotice);
el.btnTheme.addEventListener('click', () => {
  applyTheme(document.documentElement.dataset.theme === 'light' ? 'dark' : 'light');
});

el.btnQueue.addEventListener('click', () => toggleQueuePanel());
el.btnQueueClose.addEventListener('click', () => toggleQueuePanel(false));

// 播放器上的「下载」：把正在试听的线上曲目直接入库
el.btnNowDownload.addEventListener('click', async () => {
  const item = state.current;
  if (!item || item.kind !== 'online') return;
  const btn = el.btnNowDownload;
  btn.disabled = true;
  btn.classList.add('downloading');
  btn.title = '正在下载…';
  try {
    const data = await api('/api/download', { method: 'POST', body: JSON.stringify({ uid: item.uid }) });
    item.downloaded = true;
    item.libraryId = data.track.id;
    const row = state.results.find((r) => r.uid === item.uid);
    if (row) {
      row.downloaded = true;
      row.libraryId = data.track.id;
    }
    renderStats(data.library);
    toast((data.duplicate ? '曲库中已存在：' : '已保存到本地：') + data.track.title);
    await loadLibrary();
    renderSearch();
  } catch (err) {
    toast(err.message, true);
    btn.classList.remove('downloading');
    btn.disabled = false;
    updateNowDownload();
  }
});
el.btnQueueClear.addEventListener('click', () => {
  if (!state.queue.length) return;
  state.queue = [];
  state.index = -1;
  renderQueue();
  toast('播放队列已清空，当前歌曲不受影响');
});

el.queueList.addEventListener('click', (event) => {
  const row = event.target.closest('.q-row');
  if (!row) return;
  const index = Number(row.dataset.index);
  const btn = event.target.closest('button[data-act]');
  if (!btn) {
    playQueueAt(index);
    return;
  }
  const act = btn.dataset.act;
  if (act === 'remove') {
    if (index === state.index) return;
    state.queue.splice(index, 1);
    if (index < state.index) state.index -= 1;
    renderQueue();
    return;
  }
  const target = act === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= state.queue.length) return;
  const moved = state.queue[target];
  state.queue[target] = state.queue[index];
  state.queue[index] = moved;
  if (state.index === index) state.index = target;
  else if (state.index === target) state.index = index;
  renderQueue();
});

audio.addEventListener('play', () => {
  state.playing = true;
  document.body.classList.add('is-playing');
  updatePlayIcon();
  renderSearch();
  renderLibrary();
  updatePlaylistPlayButtons();
  pushDesktopLyricsLines();
});
audio.addEventListener('pause', () => {
  state.playing = false;
  document.body.classList.remove('is-playing');
  updatePlayIcon();
  renderSearch();
  renderLibrary();
  updatePlaylistPlayButtons();
  pushDesktopLyricsLines();
});
audio.addEventListener('ended', () => {
  if (state.playMode === 'single') {
    audio.currentTime = 0;
    audio.play().catch(() => {});
    return;
  }
  if (state.playMode === 'sequential' && state.index + 1 >= state.queue.length) {
    state.playing = false;
    updatePlayIcon();
    return;
  }
  goNext(true);
});
audio.addEventListener('error', () => {
  if (!audio.src) return;
  const item = state.current;
  state.playing = false;
  updatePlayIcon();
  // 线上曲目加载不出来（多为音源已下架）：标记成无音源、留常驻提示并跳到下一首，别只弹个 toast
  if (item && item.kind === 'online') {
    if (item.playable === false) return;
    handleUnavailableItem(item, '没有可用音源');
    return;
  }
  toast('音频加载失败，可能是该曲目已失效', true);
});
audio.addEventListener('loadedmetadata', () => {
  el.timeDur.textContent = fmtClock(audio.duration);
  el.timeCur.textContent = '0:00';
  el.progressFill.style.width = '0%';
  el.progressBuffer.style.width = '0%';
});
audio.addEventListener('timeupdate', () => {
  if (seeking) return;
  const ratio = audio.duration ? audio.currentTime / audio.duration : 0;
  el.progressFill.style.width = Math.min(100, ratio * 100) + '%';
  el.timeCur.textContent = fmtClock(audio.currentTime);
  syncLyrics(audio.currentTime);
});
// 拖动进度条后也要立刻对齐歌词（timeupdate 在拖动期间被跳过）
audio.addEventListener('seeked', () => syncLyrics(audio.currentTime, true));
audio.addEventListener('progress', () => {
  if (!audio.buffered.length || !audio.duration) return;
  const end = audio.buffered.end(audio.buffered.length - 1);
  el.progressBuffer.style.width = Math.min(100, (end / audio.duration) * 100) + '%';
});

let seeking = false;
function seekFromEvent(event) {
  if (!audio.duration) return;
  const rect = el.progress.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
  el.progressFill.style.width = ratio * 100 + '%';
  el.timeCur.textContent = fmtClock(ratio * audio.duration);
  audio.currentTime = ratio * audio.duration;
}

el.progress.addEventListener('pointerdown', (event) => {
  seeking = true;
  el.progress.setPointerCapture(event.pointerId);
  seekFromEvent(event);
});
el.progress.addEventListener('pointermove', (event) => {
  if (seeking) seekFromEvent(event);
});
el.progress.addEventListener('pointerup', (event) => {
  seeking = false;
  try {
    el.progress.releasePointerCapture(event.pointerId);
  } catch (err) {
    /* 忽略 */
  }
});

// 静音状态与音量条保持一致：静音时滑块回到 0，取消静音恢复上次音量
let lastVolume = 0.8;

function applyVolumeVisual() {
  const muted = audio.muted || audio.volume === 0;
  el.iconVol.classList.toggle('hidden', muted);
  el.iconVolMuted.classList.toggle('hidden', !muted);
  el.volume.value = muted ? '0' : String(audio.volume);
  el.btnVol.title = muted ? '取消静音' : '静音';
  el.volume.title = muted ? '已静音，点击按钮或拖动滑块恢复' : '音量 ' + Math.round(audio.volume * 100) + '%';
}

let volumeTipTimer = null;

// 拖动时实时显示音量百分比，停手 2 秒后淡出
function showVolumeTip() {
  el.volumeTip.textContent = Math.round(audio.volume * 100) + '%';
  el.volumeTip.classList.add('show');
  clearTimeout(volumeTipTimer);
  volumeTipTimer = setTimeout(() => el.volumeTip.classList.remove('show'), 2000);
}

el.volume.addEventListener('input', () => {
  const value = Number(el.volume.value);
  audio.volume = value;
  audio.muted = value === 0;
  if (value > 0) lastVolume = value;
  applyVolumeVisual();
  showVolumeTip();
});
el.btnVol.addEventListener('click', () => {
  if (audio.muted || audio.volume === 0) {
    audio.muted = false;
    audio.volume = lastVolume > 0 ? lastVolume : 0.8;
    toast('已取消静音');
  } else {
    lastVolume = audio.volume;
    audio.muted = true;
    toast('已静音');
  }
  applyVolumeVisual();
});

// 键盘快捷键：空格播放 / 暂停，← / → 快退 / 快进 2 秒，↑ / ↓ 加减音量 5%，
// Alt + ← / → 仍是上一首 / 下一首（带修饰键的组合先处理，免得和快进快退打架）
const SEEK_STEP_SECONDS = 2;
const VOLUME_STEP = 0.05;

// 快退 / 快进：直接挪播放位置，并立刻更新进度条与歌词（timeupdate 要等到下一帧才来）
function seekBySeconds(seconds) {
  if (!audio.src || !Number.isFinite(audio.duration) || audio.duration <= 0) return;
  const next = Math.min(audio.duration, Math.max(0, audio.currentTime + seconds));
  if (next === audio.currentTime) return;
  audio.currentTime = next;
  el.progressFill.style.width = Math.min(100, (next / audio.duration) * 100) + '%';
  el.timeCur.textContent = fmtClock(next);
  syncLyrics(next, true);
}

// 音量：5% 一档；静音状态下按方向键会在上次的音量基础上出声，并弹出百分比提示
function nudgeVolume(delta) {
  const base = audio.muted ? lastVolume : audio.volume;
  const next = Math.min(1, Math.max(0, Math.round((base + delta) * 100) / 100));
  audio.volume = next;
  audio.muted = next === 0;
  if (next > 0) lastVolume = next;
  applyVolumeVisual();
  showVolumeTip();
}

document.addEventListener('keydown', (event) => {
  const tag = (event.target.tagName || '').toLowerCase();
  if (tag === 'input' || tag === 'select' || tag === 'textarea') return;
  if (event.code === 'Space') {
    event.preventDefault();
    el.btnPlay.click();
    return;
  }
  if (event.altKey) {
    if (event.code === 'ArrowRight') {
      event.preventDefault();
      goNext(false);
    }
    if (event.code === 'ArrowLeft') {
      event.preventDefault();
      goPrev();
    }
    return;
  }
  if (event.code === 'ArrowRight') {
    event.preventDefault();
    seekBySeconds(SEEK_STEP_SECONDS);
  }
  if (event.code === 'ArrowLeft') {
    event.preventDefault();
    seekBySeconds(-SEEK_STEP_SECONDS);
  }
  if (event.code === 'ArrowUp') {
    event.preventDefault();
    nudgeVolume(VOLUME_STEP);
  }
  if (event.code === 'ArrowDown') {
    event.preventDefault();
    nudgeVolume(-VOLUME_STEP);
  }
});

// 检索结果里的「已下载」状态需要跟随曲库刷新
function updateRowsSavedState() {
  if (!state.results.length) return;
  let changed = false;
  state.results.forEach((r) => {
    const saved = state.library.find((t) => t.uid === r.uid);
    const next = !!saved;
    if (r.downloaded !== next) {
      r.downloaded = next;
      changed = true;
    }
    if (saved) r.libraryId = saved.id;
  });
  if (changed) renderSearch();
}

audio.volume = Number(el.volume.value);
lastVolume = audio.volume || 0.8;
applyVolumeVisual();
let savedPlayMode = 'list';
try {
  savedPlayMode = localStorage.getItem('playMode') || 'list';
} catch (err) {
  savedPlayMode = 'list';
}
applyPlayMode(savedPlayMode, true);
applyTheme(document.documentElement.dataset.theme || 'dark', true);
bindLyrics();
bindDeskLyrics();
loadDeskLyrics();
let savedLayout = 'bar';
try {
  savedLayout = localStorage.getItem('playerLayout') || 'bar';
} catch (err) {
  savedLayout = 'bar';
}
applyLayout(savedLayout, true);
try {
  if (localStorage.getItem('lyricsOpen') === '1') setLyricsOpen(true);
} catch (err) {
  /* 隐私模式下忽略 */
}
updatePlayIcon();
renderQueue();
loadLibrary();
loadSavedPlaylists();
// 启动后静默检查一次更新：有新版本就给顶栏按钮点亮小红点并提示一句
setTimeout(() => checkUpdate({ silent: true }), 1500);

// 与后台服务的心跳：窗口关闭时通知服务自动退出，刷新/重开会自动取消退出
(function bindClientLifecycle() {
  const cid =
    window.crypto && crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + '-' + Math.random().toString(16).slice(2);

  function notify(path, useBeacon) {
    const payload = JSON.stringify({ cid });
    if (useBeacon && navigator.sendBeacon) {
      try {
        navigator.sendBeacon(path, new Blob([payload], { type: 'application/json' }));
        return;
      } catch (err) {
        /* 回退到 fetch */
      }
    }
    fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true }).catch(() => {});
  }

  notify('/api/client/open', false);
  setInterval(() => notify('/api/client/ping', false), 5000);
  window.addEventListener('pagehide', () => notify('/api/client/close', true));
})();

(function initHint() {
  api('/api/health')
    .then((data) => {
      if (data.library) renderStats(data.library);
    })
    .catch(() => {});
})();

