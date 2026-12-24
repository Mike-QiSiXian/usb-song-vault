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

function swap16(buf) {
  const out = Buffer.from(buf);
  for (let i = 0; i + 1 < out.length; i += 2) {
    const a = out[i];
    out[i] = out[i + 1];
    out[i + 1] = a;
  }
  return out;
}

// 解析 ID3v2 文本帧内容（去掉编码位与结尾的 \0）
function decodeTextFrame(body) {
  if (!body.length) return '';
  const enc = body[0];
  const text = body.slice(1);
  if (enc === 0) return text.toString('latin1').replace(/\u0000+$/, '').trim();
  if (enc === 3) return text.toString('utf8').replace(/\u0000+$/, '').trim();
  if (text.length >= 2) {
    const bom = text.readUInt16LE(0);
    if (bom === 0xfffe) return swap16(text.slice(2)).toString('utf16le').replace(/\u0000+$/, '').trim();
    if (bom === 0xfeff) return text.slice(2).toString('utf16le').replace(/\u0000+$/, '').trim();
  }
  return text.toString('utf16le').replace(/\u0000+$/, '').trim();
}

function parseApic(body) {
  if (body.length < 4) return null;
  const enc = body[0];
  const mimeEnd = body.indexOf(0, 1);
  if (mimeEnd < 0) return null;
  const mime = body.toString('latin1', 1, mimeEnd);
  let pos = mimeEnd + 1 + 1; // 跳过图片类型字节
  if (enc === 1 || enc === 2) {
    while (pos + 1 < body.length && !(body[pos] === 0 && body[pos + 1] === 0)) pos += 2;
    pos += 2;
  } else {
    const descEnd = body.indexOf(0, pos);
    if (descEnd < 0) return null;
    pos = descEnd + 1;
  }
  const data = body.slice(pos);
  if (!data.length) return null;
  return { mime: mime || 'image/jpeg', data };
}

// 读取 MP3 的 ID3v2 标题/歌手/专辑/内嵌封面（用于导入手动拷进目录的文件）
function readMp3Tags(filePath) {
  const result = { title: '', artist: '', album: '', cover: null };
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(10);
    if (fs.readSync(fd, head, 0, 10, 0) < 10) return result;
    if (head.toString('latin1', 0, 3) !== 'ID3') return result;
    const version = head[3];
    const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
    if (size <= 0 || size > 16 * 1024 * 1024) return result;
    const tag = Buffer.alloc(size);
    fs.readSync(fd, tag, 0, size, 10);

    let pos = 0;
    while (pos + 10 <= tag.length) {
      const id = tag.toString('latin1', pos, pos + 4);
      if (!/^[A-Z0-9]{4}$/.test(id)) break;
      let frameSize;
      if (version >= 4) {
        frameSize =
          ((tag[pos + 4] & 0x7f) << 21) |
          ((tag[pos + 5] & 0x7f) << 14) |
          ((tag[pos + 6] & 0x7f) << 7) |
          (tag[pos + 7] & 0x7f);
      } else {
        frameSize = tag.readUInt32BE(pos + 4);
      }
      if (frameSize <= 0 || pos + 10 + frameSize > tag.length) break;
      const body = tag.slice(pos + 10, pos + 10 + frameSize);
      if (id === 'TIT2') result.title = decodeTextFrame(body);
      else if (id === 'TPE1') result.artist = decodeTextFrame(body);
      else if (id === 'TALB') result.album = decodeTextFrame(body);
      else if (id === 'APIC' && !result.cover) result.cover = parseApic(body);
      pos += 10 + frameSize;
    }
  } catch (err) {
    /* 损坏或非标准标签时返回已读到的部分 */
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (err) {
        /* 忽略 */
      }
    }
  }
  return result;
}

// MPEG Layer3 比特率/采样率表，用于推算时长
const MP3_BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const MP3_BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const MP3_RATES_V1 = [44100, 48000, 32000];
const MP3_RATES_V2 = [22050, 24000, 16000];
const MP3_RATES_V25 = [11025, 12000, 8000];

