'use strict';

// 构建辅助：把 exe 的 PE 子系统从「控制台」改成「GUI」，
// 这样双击 exe 不会闪控制台窗口（日志已改为写入 data/exe.log）
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, '..', 'dist', 'U盘歌库.exe');
const buf = fs.readFileSync(target);

const peOffset = buf.readUInt32LE(0x3c);
if (buf.readUInt32LE(peOffset) !== 0x00004550) throw new Error('不是有效的 PE 文件：' + target);

const magic = buf.readUInt16LE(peOffset + 24);
const subsystemOffset = peOffset + 24 + (magic === 0x20b ? 0x44 : 0x48);
const current = buf.readUInt16LE(subsystemOffset);
buf.writeUInt16LE(2, subsystemOffset); // 2 = IMAGE_SUBSYSTEM_WINDOWS_GUI
fs.writeFileSync(target, buf);

console.log('已切换子系统：' + current + ' -> 2（GUI，双击不弹控制台）');
