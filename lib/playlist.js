'use strict';

// 网易云歌单导入：从分享链接解析歌单 ID，取回曲目清单
// 说明：只能读取公开歌单；私有歌单、已删除歌单需要登录态，接口会直接读不到。

const { HEADERS } = require('./netease');

const TIMEOUT_MS = 20000;
const MAX_TRACKS = 1000; // 该接口单次最多返回 1000 首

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
    playable: null,
  };
}

async function fetchPlaylist(id) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(
      'https://music.163.com/api/v6/playlist/detail?id=' + encodeURIComponent(id) + '&n=' + MAX_TRACKS,
      { headers: HEADERS, signal: ctrl.signal }
    );
    if (!res.ok) throw new Error('歌单接口返回 HTTP ' + res.status);
    const data = await res.json();
    const pl = data.playlist;
    if (!pl) throw new Error('读不到该歌单，请确认是公开歌单并检查链接');
    const tracks = (pl.tracks || []).map(normalizeTrack);
    return {
      id: String(pl.id || id),
      name: pl.name || '未命名歌单',
      cover: pl.coverImgUrl || '',
      creator: (pl.creator && pl.creator.nickname) || '',
      trackCount: pl.trackCount || tracks.length,
      tracks,
      truncated: (pl.trackCount || 0) > tracks.length,
    };
  } catch (err) {
    if (err.name === 'AbortError') throw new Error('读取歌单超时，请重试');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { parsePlaylistId, fetchPlaylist };
