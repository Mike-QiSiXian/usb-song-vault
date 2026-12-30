'use strict';

// 检查更新 / 自动更新：
//  1) 找 GitHub 上最新的 release（tag 形如 v1.1.0）
//  2) 把 release 里的 exe 资产流式下载到 data/update/，前端轮询进度
//  3) 「立即更新」时写下待替换标记并再拉起一个自身副本；新进程在启动阶段完成 exe 替换，
//     再拉起换好的新版 exe。之所以把替换放到启动阶段，是因为运行中的 exe 不能被覆盖、
//     但可以改名——这样即使中途被打断，下次打开程序也会自动把更新装完。
// 只在绿色版 exe 里做自替换；源码运行（node server.js）只提示有新版本，不动文件。

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');
const { ensureDir, readJson, writeJsonAtomic } = require('./util');
const { VERSION, REPO } = require('./version');

let sea = null;
try {
  sea = require('node:sea');
} catch (err) {
  sea = null;
}
const IS_SEA = !!(sea && typeof sea.isSea === 'function' && sea.isSea());
// 绿色版 exe 的根目录是 exe 所在目录，源码运行是项目根目录
const ROOT = IS_SEA ? path.dirname(process.execPath) : path.join(__dirname, '..');
const UPDATE_DIR = path.join(ROOT, 'data', 'update');
const UPDATE_FILE = path.join(UPDATE_DIR, 'U盘歌库.exe.new');
const PENDING_FILE = path.join(UPDATE_DIR, 'pending.json');
// 记着这个半成品是哪个版本下的，避免把不同版本的碎片拼到一起
const PARTIAL_FILE = path.join(UPDATE_DIR, 'partial.json');
// 上次检查结果落盘：程序重开一次不用重新打 GitHub，省匿名调用额度
const CACHE_FILE = path.join(UPDATE_DIR, 'last-check.json');

const API_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const RELEASE_PAGE = 'https://github.com/' + REPO + '/releases/latest';
const USER_AGENT = 'usb-song-vault/' + VERSION;
// release 里的安装包资产名（GitHub 会过滤掉资产名里的中文，所以统一用英文名）
const ASSET_NAME = 'usb-song-vault.exe';
// 同一份检查结果缓存 10 分钟，避免反复点按钮撞上 GitHub 的匿名调用限额（60 次/小时）
const CHECK_TTL_MS = 10 * 60 * 1000;
// 失败结果缓存 1 分钟：连点按钮时不再反复打 GitHub
const ERROR_TTL_MS = 60 * 1000;
const FETCH_TIMEOUT_MS = 15 * 1000;
// 下载只看「有没有在动」：60 秒没收到任何数据算断线，整包再给 30 分钟兜底（慢网下 90MB 也能下完）
const DOWNLOAD_STALL_MS = 60 * 1000;
const DOWNLOAD_MAX_MS = 30 * 60 * 1000;

let cachedCheck = null;
let latestRelease = null;
let downloading = false;
let status = { stage: 'idle', received: 0, total: 0, error: '', file: '' };

// "v1.1.0" / "1.1.0-beta.1" -> [1,1,0]
function toParts(version) {
  const nums = String(version || '')
    .replace(/^v/i, '')
    .split(/[.\-+]/)
    .map((part) => parseInt(part, 10));
  return [0, 1, 2].map((i) => (Number.isFinite(nums[i]) ? nums[i] : 0));
}

function compareVersion(a, b) {
  const left = toParts(a);
  const right = toParts(b);
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return left[i] > right[i] ? 1 : -1;
  }
  return 0;
}

function currentVersion() {
  return VERSION;
}

function releasePage() {
  return RELEASE_PAGE;
}

function statusSnapshot() {
  return Object.assign({}, status, {
    current: VERSION,
    mode: IS_SEA ? 'exe' : 'source',
  });
}

