'use strict';

// iTunes Search API：无需密钥、公开可用，返回官方 30 秒试听片段（m4a/AAC）。
// 用于补充网易云没有免费完整音频的曲目（尤其是欧美版权曲）。

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

async function fetchJson(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

function bigCover(url) {
  if (!url) return '';
  return url.replace(/\/\d+x\d+bb\.(jpg|png)$/, '/300x300bb.$1');
}

// iTunes Search API 不支持 offset 翻页，只能多取一些再本地切片
async function search(keyword, limit = 15, offset = 0) {
  const want = Math.min(limit, 50);
  const url =
    'https://itunes.apple.com/search?term=' +
    encodeURIComponent(keyword) +
    '&entity=song&media=music&limit=' +
    Math.min(offset + want, 200);
  const data = await fetchJson(url);
  return (data.results || [])
    .filter((r) => r.previewUrl && r.kind === 'song')
    .slice(offset, offset + want)
    .map((r) => ({
      uid: 'itunes:' + r.trackId,
      source: 'itunes',
      sourceName: 'iTunes',
      id: String(r.trackId),
      title: r.trackName || '未知曲目',
      artist: r.artistName || '未知歌手',
      album: r.collectionName || '',
      durationMs: r.trackTimeMillis || 30000,
      cover: bigCover(r.artworkUrl100),
      preview: true,
      playable: true,
      sizeBytes: 0,
      streamUrl: r.previewUrl,
      // iTunes Search API 不提供播放量/下载量/收藏数，也没有热度分
      popularity: null,
      comments: null,
    }));
}

module.exports = { search };
