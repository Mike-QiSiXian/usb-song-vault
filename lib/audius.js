'use strict';

// Audius 公开 API：不需要密钥，只要带一个 app_name 标识即可。
//  1) /v1/tracks/search        关键字检索，返回完整曲目（独立音乐人上传，多为完整版而非试听片段）
//  2) /v1/tracks/{id}          按 id 取详情（服务重启后补全下载元数据）
//  3) /v1/tracks/{id}/stream   302 到签名 CDN，返回完整 mp3，支持 Range
// 平台公开 play_count / favorite_count / comment_count，没有 0-100 热度分，
// 因此「热度」列不显示，「评论」「播放」用平台真实数值。

const APP = 'UsbSongVault';
const API = 'https://api.audius.co/v1';
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

function streamUrl(id) {
  return API + '/tracks/' + encodeURIComponent(id) + '/stream?app_name=' + APP;
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(url, {
      ...options,
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Accept: '*/*', ...(options.headers || {}) },
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, timeoutMs) {
  const res = await fetchWithTimeout(url, {}, timeoutMs);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

function artworkOf(track) {
  const art = track.artwork || {};
  return art['480x480'] || art['1000x1000'] || art['150x150'] || '';
}

function normalize(track) {
  return {
    uid: 'audius:' + track.id,
    source: 'audius',
    sourceName: 'Audius',
    id: String(track.id),
    title: track.title || '未知曲目',
    artist: (track.user && track.user.name) || '未知歌手',
    album: '',
    durationMs: (track.duration || 0) * 1000,
    cover: artworkOf(track),
    preview: false,
    playable: null,
    sizeBytes: 0,
    streamUrl: streamUrl(track.id),
    popularity: null,
    comments: typeof track.comment_count === 'number' ? track.comment_count : null,
    plays: typeof track.play_count === 'number' ? track.play_count : null,
  };
}

async function search(keyword, limit = 20, offset = 0) {
  const url =
    API +
    '/tracks/search?query=' +
    encodeURIComponent(keyword) +
    '&app_name=' +
    APP +
    '&limit=' +
    Math.min(limit, 30) +
    '&offset=' +
    offset;
  const data = await fetchJson(url);
  const list = (data && data.data) || [];
  return list
    .filter((t) => t && t.id && !t.is_delete && t.is_streamable !== false && !t.is_stream_gated)
    .map(normalize);
}

async function detail(id) {
  const data = await fetchJson(API + '/tracks/' + encodeURIComponent(id) + '?app_name=' + APP);
  const track = data && data.data;
  if (!track || !track.id) return null;
  return normalize(track);
}

// 1 字节 Range 探测是否真的能取到音频（Audius 有 gated/下架曲目，标识位不一定可靠）
async function checkPlayable(item) {
  try {
    const res = await fetchWithTimeout(item.streamUrl, { headers: { Range: 'bytes=0-0' } }, 15000);
    const ctype = res.headers.get('content-type') || '';
    const range = res.headers.get('content-range') || '';
    const size = range.includes('/')
      ? parseInt(range.split('/')[1], 10)
      : parseInt(res.headers.get('content-length') || '0', 10);
    const ok = (res.status === 200 || res.status === 206) && ctype.includes('audio') && size > 200 * 1024;
    if (res.body) {
      try {
        await res.body.cancel();
      } catch (err) {
        /* 忽略响应体释放失败 */
      }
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

module.exports = { search, detail, checkPlayable, streamUrl };
