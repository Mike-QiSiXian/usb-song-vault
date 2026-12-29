'use strict';

const fs = require('fs');
const path = require('path');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { sha1, ensureDir, readJson, writeJsonAtomic } = require('./util');
const tagging = require('./tagging');
const netease = require('./netease');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
// 嵌入封面的大小上限，避免把几 MB 的原图塞进 MP3 撑大文件
const COVER_MAX_BYTES = 400 * 1024;

const ROOT = path.join(__dirname, '..');
const LIB_DIR = path.join(ROOT, 'library');
const COVER_DIR = path.join(LIB_DIR, 'covers');
const DATA_DIR = path.join(ROOT, 'data');
const INDEX_FILE = path.join(DATA_DIR, 'library.json');

function ensureAll() {
  ensureDir(LIB_DIR);
  ensureDir(COVER_DIR);
  ensureDir(DATA_DIR);
}

function readIndex() {
  ensureAll();
  const data = readJson(INDEX_FILE, null);
  if (!data || !Array.isArray(data.tracks)) return { tracks: [] };
  return data;
}

function writeIndex(index) {
  writeJsonAtomic(INDEX_FILE, index);
}

function list(keyword) {
  const tracks = readIndex().tracks.slice().sort((a, b) => b.addedAt - a.addedAt);
  if (!keyword) return tracks;
  const q = keyword.toLowerCase();
  return tracks.filter((t) =>
    [t.title, t.artist, t.album, t.sourceName].filter(Boolean).join(' ').toLowerCase().includes(q)
  );
}

function findById(id) {
  return readIndex().tracks.find((t) => t.id === id) || null;
}

function findByUid(uid) {
  return readIndex().tracks.find((t) => t.uid === uid) || null;
}

// 歌名/歌手归一化：忽略空格、标点、全角差异，用于识别「同一首歌的不同副本」
function normName(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[.,，。、!！?？'"“”‘’()（）[\]【】《》<>·:：;；|/\\_\-~`@#$%^&*+=]/g, '');
}

function sameSong(track, probe) {
  const titleA = normName(track.title);
  const titleB = normName(probe.title);
  if (!titleA || titleA !== titleB) return false;
  const artistA = normName(track.artist);
  const artistB = normName(probe.artist);
  if (!artistA || !artistB) return true; // 缺少歌手信息时只按歌名判断
  return artistA === artistB || artistA.includes(artistB) || artistB.includes(artistA);
}

// 按「歌名 + 歌手」查曲库：手动拷入的文件 uid 是 local:xxx，与在线 uid 对不上，需要按名字兜底
function findBySong(title, artist) {
  const probe = { title, artist };
  return readIndex().tracks.find((t) => sameSong(t, probe)) || null;
}

// 把线上条目的身份信息合并到曲库已有记录（补 uid/来源/时长），下次就能按 uid 直接识别
function adoptOnlineInfo(id, item) {
  const index = readIndex();
  const track = index.tracks.find((t) => t.id === id);
  if (!track) return null;
  track.uid = item.uid;
  track.source = item.source;
  track.sourceName = item.sourceName;
  if (!track.durationMs && item.durationMs) track.durationMs = item.durationMs;
  writeIndex(index);
  return track;
}

function uniqueFileName(artist, title, ext, taken) {
  const desired = tagging.normalizeFileName(artist, title, ext);
  const base = desired.slice(0, desired.length - ext.length);
  let name = desired;
  let i = 2;
  while (taken.has(name.toLowerCase()) || fs.existsSync(path.join(LIB_DIR, name))) {
    name = base + ' (' + i + ')' + ext;
    i += 1;
  }
  taken.add(name.toLowerCase());
  return name;
}

function pickExt(item, contentType) {
  if ((contentType || '').includes('mpeg') || (contentType || '').includes('mp3')) return '.mp3';
  if ((contentType || '').includes('mp4') || (contentType || '').includes('m4a') || (contentType || '').includes('aac')) return '.m4a';
  const url = item.streamUrl || '';
  if (/\.m4a(\?|$)/i.test(url)) return '.m4a';
  return '.mp3';
}

// 网易云图片支持 ?param=WxH 取缩略图，避免下载几 MB 的原图
function compactCoverUrl(url) {
  if (!url) return '';
  if (/music\.126\.net/.test(url) && !url.includes('?')) return url + '?param=400y400';
  return url;
}

async function downloadCover(item, id) {
  if (!item.cover) return '';
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(compactCoverUrl(item.cover), {
      signal: ctrl.signal,
      headers: {
        Referer: 'https://music.163.com/',
        'User-Agent': UA,
      },
    });
    clearTimeout(timer);
    if (!res.ok) return '';
    const type = res.headers.get('content-type') || '';
    const ext = type.includes('png') ? '.png' : '.jpg';
    const file = id + ext;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return '';
    fs.writeFileSync(path.join(COVER_DIR, file), buf);
    return 'covers/' + file;
  } catch (err) {
    return '';
  }
}

