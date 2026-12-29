'use strict';

// 版本号的唯一来源是 package.json：
//  - 源码运行（node server.js）时直接从磁盘读 package.json
//  - 绿色版 exe 里没有 package.json，改由 build/build-sea.js 打包时注入 __APP_VERSION 常量

const fs = require('fs');
const path = require('path');

// GitHub 仓库（检查更新用）。改仓库地址只需要改这里
const REPO = 'Mike-QiSiXian/usb-song-vault';

function readVersion() {
  if (typeof __APP_VERSION === 'string') return __APP_VERSION;
  try {
    const raw = fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8');
    return String(JSON.parse(raw).version || '0.0.0');
  } catch (err) {
    return '0.0.0';
  }
}

module.exports = { VERSION: readVersion(), REPO };
