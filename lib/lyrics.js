'use strict';

// 歌词获取：优先用 library 目录里的同名 .lrc 文件，没有就按歌名+歌手去网易云找。
// 只做纯文本 LRC 返回，时间轴解析交给前端。

const fs = require('fs');
const path = require('path');
const netease = require('./netease');

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

// LRC 常见 UTF-8 与 GBK 两种编码，先按 UTF-8 严格解码，失败再试 GBK
function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.toString('utf8').slice(1);
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.toString('utf16le').slice(1);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch (err) {
    try {
      return new TextDecoder('gbk').decode(buf);
    } catch (err2) {
      return buf.toString('latin1');
    }
  }
}

// 在 library 目录找与音频同名的 .lrc（大小写不敏感）
function readLocalLrc(libDir, fileName) {
  if (!fileName) return null;
  const base = path.basename(fileName, path.extname(fileName));
  let entries = [];
  try {
    entries = fs.readdirSync(libDir);
  } catch (err) {
    return null;
  }
  const wanted = (base + '.lrc').toLowerCase();
  const hit = entries.find((name) => name.toLowerCase() === wanted);
  if (!hit) return null;
  try {
    const text = decodeText(fs.readFileSync(path.join(libDir, hit)));
    return text.trim() ? { lrc: text, file: hit } : null;
  } catch (err) {
    return null;
  }
}

async function fetchJson(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': UA, Referer: 'https://music.163.com/', Accept: '*/*' },
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return res.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchNeteaseLyric(id) {
  const data = await fetchJson('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(id) + '&lv=1&kv=1&tv=-1');
  const lrc = (data && data.lrc && data.lrc.lyric) || '';
  return lrc.trim() ? lrc : null;
}

function norm(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[.,，。、!！?？'"“”‘’()（）[\]【】《》<>·:：;；|/\\_\-~`@#$%^&*+=]/g, '');
}

// 按歌名+歌手在网易云找一条最像的，取它的歌词
async function matchNeteaseLyric(title, artist) {
  let items = [];
  try {
    items = await netease.search([title, artist].filter(Boolean).join(' '), 8, 0);
  } catch (err) {
    return null;
  }
  const wantTitle = norm(title);
  const wantArtist = norm(artist);
  const scored = items
    .map((item) => {
      const sameTitle = norm(item.title) === wantTitle;
      const hay = norm(item.title);
      const titleHit = sameTitle || hay.includes(wantTitle) || wantTitle.includes(hay);
      const artistHit = wantArtist && (norm(item.artist).includes(wantArtist) || wantArtist.includes(norm(item.artist)));
      return { item, score: (sameTitle ? 2 : titleHit ? 1 : 0) + (artistHit ? 1 : 0) };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return null;

  const best = scored[0].item;
  try {
    const lrc = await fetchNeteaseLyric(best.id);
    if (!lrc) return null;
    return { lrc, matched: best.title + ' - ' + best.artist };
  } catch (err) {
    return null;
  }
}

// track: { uid, title, artist, file }
async function getLyrics(libDir, track) {
  const local = readLocalLrc(libDir, track.file);
  if (local) return { source: 'local', sourceLabel: '本地歌词', lrc: local.lrc, file: local.file };

  // 网易云来源可以直接用 id，其它来源按名字找
  const uid = String(track.uid || '');
  if (uid.startsWith('netease:')) {
    const id = uid.slice('netease:'.length);
    try {
      const lrc = await fetchNeteaseLyric(id);
      if (lrc) return { source: 'netease', sourceLabel: '网易云歌词', lrc, file: '' };
    } catch (err) {
      /* 取不到就继续按名字找 */
    }
  }

  const matched = await matchNeteaseLyric(track.title, track.artist);
  if (matched) return { source: 'netease', sourceLabel: '网易云歌词', lrc: matched.lrc, matched: matched.matched, file: '' };

  return { source: 'none', sourceLabel: '', lrc: '', file: '' };
}

module.exports = { getLyrics, readLocalLrc, fetchNeteaseLyric, matchNeteaseLyric };