async function fetchLatestRelease() {
  const res = await fetch(API_URL, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (res.status === 404) throw new Error('仓库还没有发布过任何版本');
  if (res.status === 403) throw new Error('GitHub 调用次数超限，请稍后再试');
  if (!res.ok) throw new Error('GitHub 返回 HTTP ' + res.status);
  const data = await res.json();
  const assets = Array.isArray(data.assets) ? data.assets : [];
  const asset = assets.find((item) => /\.exe$/i.test(item.name || '')) || assets[0] || null;
  return {
    version: String(data.tag_name || data.name || '').trim(),
    notes: String(data.body || '').trim(),
    publishedAt: data.published_at || '',
    htmlUrl: data.html_url || RELEASE_PAGE,
    via: 'api',
    asset: asset
      ? {
          name: asset.name,
          size: Number(asset.size) || 0,
          url: asset.browser_download_url,
          updatedAt: asset.updated_at || '',
          // GitHub 现在会给资产附 sha256，下完校验一下，避免装到坏包
          digest: asset.digest || (asset.digest_sha256 ? 'sha256:' + asset.digest_sha256 : ''),
        }
      : null,
  };
}

// 只做「查」：返回当前版本、最新版本、是否有更新、发布说明
// API 被限流 / 被墙时的兜底：发布页的 /releases/latest 会 302 到 /tag/vX.Y.Z，
// 这个地址不走 api.github.com，不占匿名调用额度；资产名固定，地址可以直接拼出来
async function fetchLatestFromPage() {
  const res = await fetch('https://github.com/' + REPO + '/releases/latest', {
    method: 'GET',
    redirect: 'manual',
    headers: { 'User-Agent': USER_AGENT },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  const location = res.headers.get('location') || '';
  const matched = location.match(/\/tag\/([^/?#]+)/);
  if (!matched) throw new Error('发布页没有跳转到版本标签（HTTP ' + res.status + '）');
  const version = decodeURIComponent(matched[1]);
  return {
    version,
    notes: '',
    publishedAt: '',
    htmlUrl: 'https://github.com/' + REPO + '/releases/tag/' + encodeURIComponent(version),
    via: 'page',
    asset: {
      name: ASSET_NAME,
      // 页面拿不到体积，留给下载时的 content-length
      size: 0,
      url:
        'https://github.com/' + REPO + '/releases/download/' + encodeURIComponent(version) + '/' + ASSET_NAME,
      updatedAt: '',
      digest: '',
    },
  };
}

async function check(options) {
  const force = !!(options && options.force);
  const fresh = cachedCheck && Date.now() - cachedCheck.at < cachedCheck.ttl;
  // 手动检查（force）要绕开成功结果的缓存，但失败结果 1 分钟内仍然复用，免得断网时连点把额度刷光
  const errorCache = !!(cachedCheck && cachedCheck.payload && cachedCheck.payload.error);
  if (fresh && (!force || errorCache)) {
    return Object.assign({}, cachedCheck.payload, { cached: true, stage: status.stage });
  }
  // 内存里没有（刚启动程序）就看看上次落盘的结果，避免每次开程序都打一次 GitHub
  // 注意：缓存里的 current / hasUpdate 是按当时那个版本算的，换过版本就必须作废，
  // 否则升级完成后界面还会显示旧版本、提示可更新
  if (!force && !cachedCheck) {
    const saved = readJson(CACHE_FILE, null);
    const usable = saved && saved.payload && saved.payload.current === VERSION && Date.now() - (saved.at || 0) < CHECK_TTL_MS;
    if (usable) {
      cachedCheck = { at: saved.at, ttl: CHECK_TTL_MS, payload: saved.payload };
      latestRelease = saved.payload.asset
        ? {
            version: saved.payload.latest,
            notes: saved.payload.notes || '',
            publishedAt: saved.payload.publishedAt || '',
            htmlUrl: saved.payload.htmlUrl || RELEASE_PAGE,
            asset: saved.payload.asset,
            via: 'api',
          }
        : null;
      return Object.assign({}, saved.payload, { cached: true, stage: status.stage });
    }
    if (saved) fs.rmSync(CACHE_FILE, { force: true });
  }
  const base = { current: VERSION, repo: REPO, releasePage: RELEASE_PAGE, mode: IS_SEA ? 'exe' : 'source' };
  try {
    let release = null;
    let apiError = null;
    try {
      release = await fetchLatestRelease();
    } catch (err) {
      apiError = err;
      // 限额（403/429）或 api.github.com 连不上时退回发布页，别让用户卡在「调用超限」
      release = await fetchLatestFromPage().catch(() => {
        throw apiError;
      });
    }
    latestRelease = release;
    const payload = Object.assign(base, {
      latest: release.version,
      hasUpdate: !!release.version && compareVersion(release.version, VERSION) > 0,
      notes: release.notes,
      publishedAt: release.publishedAt,
      htmlUrl: release.htmlUrl,
      asset: release.asset,
      notice: release.via === 'page' ? 'GitHub API 限流或不可达，已改用发布页信息' : '',
      checkedAt: Date.now(),
    });
    cachedCheck = { at: Date.now(), ttl: CHECK_TTL_MS, payload };
    try {
      ensureDir(UPDATE_DIR);
      writeJsonAtomic(CACHE_FILE, { at: cachedCheck.at, payload });
    } catch (cacheErr) {
      /* 落盘失败不影响本次结果 */
    }
    return Object.assign({}, payload, { stage: status.stage, cached: false });
  } catch (err) {
    const reason =
      err && (err.name === 'TimeoutError' || err.name === 'AbortError')
        ? '连接 GitHub 超时'
        : (err && err.message) || '未知错误';
    const payload = Object.assign(base, {
      latest: '',
      hasUpdate: false,
      error: '检查更新失败：' + reason + '（国内网络访问 GitHub 可能需要代理）',
    });
    // 失败结果也短暂缓存，避免连点按钮把额度越刷越少
    cachedCheck = { at: Date.now(), ttl: ERROR_TTL_MS, payload };
    return payload;
  }
}

// 校验文件 sha256（GitHub 的资产摘要），大文件用流式读，避免一次性读进内存
function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

// 后台下载，前端通过 statusSnapshot() 轮询进度
function startDownload() {
  if (downloading) return;
  const release = latestRelease;
  const asset = release && release.asset;
  if (!asset || !asset.url) throw new Error('没有可下载的更新包，请先检查更新');
  downloading = true;
  status = { stage: 'downloading', received: 0, total: asset.size || 0, error: '', file: UPDATE_FILE };

  (async () => {
    let received = 0;
    let stallTimer = null;
    let maxTimer = null;
    let controller = null;
    let aborted = '';
    try {
      ensureDir(UPDATE_DIR);
      // 上次下了一半的文件能续传：90MB 的包在慢网下断一次不用从头再来
      // 但只认同一个版本的碎片，换了版本就丢掉重下，避免拼出坏包
      const partial = readJson(PARTIAL_FILE, null);
      const sameVersion = !!partial && partial.version === (release.version || '');
      // 走发布页兜底时拿不到资产体积，退回上次记下的体积（可能也是 0，那就单纯按已下大小续传）
      const expected = asset.size || (sameVersion && partial.size) || 0;
      let startAt = 0;
      if (sameVersion && fs.existsSync(UPDATE_FILE)) {
        const existSize = fs.statSync(UPDATE_FILE).size;
        if (existSize > 0 && (!expected || existSize < expected)) startAt = existSize;
        else fs.rmSync(UPDATE_FILE, { force: true });
      } else {
        fs.rmSync(UPDATE_FILE, { force: true });
      }
      writeJsonAtomic(PARTIAL_FILE, { version: release.version || '', size: expected, at: Date.now() });

      const headers = { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' };
      if (startAt) headers.Range = 'bytes=' + startAt + '-';

      // 不用「整包固定超时」：网慢会被误杀。改成没有数据流入就中断 + 整体兜底上限
      controller = new AbortController();
      const armStall = () => {
        if (stallTimer) clearTimeout(stallTimer);
        stallTimer = setTimeout(() => {
          aborted = '下载停顿超过 ' + Math.round(DOWNLOAD_STALL_MS / 1000) + ' 秒，网络可能中断了';
          controller.abort();
        }, DOWNLOAD_STALL_MS);
      };
      maxTimer = setTimeout(() => {
        aborted = '下载总时长超过 ' + Math.round(DOWNLOAD_MAX_MS / 60000) + ' 分钟';
        controller.abort();
      }, DOWNLOAD_MAX_MS);
      armStall();

      const res = await fetch(asset.url, { headers, redirect: 'follow', signal: controller.signal });
      if (res.status === 416 && startAt) {
        // 断点位置服务器不认，删掉重下
        fs.rmSync(UPDATE_FILE, { force: true });
        throw new Error('续传位置已失效，请再点一次「立即更新」重新下载');
      }
      if (!res.ok || !res.body) throw new Error('下载失败（HTTP ' + res.status + '）');
      // 大版本换了资产（服务器忽略 Range 返回整包）时按整包处理，进度从 0 开始
      if (startAt && res.status === 200) startAt = 0;

      const resumed = res.status === 206 && startAt > 0;
      received = resumed ? startAt : 0;
      const declared = resumed
        ? Number((res.headers.get('content-range') || '').split('/')[1]) || asset.size || 0
        : Number(res.headers.get('content-length')) || asset.size || 0;
      if (declared) status.total = declared;
      status.received = received;

      const counter = new Transform({
        transform(chunk, enc, done) {
          received += chunk.length;
          status.received = received;
          armStall();
          done(null, chunk);
        },
      });
      await pipeline(
        Readable.fromWeb(res.body),
        counter,
        fs.createWriteStream(UPDATE_FILE, { flags: resumed ? 'a' : 'w' })
      );
      const size = fs.statSync(UPDATE_FILE).size;
      if (status.total && size !== status.total) {
        fs.rmSync(UPDATE_FILE, { force: true });
        throw new Error('下载不完整（' + size + '/' + status.total + ' 字节），已丢弃');
      }
      // 有 sha256 摘要就校验，防止网络篡改或拼错包导致替换后打不开
      if (asset.digest && /^sha256:/i.test(asset.digest)) {
        const expected = asset.digest.slice(7).toLowerCase();
        const actual = await sha256File(UPDATE_FILE);
        if (actual !== expected) {
          fs.rmSync(UPDATE_FILE, { force: true });
          throw new Error('更新包校验不通过，请重新下载');
        }
      }
      fs.rmSync(PARTIAL_FILE, { force: true });
      status.received = size;
      status.total = size;
      status.stage = 'downloaded';
    } catch (err) {
      // 已经下到的部分留着，下次点「立即更新」会从这里续传
      const isAbort = err && (err.name === 'AbortError' || err.name === 'TimeoutError');
      status.stage = 'error';
      status.error =
        '下载更新包失败：' +
        (aborted || (isAbort ? '连接被中断' : (err && err.message) || '未知错误')) +
        (status.received ? '；已下载 ' + Math.round((status.received / (status.total || status.received)) * 100) + '%，再点一次「立即更新」会接着下' : '');
    } finally {
      if (stallTimer) clearTimeout(stallTimer);
      if (maxTimer) clearTimeout(maxTimer);
      downloading = false;
    }
  })();
}

// 把「已下载好、等待替换」记下来：替换动作放在下次启动时做（那时 exe 没被占用）
function markPending() {
  ensureDir(UPDATE_DIR);
  writeJsonAtomic(PENDING_FILE, {
    version: latestRelease ? latestRelease.version : '',
    file: UPDATE_FILE,
    at: Date.now(),
  });
}

// 启动阶段完成替换：把正在运行的 exe 改成 .old 备份，把新 exe 挪到原位置
function applyPending() {
  if (!IS_SEA) return false;
  if (!fs.existsSync(PENDING_FILE) || !fs.existsSync(UPDATE_FILE)) return false;
  const exePath = process.execPath;
  let backup = exePath + '.old';
  try {
    // 清掉上一次留下的备份；删不掉（还被别的实例占着）就换个名字放
    try {
      fs.rmSync(backup, { force: true });
    } catch (err) {
      backup = exePath + '.old-' + Date.now();
    }
    fs.renameSync(exePath, backup);
    fs.renameSync(UPDATE_FILE, exePath);
    fs.rmSync(PENDING_FILE, { force: true });
    // 旧版本的检查结果作废，新版本启动后重新检查一次（版本号变了，结果必然不同）
    fs.rmSync(CACHE_FILE, { force: true });
    status.stage = 'applied';
    return true;
  } catch (err) {
    console.error('替换 exe 失败：' + err.message);
    // 尽量恢复原样，标记保留，下次启动再试
    try {
      if (!fs.existsSync(exePath) && fs.existsSync(backup)) fs.renameSync(backup, exePath);
    } catch (restoreErr) {
      console.error('恢复旧 exe 失败：' + restoreErr.message);
    }
    return false;
  }
}

// 立即更新：写下待替换标记，再拉起一个自身副本；
// 那个进程启动时会完成替换并以新版 exe 继续运行，本进程随后退出
function apply() {
  if (!IS_SEA) {
    throw new Error('当前是源码运行模式，自动替换只对绿色版 exe 生效；源码更新请 git pull');
  }
  if (status.stage !== 'downloaded' || !fs.existsSync(UPDATE_FILE)) {
    throw new Error('更新包还没下载完成');
  }
  markPending();
  status.stage = 'pending';
  const child = spawn(process.execPath, ['--update-restart', String(process.pid)], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  child.on('error', (err) => console.error('拉起更新进程失败：' + err.message));
  child.unref();
}

module.exports = {
  currentVersion,
  releasePage,
  check,
  startDownload,
  statusSnapshot,
  apply,
  applyPending,
  compareVersion,
};
