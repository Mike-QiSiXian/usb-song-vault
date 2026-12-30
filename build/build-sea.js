'use strict';

// 打包绿色版 exe 的构建脚本：
//  1) 把 server.js 与 lib/*.js 打成单文件 bundle（Node SEA 只支持单入口）
//  2) 生成 sea-config.json（前端静态文件作为内嵌 assets）
//  3) 输出到 dist/，随后用 node --experimental-sea-config + postject 生成 exe
// 用法：node build/build-sea.js

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');

const MODULES = [
  'lib/version.js',
  'lib/update.js',
  'lib/util.js',
  'lib/tagging.js',
  'lib/netease.js',
  'lib/itunes.js',
  'lib/audius.js',
  'lib/ccmixter.js',
  'lib/library.js',
  'lib/lyrics.js',
  'lib/desktop-lyrics.js',
  'lib/playlist.js',
  'lib/playlist-store.js',
  'lib/drives.js',
  'lib/sync.js',
  'server.js',
];

const ASSETS = ['index.html', 'app.js', 'style.css', 'favicon.ico', 'icon-32.png', 'icon-512.png'];

function wrap(id, code) {
  return (
    '__mod(' + JSON.stringify(id) + ', function (module, exports, require, __dirname, __filename) {\n' +
    code +
    '\n});\n'
  );
}

const preamble = `
const __path = require('node:path');
const __defs = {};
const __cache = {};
function __mod(id, fn) { __defs[id] = fn; }
function __resolve(fromId, request) {
  if (!request.startsWith('.')) return request;
  const fromDir = __path.posix.dirname(fromId);
  let target = __path.posix.normalize(__path.posix.join(fromDir, request));
  if (!target.endsWith('.js')) target += '.js';
  return target;
}
function __load(id) {
  if (__cache[id]) return __cache[id].exports;
  const def = __defs[id];
  if (!def) return require(id);
  const mod = { exports: {} };
  __cache[id] = mod;
  const root = __path.dirname(process.execPath);
  const dir = id === 'server.js' ? root : __path.join(root, __path.dirname(id));
  const localRequire = (request) => __load(__resolve(id, request));
  def.call(mod.exports, mod, mod.exports, localRequire, dir, __path.join(root, id));
  return mod.exports;
}
`;

const bootstrap = "\n__load('server.js');\n";

function main() {
  fs.mkdirSync(DIST, { recursive: true });

  // 版本号只有 package.json 一个来源，exe 里没有 package.json，这里注入成常量给 lib/version.js 读
  // （容忍 BOM：用 Windows 工具改写 package.json 时经常带着它）
  const pkg = JSON.parse(
    fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8').replace(/^\uFEFF/, '')
  );

  let bundle = "'use strict';\n// 由 build/build-sea.js 自动生成，请勿手工修改\n";
  bundle += 'const __APP_VERSION = ' + JSON.stringify(String(pkg.version || '0.0.0')) + ';\n';
  bundle += preamble;
  MODULES.forEach((rel) => {
    const code = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    bundle += '\n' + wrap(rel, code);
  });
  bundle += bootstrap;

  const bundlePath = path.join(DIST, 'sea-bundle.js');
  fs.writeFileSync(bundlePath, bundle, 'utf8');

  const assets = {};
  ASSETS.forEach((name) => {
    assets[name] = 'public/' + name;
  });
  const seaConfig = {
    main: 'dist/sea-bundle.js',
    output: 'dist/sea-prep.blob',
    disableExperimentalSEAWarning: true,
    useSnapshot: false,
    useCodeCache: false,
    assets,
  };
  const configPath = path.join(DIST, 'sea-config.json');
  fs.writeFileSync(configPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  copyLaunchers();
  console.log('已生成：');
  console.log('  ' + bundlePath);
  console.log('  ' + configPath);
  console.log('  dist/启动 U盘歌库.vbs、停止 U盘歌库.vbs、使用说明.txt');
  console.log('下一步（在项目根目录执行）：');
  console.log('  node --experimental-sea-config dist/sea-config.json');
  console.log('  copy "' + process.execPath + '" "dist/U盘歌库.exe"');
  console.log('  npx postject "dist/U盘歌库.exe" NODE_SEA_BLOB dist/sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2');
}

// 绿色版启动器统一放在 portable/，构建时复制到 dist/（.vbs 需转成 UTF-16LE，中文提示才不乱码）
function copyLaunchers() {
  const src = path.join(ROOT, 'portable');
  if (!fs.existsSync(src)) return;
  fs.readdirSync(src).forEach((name) => {
    const from = path.join(src, name);
    const to = path.join(DIST, name);
    const lower = name.toLowerCase();
    if (lower.endsWith('.vbs') || lower.endsWith('.txt')) {
      const text = fs.readFileSync(from, 'utf8');
      fs.writeFileSync(to, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]));
    } else {
      fs.copyFileSync(from, to);
    }
  });
}

main();