// 把一次网络响应流式落盘，成功后登记到本地曲库索引
async function saveFromResponse(item, res) {
  ensureAll();
  const index = readIndex();
  const uid = item.uid;
  const exists = index.tracks.find((t) => t.uid === uid);
  if (exists && fs.existsSync(path.join(LIB_DIR, exists.file))) {
    return { track: exists, duplicate: true };
  }

  const id = sha1(uid).slice(0, 12);
  const ext = pickExt(item, res.headers.get('content-type'));
  const taken = new Set(index.tracks.map((t) => String(t.file).toLowerCase()));
  const fileName = uniqueFileName(item.artist, item.title, ext, taken);
  const tmpFile = path.join(LIB_DIR, '.' + id + '.part');
  const finalFile = path.join(LIB_DIR, fileName);

  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmpFile));
  let size = fs.statSync(tmpFile).size;
  if (size < 20 * 1024) {
    fs.unlinkSync(tmpFile);
    throw new Error('下载到的音频过小，可能不是有效音频（曲目可能受限）');
  }
  fs.renameSync(tmpFile, finalFile);

  const coverFile = await downloadCover(item, id);

  // 下载即写入 ID3 标签，拷进 U 盘后车机可直接显示歌名/歌手/封面
  let tagged = false;
  if (ext === '.mp3') {
    try {
      const coverBuffer = coverFile ? fs.readFileSync(path.join(LIB_DIR, coverFile)) : null;
      tagging.writeMp3Tags(finalFile, {
        title: item.title,
        artist: item.artist,
        album: item.album || '',
        coverBuffer,
        coverMime: tagging.coverMimeOf(coverFile),
      });
      size = fs.statSync(finalFile).size;
      tagged = true;
    } catch (err) {
      tagged = false;
    }
  }

  const track = {
    id,
    uid,
    source: item.source,
    sourceName: item.sourceName,
    title: item.title,
    artist: item.artist,
    album: item.album || '',
    durationMs: item.durationMs || 0,
    preview: !!item.preview,
    file: fileName,
    cover: coverFile,
    coverUrl: compactCoverUrl(item.cover),
    size,
    tagged,
    addedAt: Date.now(),
  };

  index.tracks = index.tracks.filter((t) => t.uid !== uid);
  index.tracks.push(track);
  writeIndex(index);
  return { track, duplicate: false };
}

function remove(id) {
  const index = readIndex();
  const track = index.tracks.find((t) => t.id === id);
  if (!track) return null;
  const filePath = path.join(LIB_DIR, track.file);
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch (err) {
    /* 文件可能已被手动删除 */
  }
  if (track.cover) {
    const coverPath = path.join(LIB_DIR, track.cover);
    try {
      if (fs.existsSync(coverPath)) fs.unlinkSync(coverPath);
    } catch (err) {
      /* 忽略 */
    }
  }
  index.tracks = index.tracks.filter((t) => t.id !== id);
  writeIndex(index);
  return track;
}

