'use strict';

// 网易云音乐公开检索接口：
//  1) /api/cloudsearch/pc  关键字搜索（含翻唱/免费曲目，附带 pop 热度分与封面）
//  2) /api/song/detail     批量补封面（旧接口 / search 结果缺图时兜底）
//  3) /api/v1/resource/comments  评论总数，作为热度参考
//  4) /song/media/outer/url      免费曲目返回完整 mp3；会员/下架曲目会 302 到 404 页面
// 说明：平台未公开播放量/下载量/收藏数，热度展示使用 pop（0-100）与评论数。
//       这里只收录可公开试听/下载的音频，会员曲目会被标记为不可下载。

const HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
  Referer: 'https://music.163.com/',
  Accept: '*/*',
};

const OUTER_URL = 'https://music.163.com/song/media/outer/url?id=';

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal, headers: { ...HEADERS, ...(options.headers || {}) } });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs) {
  const res = await fetchWithTimeout(url, {}, timeoutMs);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

function normalize(song) {
  const album = song.al || song.album || {};
  return {
    uid: 'netease:' + song.id,
    source: 'netease',
    sourceName: '网易云',
    id: String(song.id),
    title: song.name || song.t || '未知曲目',
    artist:
      (song.ar || song.artists || [])
        .map((a) => a.name)
        .filter(Boolean)
        .join(' / ') || '未知歌手',
    album: album.name || '',
    durationMs: song.dt || song.duration || 0,
    cover: album.picUrl || '',
    preview: false,
    playable: null,
    // pop: 平台热度分 0-100；comments: 评论总数
    popularity: typeof song.pop === 'number' ? song.pop : null,
    comments: null,
  };
}

async function cloudSearch(keyword, limit, offset) {
  const data = await fetchJson(
    'https://music.163.com/api/cloudsearch/pc?s=' +
      encodeURIComponent(keyword) +
      '&type=1&limit=' +
      Math.min(limit, 50) +
      '&offset=' +
      offset
  );
  const songs = (data.result && data.result.songs) || [];
  if (!songs.length && data.code !== 200) throw new Error('cloudsearch 返回异常');
  return songs.map(normalize);
}

async function legacySearch(keyword, limit, offset) {
  const data = await fetchJson(
    'https://music.163.com/api/search/get?s=' +
      encodeURIComponent(keyword) +
      '&type=1&limit=' +
      Math.min(limit, 50) +
      '&offset=' +
      offset
  );
  const songs = (data.result && data.result.songs) || [];
  return songs.map(normalize);
}

async function search(keyword, limit = 20, offset = 0) {
  try {
    return await cloudSearch(keyword, limit, offset);
  } catch (err) {
    return legacySearch(keyword, limit, offset);
  }
}

// 评论总数：请求量小、可并发，作为「热度」的真实活跃度参考
async function fillComments(items) {
  const targets = items.filter((it) => it.source === 'netease').slice(0, 24);
  await Promise.all(
    targets.map(async (item) => {
      try {
        const data = await fetchJson(
          'https://music.163.com/api/v1/resource/comments/R_SO_4_' + item.id + '?limit=1&offset=0',
          8000
        );
        item.comments = typeof data.total === 'number' ? data.total : null;
      } catch (err) {
        item.comments = null;
      }
    })
  );
  return items;
}

// 批量补齐封面：/api/song/detail?ids=[1,2,3]
async function fillCovers(items) {
  const ids = items.map((it) => it.id);
  if (!ids.length) return items;
  try {
    const data = await fetchJson('https://music.163.com/api/song/detail?ids=[' + ids.join(',') + ']');
    const map = new Map();
    (data.songs || []).forEach((s) => {
      const pic = (s.album && s.album.picUrl) || (s.al && s.al.picUrl) || '';
      if (pic) map.set(String(s.id), pic);
    });
    items.forEach((it) => {
      if (!it.cover) it.cover = map.get(it.id) || '';
    });
  } catch (err) {
    // 封面只是装饰，失败不影响检索
  }
  return items;
}

// 按歌曲 id 取详情（用于服务重启后补全下载所需的元数据）
async function detail(id) {
  const data = await fetchJson('https://music.163.com/api/song/detail?ids=[' + encodeURIComponent(id) + ']');
  const song = (data.songs || [])[0];
  if (!song) return null;
  const item = normalize({
    id: song.id,
    name: song.name,
    artists: (song.artists || []).map((a) => ({ name: a.name })),
    album: song.album || {},
    duration: song.duration,
  });
  await fillCovers([item]);
  return item;
}

// 探测曲目是否有可下载的完整音频（只取 1 字节，成本极低）
async function checkPlayable(item) {
  try {
    const res = await fetchWithTimeout(OUTER_URL + item.id + '.mp3', { headers: { Range: 'bytes=0-0' } }, 12000);
    const ctype = res.headers.get('content-type') || '';
    const range = res.headers.get('content-range') || '';
    const size = range.includes('/') ? parseInt(range.split('/')[1], 10) : parseInt(res.headers.get('content-length') || '0', 10);
    const ok = ctype.includes('audio') && size > 50 * 1024;
    try {
      await res.arrayBuffer();
    } catch (err) {
      /* 忽略探测响应体读取失败 */
    }
    item.playable = ok;
    item.sizeBytes = ok ? size : 0;
    return item;
  } catch (err) {
    item.playable = false;
    item.sizeBytes = 0;
    return item;
  }
}

// 拿到音频的最终直链（跟随一次跳转），download 与预览代理共用
async function resolveAudioUrl(id) {
  const res = await fetchWithTimeout(OUTER_URL + id + '.mp3', { redirect: 'manual' }, 12000);
  const location = res.headers.get('location');
  if (res.status >= 300 && res.status < 400 && location) {
    if (location.includes('/404')) throw new Error('该曲目无免费音频（可能需要会员或已下架）');
    return location;
  }
  if (res.ok && (res.headers.get('content-type') || '').includes('audio')) {
    return res.url;
  }
  throw new Error('该曲目无免费音频（可能需要会员或已下架）');
}

module.exports = { search, detail, fillCovers, fillComments, checkPlayable, resolveAudioUrl, HEADERS, fetchWithTimeout, OUTER_URL };
