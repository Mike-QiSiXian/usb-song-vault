'use strict';

// 构建辅助：把当前运行 exe 的 node.exe 复制成 dist/U盘歌库.exe（作为 SEA 注入的宿主）
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, '..', 'dist', 'U盘歌库.exe');
fs.copyFileSync(process.execPath, target);
console.log('已复制宿主：' + target);