// 封面过大（或缺失）时重新拉一张缩略图，避免标签里嵌几 MB 的图
async function ensureCompactCover(track) {
  const currentPath = track.cover ? path.join(LIB_DIR, track.cover) : '';
  const currentSize = currentPath && fs.existsSync(currentPath) ? fs.statSync(currentPath).size : 0;
  if (currentSize && currentSize <= COVER_MAX_BYTES) return currentPath;

  let url = compactCoverUrl(track.coverUrl || '');
  if (!url && track.uid && String(track.uid).startsWith('netease:')) {
    try {
      const detail = await netease.detail(String(track.uid).split(':')[1]);
      if (detail && detail.cover) url = compactCoverUrl(detail.cover);
    } catch (err) {
      /* 拿不到就用原封面 */
    }
  }
  if (!url) return currentPath;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 12000);
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { Referer: 'https://music.163.com/', 'User-Agent': UA },
    });
    clearTimeout(timer);
    if (!res.ok) return currentPath;
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length) return currentPath;
    const ext = (res.headers.get('content-type') || '').includes('png') ? '.png' : '.jpg';
    const name = track.id + ext;
    fs.writeFileSync(path.join(COVER_DIR, name), buf);
    if (track.cover && track.cover !== 'covers/' + name) {
      try {
        fs.unlinkSync(path.join(COVER_DIR, path.basename(track.cover)));
      } catch (err) {
        /* 旧图删除失败可忽略 */
      }
    }
    track.cover = 'covers/' + name;
    track.coverUrl = url;
    return path.join(COVER_DIR, name);
  } catch (err) {
    return currentPath;
  }
}

// 批量规范化：文件名统一为「歌手 - 歌名」+ 写入 ID3 标签（仅 MP3）
async function normalizeAll() {
  const index = readIndex();
  const tracks = index.tracks.slice();
  const result = { total: tracks.length, renamed: 0, tagged: 0, missing: 0, failed: [] };
  if (!tracks.length) return result;

  const taken = new Set();
  const plan = [];
  tracks.forEach((track) => {
    const ext = path.extname(track.file) || '.mp3';
    const desired = tagging.normalizeFileName(track.artist, track.title, ext);
    const base = desired.slice(0, desired.length - ext.length);
    let name = desired;
    let i = 2;
    while (taken.has(name.toLowerCase())) {
      name = base + ' (' + i + ')' + ext;
      i += 1;
    }
    taken.add(name.toLowerCase());
    plan.push({ track, from: path.join(LIB_DIR, track.file), name });
  });

  // 第一阶段：先全部改成临时名，避免两条记录互相覆盖
  plan.forEach((p, idx) => {
    if (fs.existsSync(p.from)) {
      p.tmp = path.join(LIB_DIR, '.__norm_' + idx + path.extname(p.from));
      fs.renameSync(p.from, p.tmp);
    }
  });

  // 第二阶段：改成规范文件名并写入标签
  for (const p of plan) {
    if (!p.tmp) {
      result.missing += 1;
      continue;
    }
    const target = path.join(LIB_DIR, p.name);
    try {
      fs.renameSync(p.tmp, target);
    } catch (err) {
      result.failed.push(p.track.file + '：' + err.message);
      continue;
    }
    if (p.name !== p.track.file) result.renamed += 1;
    p.track.file = p.name;

    if (path.extname(p.name).toLowerCase() === '.mp3') {
      const coverPath = await ensureCompactCover(p.track);
      let coverBuffer = null;
      try {
        if (coverPath && fs.existsSync(coverPath) && fs.statSync(coverPath).size <= COVER_MAX_BYTES) {
          coverBuffer = fs.readFileSync(coverPath);
        }
      } catch (err) {
        coverBuffer = null;
      }
      try {
        tagging.writeMp3Tags(target, {
          title: p.track.title,
          artist: p.track.artist,
          album: p.track.album || '',
          coverBuffer,
          coverMime: tagging.coverMimeOf(coverPath || ''),
        });
        p.track.tagged = true;
        result.tagged += 1;
      } catch (err) {
        if (result.failed.length < 10) result.failed.push(p.name + '：写入标签失败（' + err.message + '）');
      }
    }
    try {
      p.track.size = fs.statSync(target).size;
    } catch (err) {
      /* 忽略 */
    }
  }

  // 文件已不存在的记录一并清理
  index.tracks = index.tracks.filter((t) => fs.existsSync(path.join(LIB_DIR, t.file)));
  writeIndex(index);
  return result;
}

