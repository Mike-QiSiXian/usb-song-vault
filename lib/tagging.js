'use strict';

// 车载 U 盘友好处理：文件名规范化 + MP3 ID3v2.3 标签写入（零依赖，不依赖 ffmpeg）
// 老车机普遍只认 MP3 + ID3v2，这里把标题/歌手/专辑/封面写进文件本身，
// 这样插到车机上能显示正确的歌名与封面，而不是一串文件名。

const fs = require('fs');
const path = require('path');

const ILLEGAL = /[\\/:*?"<>|\u0000-\u001f]/g;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const MAX_BASE_LENGTH = 80; // FAT32 下给路径留出余量

// 统一命名：歌手 - 歌名.mp3，去掉非法字符/结尾空格点，规避 Windows 保留名
function normalizeFileName(artist, title, ext) {
  let base = [artist, title]
    .filter(Boolean)
    .join(' - ')
    .replace(ILLEGAL, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!base) base = '未命名曲目';
  if (base.length > MAX_BASE_LENGTH) base = base.slice(0, MAX_BASE_LENGTH).replace(/[. ]+$/g, '');
  if (WINDOWS_RESERVED.test(base)) base = '_' + base;
  return base + (ext || '.mp3');
}

function syncsafe(size) {
  return Buffer.from([(size >> 21) & 0x7f, (size >> 14) & 0x7f, (size >> 7) & 0x7f, size & 0x7f]);
}

// ID3v2.3 文本帧：编码位 0x01 表示 UTF-16LE（带 BOM），中文不会乱码
function textFrame(id, text) {
  if (!text) return null;
  const body = Buffer.concat([
    Buffer.from([0x01]),
    Buffer.from('\ufeff' + text, 'utf16le'),
    Buffer.from([0x00, 0x00]),
  ]);
  const header = Buffer.alloc(10);
  header.write(id, 0, 4, 'latin1');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

function pictureFrame(mime, data) {
  if (!data || !data.length) return null;
  const body = Buffer.concat([
    Buffer.from([0x00]), // ISO-8859-1
    Buffer.from(mime + '\u0000', 'latin1'),
    Buffer.from([0x03]), // 封面（Front Cover）
    Buffer.from('\u0000', 'latin1'),
    data,
  ]);
  const header = Buffer.alloc(10);
  header.write('APIC', 0, 4, 'latin1');
  header.writeUInt32BE(body.length, 4);
  return Buffer.concat([header, body]);
}

// 已有 ID3v2 标签的字节长度（用于替换而不是叠加）
function existingTagLength(buf) {
  if (buf.length < 10 || buf.toString('latin1', 0, 3) !== 'ID3') return 0;
  const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
  const hasFooter = (buf[5] & 0x10) !== 0;
  return 10 + size + (hasFooter ? 10 : 0);
}

function writeMp3Tags(filePath, meta) {
  const buf = fs.readFileSync(filePath);
  const cut = existingTagLength(buf);
  const frames = [
    textFrame('TIT2', meta.title),
    textFrame('TPE1', meta.artist),
    textFrame('TALB', meta.album),
    textFrame('TSSE', 'U盘歌库'),
  ].filter(Boolean);
  if (meta.coverBuffer && meta.coverMime) {
    const pic = pictureFrame(meta.coverMime, meta.coverBuffer);
    if (pic) frames.push(pic);
  }
  const body = Buffer.concat(frames);
  const header = Buffer.alloc(10);
  header.write('ID3', 0, 3, 'latin1');
  header[3] = 3; // v2.3
  header[4] = 0; // 修订号
  header[5] = 0; // 标志位
  syncsafe(body.length).copy(header, 6);

  const tmp = filePath + '.tagtmp';
  fs.writeFileSync(tmp, Buffer.concat([header, body, buf.slice(cut)]));
  fs.renameSync(tmp, filePath);
  return { ok: true, size: fs.statSync(filePath).size };
}

function coverMimeOf(coverPath) {
  const ext = path.extname(coverPath || '').toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  return '';
}

module.exports = { normalizeFileName, writeMp3Tags, coverMimeOf, existingTagLength };
