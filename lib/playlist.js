'use strict';

// 网易云歌单导入：从分享链接解析歌单 ID，取回完整曲目清单
// 说明：只能读取公开歌单；私有歌单、已删除歌单需要登录态，接口会直接读不到。

const { HEADERS } = require('./netease');

const TIMEOUT_MS = 20000;
// 单次导入的曲目上限，防止一次读太多把内存和界面拖垮
const MAX_TRACKS = 5000;
// 歌单详情接口对大歌单只回前几首曲目，但 trackIds 是完整的；
// 缺的部分按批查 song/detail，实测单批 250 个 id 可用、300 个会报 400，这里取 200 稳一点
const DETAIL_BATCH = 200;

// 支持的形式：
//   https://music.163.com/#/playlist?id=123456
//   https://music.163.com/playlist?id=123456&userid=1
//   https://y.music.163.com/m/playlist?id=123456
//   分享文本里的纯数字 ID
function parsePlaylistId(input) {
  const text = String(input || '').trim();
  if (!text) return null;
  if (/^\d{3,}$/.test(text)) return text;
  const patterns = [/playlist[^0-9]{0,10}[?&#]?id=(\d+)/i, /[?&]id=(\d+)/i, /playlist\/(\d+)/i];
  for (const re of patterns) {
    const found = text.match(re);
    if (found) return found[1];
  }
  return null;
}

function normalizeTrack(song) {
  const album = song.al || song.album || {};
  return {
    uid: 'netease:' + song.id,
    source: 'netease',
    sourceName: '网易云',
    id: String(song.id),
    title: song.name || '未知曲目',
    artist:
      (song.ar || song.artists || [])
        .map((a) => a.name)
        .filter(Boolean)
        .join(' / ') || '未知歌手',
    album: album.name || '',
    durationMs: song.dt || song.duration || 0,
    cover: album.picUrl || '',
    preview: false,
    // null = 还不知道，true/false 由 privileges 里的 pl（可播放码率）决定
    playable: null,
  };
}

// 网易云的 privileges 里 pl 为 0 就是没有可用音源（会员专享 / 已下架 / 无版权），
// 拿歌单详情时顺带就能拿到，不用逐首探测，导入时就能把这类曲目标出来
function collectPrivileges(data, into) {
  const list = (data && (data.privileges || (data.playlist && data.playlist.privileges))) || [];
  list.forEach((item) => {
    if (!item || !item.id) return;
    into.set(String(item.id), Number(item.pl) || 0);
  });
  return into;
}

function markPlayable(tracks, privileges) {
  tracks.forEach((track) => {
    if (!privileges.has(track.id)) return;
    track.playable = privileges.get(track.id) > 0;
  });
  return tracks;
}

async function getJson(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { headers: HEADERS, signal: ctrl.signal });
    if (!res.ok) throw new Error('歌单接口返回 HTTP ' + res.status);
    return await res.json();
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('读取歌单超时，请重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// 按 id 批量补查曲目详情（song/detail 的 c 参数是 JSON 数组）
async function fetchTrackDetails(ids, privileges) {
  const found = new Map();
  for (let i = 0; i < ids.length; i += DETAIL_BATCH) {
    const chunk = ids.slice(i, i + DETAIL_BATCH);
    const payload = encodeURIComponent(JSON.stringify(chunk.map((id) => ({ id }))));
    const data = await getJson('https://music.163.com/api/v3/song/detail?c=' + payload);
    if (privileges) collectPrivileges(data, privileges);
    (data.songs || []).forEach((song) => {
      if (!song || !song.id) return;
      const track = normalizeTrack(song);
      found.set(track.id, track);
    });
  }
  return found;
}

async function fetchPlaylist(id) {
  const detail = await getJson(
    'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(id)
  );
  const pl = detail.playlist;
  if (!pl) throw new Error('读不到该歌单，请确认是公开歌单并检查链接');

  const inline = (pl.tracks || []).map(normalizeTrack);
  const inlineById = new Map(inline.map((t) => [t.id, t]));
  const privileges = new Map();
  collectPrivileges(detail, privileges);
  const trackIds = (pl.trackIds || [])
    .map((t) => (t && t.id ? String(t.id) : null))
    .filter(Boolean)
    .slice(0, MAX_TRACKS);

  // 大歌单的 tracks 会被截断成前几首，用 trackIds 补全并按歌单原始顺序排列
  let tracks = inline;
  if (trackIds.length) {
    const missing = trackIds.filter((tid) => !inlineById.has(tid));
    const fetched = missing.length ? await fetchTrackDetails(missing, privileges) : new Map();
    tracks = trackIds
      .map((tid) => inlineById.get(tid) || fetched.get(tid))
      .filter(Boolean);
  }
  markPlayable(tracks, privileges);

  const total = pl.trackCount || tracks.length;
  return {
    id: String(pl.id || id),
    name: pl.name || '未命名歌单',
    cover: pl.coverImgUrl || '',
    creator: (pl.creator && pl.creator.nickname) || '',
    trackCount: total,
    tracks,
    // 读取到的比歌单实际曲目少时提示前端（超出上限或部分曲目已失效）
    truncated: total > tracks.length,
  };
}

// 只取曲目的权限（哪些没有音源），不重建曲目：给旧版本保存的歌单补全 playable
async function fetchAvailability(ids) {
  const privileges = new Map();
  const list = (ids || []).filter(Boolean);
  for (let i = 0; i < list.length; i += DETAIL_BATCH) {
    const chunk = list.slice(i, i + DETAIL_BATCH);
    const payload = encodeURIComponent(JSON.stringify(chunk.map((id) => ({ id }))));
    const data = await getJson('https://music.163.com/api/v3/song/detail?c=' + payload);
    collectPrivileges(data, privileges);
  }
  return privileges;
}

module.exports = { parsePlaylistId, fetchPlaylist, fetchAvailability };