// 扫描 library 目录，把手动拷进来的音频登记进曲库索引（文件名或 ID3 标签作为元信息）
const AUDIO_EXTS = ['.mp3', '.m4a', '.flac', '.wav', '.aac', '.ogg', '.wma'];

function scanDirectory() {
  ensureAll();
  const index = readIndex();
  const known = new Set(index.tracks.map((t) => String(t.file).toLowerCase()));
  const files = fs.readdirSync(LIB_DIR).filter((name) => {
    if (name.startsWith('.')) return false;
    return AUDIO_EXTS.includes(path.extname(name).toLowerCase());
  });

  const added = [];
  files.forEach((file) => {
    if (known.has(file.toLowerCase())) return;
    const full = path.join(LIB_DIR, file);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch (err) {
      return;
    }
    if (!stat.isFile() || stat.size < 20 * 1024) return;

    const ext = path.extname(file);
    const base = path.basename(file, ext);
    let tags = null;
    if (ext.toLowerCase() === '.mp3') {
      try {
        tags = tagging.readMp3Tags(full);
      } catch (err) {
        tags = null;
      }
    }

    // 文件名「歌手 - 歌名」兜底，ID3 标签优先
    let artist = '未知歌手';
    let title = base;
    const parts = base.split(' - ');
    if (parts.length >= 2) {
      artist = parts[0].trim();
      title = parts.slice(1).join(' - ').trim();
    }
    if (tags && tags.artist) artist = tags.artist;
    if (tags && tags.title) title = tags.title;

    const id = sha1('local:' + file + ':' + stat.size).slice(0, 12);
    let cover = '';
    if (tags && tags.cover && tags.cover.data.length && tags.cover.data.length <= COVER_MAX_BYTES * 4) {
      const coverExt = tags.cover.mime.includes('png') ? '.png' : '.jpg';
      const coverName = id + coverExt;
      try {
        fs.writeFileSync(path.join(COVER_DIR, coverName), tags.cover.data);
        cover = 'covers/' + coverName;
      } catch (err) {
        cover = '';
      }
    }

    added.push({
      id,
      uid: 'local:' + file,
      source: 'local',
      sourceName: '本地文件',
      title,
      artist,
      album: (tags && tags.album) || '',
      durationMs: ext.toLowerCase() === '.mp3' ? tagging.readMp3DurationMs(full) : 0,
      preview: false,
      file,
      cover,
      coverUrl: '',
      size: stat.size,
      tagged: !!(tags && tags.title),
      addedAt: Date.now(),
    });
  });

  if (added.length) {
    index.tracks.push(...added);
    known.clear();
  }

  // 老索引里扫进来的文件没有时长（早期直接写 0），这里补算一次
  let repaired = 0;
  index.tracks.forEach((track) => {
    if (track.durationMs) return;
    if (String(track.file).toLowerCase().slice(-4) !== '.mp3') return;
    const full = path.join(LIB_DIR, track.file);
    try {
      if (!fs.existsSync(full)) return;
      const ms = tagging.readMp3DurationMs(full);
      if (ms > 0) {
        track.durationMs = ms;
        repaired += 1;
      }
    } catch (err) {
      /* 单个文件解析失败不影响其它 */
    }
  });

  // 顺带清掉指向已删除文件的记录
  const before = index.tracks.length;
  index.tracks = index.tracks.filter((track) => {
    try {
      return fs.existsSync(path.join(LIB_DIR, track.file));
    } catch (err) {
      return false;
    }
  });
  const removed = before - index.tracks.length;

  if (added.length || removed || repaired) writeIndex(index);
  return { added: added.length, removed, repaired, total: index.tracks.length };
}

function stats() {
  const tracks = readIndex().tracks;
  return {
    count: tracks.length,
    bytes: tracks.reduce((sum, t) => sum + (t.size || 0), 0),
    dir: LIB_DIR,
  };
}

module.exports = {
  LIB_DIR,
  COVER_DIR,
  list,
  findById,
  findByUid,
  findBySong,
  sameSong,
  adoptOnlineInfo,
  saveFromResponse,
  normalizeAll,
  scanDirectory,
  remove,
  stats,
};
