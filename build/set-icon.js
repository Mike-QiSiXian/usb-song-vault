'use strict';

// 构建辅助：把图标与版本信息写进 exe（依赖 rcedit，未安装时跳过并提示）
const path = require('path');

const exe = path.join(__dirname, '..', 'dist', 'U盘歌库.exe');
const ico = path.join(__dirname, '..', 'public', 'favicon.ico');

(async () => {
  let rcedit;
  try {
    const mod = require('rcedit');
    rcedit = mod.default || mod.rcedit || mod;
  } catch (err) {
    console.warn('未安装 rcedit，已跳过 exe 图标。安装：npm install --no-save rcedit');
    return;
  }
  if (typeof rcedit !== 'function') {
    console.warn('rcedit 模块形式不兼容，已跳过 exe 图标');
    return;
  }

  await rcedit(exe, {
    icon: ico,
    'version-string': {
      ProductName: 'U盘歌库',
      FileDescription: 'U盘歌库 · 检索下载免费音频并同步到车载 U 盘',
      OriginalFilename: 'U盘歌库.exe',
    },
  });
  console.log('已写入 exe 图标与版本信息');
})();
