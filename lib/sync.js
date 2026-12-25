'use strict';

// 曲库同步到 U 盘：后台任务 + 轮询进度（拷贝过程可能持续数十秒）

const fs = require('fs');
const path = require('path');

const jobs = new Map();
const JOB_KEEP_MS = 10 * 60 * 1000;

function sanitizeFolder(folder) {
  return String(folder || '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '')
    .replace(/^\.+/, '')
    .replace(/[. ]+$/g, '')
    .trim()
    .slice(0, 60);
}

function pruneJobs() {
  const now = Date.now();
  jobs.forEach((job, id) => {
    if (job.done && now - job.finishedAt > JOB_KEEP_MS) jobs.delete(id);
  });
}

// 增量规划：目标端已有同名且字节数一致的文件视为无需再拷
function plan(tracks, targetDir) {
  const pending = [];
  const skipped = [];
  let needBytes = 0;
  for (const track of tracks) {
    let same = false;
    try {
      const stat = fs.statSync(path.join(targetDir, track.fileName));
      same = stat.isFile() && track.size > 0 && stat.size === track.size;
    } catch (err) {
      same = false; // 目标文件不存在，正常拷贝
    }
    if (same) {
      skipped.push(track.fileName);
    } else {
      pending.push(track);
      needBytes += track.size || 0;
    }
  }
  return { pending, skipped, needBytes };
}

// 供接口层提前做空间校验与「是否全部已同步」判断
function planSync(tracks, driveId, folder) {
  const targetDir = path.join(driveId, sanitizeFolder(folder));
  return Object.assign({ targetDir }, plan(tracks, targetDir));
}

// tracks: [{ title, artist, fileName, srcPath, size }]
function startSync(tracks, driveId, folder) {
  pruneJobs();
  const targetDir = path.join(driveId, sanitizeFolder(folder));
  const prepared = plan(tracks, targetDir);
  const job = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    driveId,
    folder: sanitizeFolder(folder),
    targetDir,
    total: tracks.length,
    skipped: prepared.skipped.length,
    totalBytes: prepared.needBytes,
    copied: 0,
    failed: 0,
    bytes: 0,
    current: '',
    errors: [],
    done: false,
    error: null,
    startedAt: Date.now(),
  };
  jobs.set(job.id, job);

  (async () => {
    try {
      await fs.promises.mkdir(targetDir, { recursive: true });
    } catch (err) {
      job.error = '无法创建目标文件夹：' + err.message;
      job.done = true;
      job.finishedAt = Date.now();
      return;
    }

    // 逐个异步复制：不能用 copyFileSync，否则事件循环被占满，
    // 前端的进度轮询要等全部复制完才拿到响应，进度条会“瞬间满格”
    for (const track of prepared.pending) {
      job.current = track.fileName;
      try {
        if (!fs.existsSync(track.srcPath)) throw new Error('本地文件不存在');
        await fs.promises.copyFile(track.srcPath, path.join(targetDir, track.fileName));
        job.copied += 1;
        job.bytes += track.size || 0;
      } catch (err) {
        job.failed += 1;
        if (job.errors.length < 10) job.errors.push(track.fileName + '：' + err.message);
      }
      // 单个文件很小时也让出一次事件循环，保证进度能被及时读到
      await new Promise((resolve) => setImmediate(resolve));
    }
    job.current = '';
    job.done = true;
    job.finishedAt = Date.now();
  })();

  return job;
}

function getJob(id) {
  return jobs.get(id) || null;
}

// 是否还有未完成的同步任务（用于避免客户端退出时打断拷贝）
function hasActiveJob() {
  for (const job of jobs.values()) {
    if (!job.done) return true;
  }
  return false;
}

module.exports = { startSync, planSync, getJob, hasActiveJob, sanitizeFolder };