function parseFrameHeader(buf, offset) {
  if (offset + 4 > buf.length) return null;
  const b1 = buf[offset + 1];
  const b2 = buf[offset + 2];
  const versionBits = (b1 >> 3) & 0x03; // 0=MPEG2.5 1=保留 2=MPEG2 3=MPEG1
  const layerBits = (b1 >> 1) & 0x03; // 1=Layer3
  if (versionBits === 1 || layerBits !== 1) return null;
  const bitrateIndex = (b2 >> 4) & 0x0f;
  const rateIndex = (b2 >> 2) & 0x03;
  if (bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) return null;
  const isV1 = versionBits === 3;
  const bitrate = (isV1 ? MP3_BITRATES_V1 : MP3_BITRATES_V2)[bitrateIndex];
  const rates = isV1 ? MP3_RATES_V1 : versionBits === 2 ? MP3_RATES_V2 : MP3_RATES_V25;
  const sampleRate = rates[rateIndex];
  if (!bitrate || !sampleRate) return null;
  return { v1: isV1, bitrate, sampleRate, samplesPerFrame: isV1 ? 1152 : 576 };
}

// 读取 MP3 时长（毫秒）：先看 Xing/Info/VBRI 帧里的总帧数（VBR 也准），
// 没有就按首帧比特率估算 CBR 时长。解析不出来返回 0，不影响播放。
function readMp3DurationMs(filePath) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const total = fs.fstatSync(fd).size;
    if (total < 1024) return 0;

    const head = Buffer.alloc(10);
    if (fs.readSync(fd, head, 0, 10, 0) < 10) return 0;
    let audioStart = 0;
    if (head.toString('latin1', 0, 3) === 'ID3') {
      const size = ((head[6] & 0x7f) << 21) | ((head[7] & 0x7f) << 14) | ((head[8] & 0x7f) << 7) | (head[9] & 0x7f);
      audioStart = 10 + size + (head[5] & 0x10 ? 10 : 0);
    }

    let audioEnd = total;
    if (total > 128) {
      const tail = Buffer.alloc(3);
      if (fs.readSync(fd, tail, 0, 3, total - 128) === 3 && tail.toString('latin1') === 'TAG') audioEnd = total - 128;
    }
    const audioBytes = audioEnd - audioStart;
    if (audioBytes <= 0 || audioStart >= total) return 0;

    const chunk = Buffer.alloc(Math.min(64 * 1024, total - audioStart));
    const readLen = fs.readSync(fd, chunk, 0, chunk.length, audioStart);

    let frameOffset = -1;
    let info = null;
    for (let i = 0; i + 4 <= readLen; i += 1) {
      if (chunk[i] === 0xff && (chunk[i + 1] & 0xe0) === 0xe0) {
        info = parseFrameHeader(chunk, i);
        if (info) {
          frameOffset = i;
          break;
        }
      }
    }
    if (frameOffset < 0 || !info) return 0;

    const sideInfo = info.v1 ? 32 : 17;
    const vbrPos = frameOffset + 4 + sideInfo;
    if (vbrPos + 12 <= readLen) {
      const marker = chunk.toString('latin1', vbrPos, vbrPos + 4);
      if (marker === 'Xing' || marker === 'Info') {
        const frames = chunk.readUInt32BE(vbrPos + 8);
        if (frames > 0) return Math.round((frames * info.samplesPerFrame * 1000) / info.sampleRate);
      }
    }
    const vbriPos = frameOffset + 4 + 32;
    if (vbriPos + 18 <= readLen && chunk.toString('latin1', vbriPos, vbriPos + 4) === 'VBRI') {
      const frames = chunk.readUInt32BE(vbriPos + 14);
      if (frames > 0) return Math.round((frames * info.samplesPerFrame * 1000) / info.sampleRate);
    }

    return Math.round((audioBytes * 8000) / info.bitrate);
  } catch (err) {
    return 0;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (err) {
        /* 忽略 */
      }
    }
  }
}

module.exports = {
  normalizeFileName,
  writeMp3Tags,
  coverMimeOf,
  existingTagLength,
  readMp3Tags,
  readMp3DurationMs,
};
