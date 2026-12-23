'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

function sha1(text) {
  return crypto.createHash('sha1').update(String(text)).digest('hex');
}

function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return fallback;
  }
}

// 先写临时文件再重命名，避免进程中断导致索引文件损坏
function writeJsonAtomic(file, data) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

const ILLEGAL_CHARS = /[\\/:*?"<>|\u0000-\u001f]/g;

function safeFileName(name, fallback) {
  let base = String(name || '')
    .replace(ILLEGAL_CHARS, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .trim();
  if (!base) base = fallback || 'track';
  if (base.length > 90) base = base.slice(0, 90).trim();
  return base;
}

// 解析 Range 头，返回 {start, end} 或 null（不合法/不支持时回退整文件）
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m) return null;
  let start = m[1] === '' ? null : parseInt(m[1], 10);
  let end = m[2] === '' ? null : parseInt(m[2], 10);
  if (start === null && end === null) return null;
  if (start === null) {
    // bytes=-N 表示最后 N 字节
    const len = Math.min(end, size);
    start = size - len;
    end = size - 1;
  } else if (end === null || end >= size) {
    end = size - 1;
  }
  if (start > end || start >= size) return { invalid: true };
  return { start, end };
}

module.exports = { sha1, ensureDir, readJson, writeJsonAtomic, safeFileName, parseRange };
