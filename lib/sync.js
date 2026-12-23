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

// tracks: [{ title, artist, fileName, srcPath, size }]
function startSync(tracks, driveId, folder) {
  pruneJobs();
  const targetDir = path.join(driveId, sanitizeFolder(folder));
  const job = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    driveId,
    folder: sanitizeFolder(folder),
    targetDir,
    total: tracks.length,
    totalBytes: tracks.reduce((sum, t) => sum + (t.size || 0), 0),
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
      fs.mkdirSync(targetDir, { recursive: true });
    } catch (err) {
      job.error = '无法创建目标文件夹：' + err.message;
      job.done = true;
      job.finishedAt = Date.now();
      return;
    }

    for (const track of tracks) {
      job.current = track.fileName;
      try {
        if (!fs.existsSync(track.srcPath)) throw new Error('本地文件不存在');
        fs.copyFileSync(track.srcPath, path.join(targetDir, track.fileName));
        job.copied += 1;
        job.bytes += track.size || 0;
      } catch (err) {
        job.failed += 1;
        if (job.errors.length < 10) job.errors.push(track.fileName + '：' + err.message);
      }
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

module.exports = { startSync, getJob, sanitizeFolder };
