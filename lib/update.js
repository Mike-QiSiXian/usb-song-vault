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
const { Readable, Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { spawn } = require('child_process');
const { ensureDir, writeJsonAtomic } = require('./util');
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

const API_URL = 'https://api.github.com/repos/' + REPO + '/releases/latest';
const RELEASE_PAGE = 'https://github.com/' + REPO + '/releases/latest';
const USER_AGENT = 'usb-song-vault/' + VERSION;
// 同一份检查结果缓存 10 分钟，避免反复点按钮撞上 GitHub 的匿名调用限额（60 次/小时）
const CHECK_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15 * 1000;
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;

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
    asset: asset
      ? {
          name: asset.name,
          size: Number(asset.size) || 0,
          url: asset.browser_download_url,
          updatedAt: asset.updated_at || '',
        }
      : null,
  };
}

// 只做「查」：返回当前版本、最新版本、是否有更新、发布说明
async function check(options) {
  const force = !!(options && options.force);
  if (!force && cachedCheck && Date.now() - cachedCheck.at < CHECK_TTL_MS) {
    return Object.assign({}, cachedCheck.payload, { cached: true, stage: status.stage });
  }
  const base = { current: VERSION, repo: REPO, releasePage: RELEASE_PAGE, mode: IS_SEA ? 'exe' : 'source' };
  try {
    const release = await fetchLatestRelease();
    latestRelease = release;
    const payload = Object.assign(base, {
      latest: release.version,
      hasUpdate: !!release.version && compareVersion(release.version, VERSION) > 0,
      notes: release.notes,
      publishedAt: release.publishedAt,
      htmlUrl: release.htmlUrl,
      asset: release.asset,
      checkedAt: Date.now(),
    });
    cachedCheck = { at: Date.now(), payload };
    return Object.assign({}, payload, { stage: status.stage, cached: false });
  } catch (err) {
    const reason =
      err && (err.name === 'TimeoutError' || err.name === 'AbortError')
        ? '连接 GitHub 超时'
        : (err && err.message) || '未知错误';
    return Object.assign(base, {
      latest: '',
      hasUpdate: false,
      error: '检查更新失败：' + reason + '（国内网络访问 api.github.com 可能需要代理）',
    });
  }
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
    try {
      ensureDir(UPDATE_DIR);
      fs.rmSync(UPDATE_FILE, { force: true });
      const res = await fetch(asset.url, {
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/octet-stream' },
        redirect: 'follow',
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      });
      if (!res.ok || !res.body) throw new Error('下载失败（HTTP ' + res.status + '）');
      const declared = Number(res.headers.get('content-length')) || asset.size || 0;
      if (declared) status.total = declared;
      const counter = new Transform({
        transform(chunk, enc, done) {
          received += chunk.length;
          status.received = received;
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(res.body), counter, fs.createWriteStream(UPDATE_FILE));
      const size = fs.statSync(UPDATE_FILE).size;
      if (status.total && size !== status.total) {
        throw new Error('下载不完整（' + size + '/' + status.total + ' 字节）');
      }
      status.received = size;
      status.total = size;
      status.stage = 'downloaded';
    } catch (err) {
      fs.rmSync(UPDATE_FILE, { force: true });
      status.stage = 'error';
      status.error = '下载更新包失败：' + ((err && err.message) || '未知错误');
    } finally {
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
