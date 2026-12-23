'use strict';

// 列出可用的磁盘（重点标记可移动磁盘），用于「一键同步到 U 盘」

const fs = require('fs');
const { execFile } = require('child_process');

const TYPE_NAMES = { 2: 'removable', 3: 'fixed', 4: 'network', 5: 'cdrom' };

function runPowerShell(script) {
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) return reject(new Error((stderr || err.message || '').trim() || '读取磁盘信息失败'));
        resolve(stdout);
      }
    );
  });
}

async function listDrives() {
  if (process.platform !== 'win32') {
    // 非 Windows：退化为常见挂载点列表，仅支持同步到这些目录
    const roots = process.platform === 'darwin' ? ['/Volumes'] : ['/media', '/mnt'];
    const drives = [];
    roots.forEach((root) => {
      try {
        fs.readdirSync(root).forEach((name) => {
          const dir = root + '/' + name;
          try {
            const stat = fs.statSync(dir);
            if (stat.isDirectory()) drives.push({ id: dir, name, type: 'unknown', totalBytes: 0, freeBytes: 0, ready: true });
          } catch (err) {
            /* 忽略无权限项 */
          }
        });
      } catch (err) {
        /* 目录不存在 */
      }
    });
    return drives;
  }

  const script =
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8; ' +
    'Get-CimInstance Win32_LogicalDisk | ' +
    'Select-Object DeviceID,VolumeName,DriveType,Size,FreeSpace | ConvertTo-Json -Compress';
  const out = (await runPowerShell(script)).trim();
  if (!out) return [];
  const raw = JSON.parse(out);
  const list = Array.isArray(raw) ? raw : [raw];
  return list
    .map((d) => ({
      id: d.DeviceID,
      name: d.VolumeName || '',
      type: TYPE_NAMES[d.DriveType] || 'unknown',
      totalBytes: Number(d.Size) || 0,
      freeBytes: Number(d.FreeSpace) || 0,
      ready: Number(d.Size) > 0,
    }))
    .sort((a, b) => {
      const rank = (x) => (x.type === 'removable' ? 0 : x.type === 'fixed' ? 1 : 2);
      return rank(a) - rank(b) || a.id.localeCompare(b.id);
    });
}

module.exports = { listDrives };
