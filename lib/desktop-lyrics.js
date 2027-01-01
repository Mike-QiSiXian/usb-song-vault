'use strict';

// 桌面歌词：在桌面上悬浮一个置顶的歌词小窗（网易云那种），可单行/双行、自定义配色、拖动位置、锁定后鼠标穿透。
//
// 为什么不用浏览器窗口：浏览器窗口既不能置顶也不能背景透明，做不出「浮在其它窗口之上」的效果。
// 这里用本机自带的 Windows PowerShell + WPF 起一个无边框透明窗口，不需要任何第三方依赖：
//   前端把「当前行 / 下一行」推给本服务 -> 这里的 /api/desktop-lyrics 接口 -> 悬浮窗每 300ms 拉一次
// 窗口进程随程序退出一起结束；程序重启后不会自动拉起（避免一开程序就冒出一个窗口）。

const fs = require('fs');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { ensureDir, readJson, writeJsonAtomic } = require('./util');

let sea = null;
try {
  sea = require('node:sea');
} catch (err) {
  sea = null;
}
const IS_SEA = !!(sea && typeof sea.isSea === 'function' && sea.isSea());
// 绿色版 exe 的资源目录是 exe 所在目录，源码运行是项目根目录
const ROOT = IS_SEA ? path.dirname(process.execPath) : path.join(__dirname, '..');
const DATA_DIR = path.join(ROOT, 'data');
const CONFIG_FILE = path.join(DATA_DIR, 'desktop-lyrics.json');
const SCRIPT_FILE = path.join(DATA_DIR, 'desktop-lyrics.ps1');
const PID_FILE = path.join(DATA_DIR, 'desktop-lyrics.pid');
const LOG_FILE = path.join(DATA_DIR, 'desktop-lyrics.log');

const DEFAULT_CONFIG = {
  // 是否正在显示（用户开关）
  enabled: false,
  // 显示行数：1 单行 / 2 双行（当前行 + 下一句）
  lines: 2,
  fontSize: 30,
  // 当前行 / 下一行 / 描边阴影 的颜色
  color: '#35e0b0',
  subColor: '#ffffff',
  outline: '#000000',
  // 锁定后窗口鼠标穿透，点得到下面的窗口，但也不能拖动
  locked: false,
  // 歌词排列：horizontal 横排 / vertical 竖排（每字一行，右往左两列）
  orientation: 'horizontal',
  width: 1000,
  // 拖动后的窗口位置（null = 首次出现在屏幕下方居中）
  x: null,
  y: null,
  // 页面窗口所在屏幕的工作区（多屏时靠它决定歌词出现在哪块屏幕上）
  screenLeft: null,
  screenTop: null,
  screenW: null,
  screenH: null,
};

let config = Object.assign({}, DEFAULT_CONFIG, sanitize(readJson(CONFIG_FILE, null)));
let lines = { current: '', next: '' };
let child = null;
let currentPort = 0;
let lastError = '';

function sanitize(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  if (raw.enabled !== undefined) out.enabled = !!raw.enabled;
  if (raw.lines !== undefined) out.lines = Number(raw.lines) === 1 ? 1 : 2;
  if (raw.fontSize !== undefined) out.fontSize = clamp(Number(raw.fontSize) || DEFAULT_CONFIG.fontSize, 12, 96);
  if (typeof raw.color === 'string') out.color = hex(raw.color, DEFAULT_CONFIG.color);
  if (typeof raw.subColor === 'string') out.subColor = hex(raw.subColor, DEFAULT_CONFIG.subColor);
  if (typeof raw.outline === 'string') out.outline = hex(raw.outline, DEFAULT_CONFIG.outline);
  if (raw.locked !== undefined) out.locked = !!raw.locked;
  if (typeof raw.orientation === 'string') {
    out.orientation = raw.orientation === 'vertical' ? 'vertical' : 'horizontal';
  }
  if (raw.width !== undefined) out.width = clamp(Number(raw.width) || DEFAULT_CONFIG.width, 320, 2400);
  if (raw.x !== undefined && raw.x !== null) out.x = finiteInt(raw.x);
  if (raw.y !== undefined && raw.y !== null) out.y = finiteInt(raw.y);
  for (const key of ['screenLeft', 'screenTop', 'screenW', 'screenH']) {
    if (raw[key] !== undefined && raw[key] !== null) out[key] = finiteInt(raw[key]);
  }
  return out;
}

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function finiteInt(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : null;
}

// 只接受 #rgb / #rrggbb，其它一律回落到默认色，避免把非法值塞进 PowerShell
function hex(value, fallback) {
  return /^#[0-9a-f]{3}([0-9a-f]{3})?$/i.test(String(value || '')) ? String(value) : fallback;
}

function saveConfig() {
  try {
    ensureDir(DATA_DIR);
    writeJsonAtomic(CONFIG_FILE, config);
  } catch (err) {
    /* 配置落盘失败不影响本次使用 */
  }
}

function snapshot() {
  return {
    config: Object.assign({}, config),
    lines: { current: lines.current, next: lines.next },
    // 播放状态给歌词窗上的播放/暂停按钮用（页面在 play/pause 时推过来）
    playing: !!lines.playing,
    running: !!child,
    error: lastError,
    supported: process.platform === 'win32',
    port: currentPort,
  };
}

function updateLines(payload) {
  const body = payload || {};
  lines = {
    current: String(body.current == null ? '' : body.current).slice(0, 300),
    next: String(body.next == null ? '' : body.next).slice(0, 300),
    playing: body.playing === undefined ? lines.playing : !!body.playing,
  };
  return { ok: true };
}

function updateConfig(patch, port) {
  if (port) currentPort = port;
  const next = Object.assign({}, config, sanitize(patch));
  config = next;
  saveConfig();
  // 关闭时不结束窗口进程：窗口自己隐藏待命，下次点开启才能瞬间出现（程序退出时统一清理）
  if (config.enabled && !child) start(currentPort);
  return snapshot();
}

// 预启动：程序起来后先把窗口建好但保持完全透明，点开关时只是把透明度打开，几乎不用等
// （PowerShell + WPF 冷启动要 2~3 秒，提前起来就省掉了这段）
function preload(port) {
  if (process.platform !== 'win32') return;
  if (port) currentPort = port;
  if (child || !currentPort) return;
  try {
    start(currentPort, true);
  } catch (err) {
    /* 预启动失败不影响正常开关，用户点开启时还会再试一次 */
  }
}

function start(port, silent) {
  if (port) currentPort = port;
  if (process.platform !== 'win32') {
    lastError = '桌面歌词目前只支持 Windows';
    config.enabled = false;
    saveConfig();
    throw new Error(lastError);
  }
  if (child) return snapshot();
  if (!currentPort) throw new Error('服务端口还没准备好，请稍后重试');
  // 程序上次可能是被强杀/任务管理器结束的，它开的窗口会留在桌面上；
  // 先按上次记下的进程号清掉，免得这次又开一个、屏幕上出现两个歌词窗
  killStale();
  // 锁定后窗口鼠标穿透，用户忘了在设置里解锁就会「拖不动、点不动、hover 也不出按钮」，
  // 只能靠关掉再打开；所以每次开窗都从「未锁定」开始，避免把自己锁在门外
  if (config.locked) {
    config.locked = false;
    saveConfig();
  }
  try {
    ensureDir(DATA_DIR);
    writeScript();
    const fd = fs.openSync(LOG_FILE, 'a');
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-STA',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        SCRIPT_FILE,
        '-Port',
        String(currentPort),
      ],
      { windowsHide: true, stdio: ['ignore', fd, fd] }
    );
    fs.closeSync(fd);
    child = proc;
    lastError = '';
    try {
      fs.writeFileSync(PID_FILE, String(proc.pid), 'utf8');
    } catch (err) {
      /* 记录失败不影响运行 */
    }
    proc.on('exit', (code) => {
      child = null;
      try {
        fs.rmSync(PID_FILE, { force: true });
      } catch (err) {
        /* 忽略 */
      }
      // 用户没主动关闭却退出了（例如 PowerShell 被拦）：把开关同步成关闭，免得界面显示着「已开启」
      if (config.enabled) {
        config.enabled = false;
        saveConfig();
        lastError = '桌面歌词窗口已退出' + (code ? '（代码 ' + code + '）' : '');
        console.log('桌面歌词窗口已退出：' + (code || 0));
      }
    });
    proc.on('error', (err) => {
      child = null;
      lastError = '启动桌面歌词失败：' + err.message;
      config.enabled = false;
      saveConfig();
      console.error(lastError);
    });
    if (!silent) console.log('已打开桌面歌词窗口（pid ' + proc.pid + '）');
  } catch (err) {
    config.enabled = false;
    saveConfig();
    lastError = '启动桌面歌词失败：' + err.message;
    throw err;
  }
  return snapshot();
}

function stop() {
  const proc = child;
  const pid = proc ? proc.pid : readPid();
  child = null;
  if (proc) {
    try {
      proc.kill();
    } catch (err) {
      /* 已退出 */
    }
  }
  // 窗口跑在 powershell 里，按进程树结束，避免留下一个空窗口
  if (pid) {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {});
    } catch (err) {
      /* 忽略 */
    }
  }
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch (err) {
    /* 忽略 */
  }
  return snapshot();
}

function readPid() {
  try {
    const pid = Number(fs.readFileSync(PID_FILE, 'utf8').trim());
    return Number.isFinite(pid) && pid > 0 ? pid : 0;
  } catch (err) {
    return 0;
  }
}

// 程序被强杀（任务管理器 / 杀毒）时子进程会留在桌面上：按上次记下的进程号清一遍，免得开两个歌词窗
function killStale() {
  const pid = readPid();
  if (!pid) return;
  let image = '';
  try {
    image = execFileSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8',
      windowsHide: true,
    });
  } catch (err) {
    image = '';
  }
  // 只认 powershell：万一进程号被别的程序复用了，不要误杀
  if (/powershell\.exe/i.test(image)) {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.on('error', () => {});
    } catch (err) {
      /* 忽略 */
    }
  }
  try {
    fs.rmSync(PID_FILE, { force: true });
  } catch (err) {
    /* 忽略 */
  }
}

// 上次程序退出时可能留下一个窗口进程：启动时先清掉，并且默认不自动打开
function initOnBoot() {
  killStale();
  if (config.enabled) {
    config.enabled = false;
    saveConfig();
  }
}

process.on('exit', () => {
  stop();
});

/* ------------------------------ PowerShell 窗口脚本 ------------------------------ */

// 生成 WPF 悬浮窗脚本：无边框 + 透明背景 + 置顶 + 可拖动 + 可鼠标穿透
// 每次启动都重写一遍，保证脚本与程序版本一致（老版本留下的脚本会被覆盖）
function writeScript() {
  fs.writeFileSync(SCRIPT_FILE, '\uFEFF' + SCRIPT, 'utf8');
}

const SCRIPT = String.raw`param([int]$Port = 5178)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type -AssemblyName PresentationCore
Add-Type -AssemblyName WindowsBase

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class UsvLyricWin {
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr hWnd, int nIndex);
  [DllImport("user32.dll")] public static extern int SetWindowLong(IntPtr hWnd, int nIndex, int dwNewLong);
}
'@

$Base = 'http://127.0.0.1:' + $Port

# 拉一次状态（300ms 一次，超时 1 秒；本机服务挂了就当失败）
function Get-State {
  try {
    $req = [System.Net.HttpWebRequest]::Create($Base + '/api/desktop-lyrics')
    $req.Timeout = 1000
    $req.ReadWriteTimeout = 1000
    $req.Proxy = $null
    $res = $req.GetResponse()
    $reader = New-Object System.IO.StreamReader($res.GetResponseStream(), [System.Text.Encoding]::UTF8)
    $text = $reader.ReadToEnd()
    $reader.Close()
    $res.Close()
    return $text | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Post-Json {
  param([string]$Path, [string]$Body)
  try {
    $req = [System.Net.HttpWebRequest]::Create($Base + $Path)
    $req.Method = 'POST'
    $req.ContentType = 'application/json; charset=utf-8'
    $req.Timeout = 1500
    $req.Proxy = $null
    $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
    $req.ContentLength = $bytes.Length
    $stream = $req.GetRequestStream()
    $stream.Write($bytes, 0, $bytes.Length)
    $stream.Close()
    $req.GetResponse().Close()
  } catch { }
}

function To-Brush {
  param([string]$Value, [string]$Fallback)
  try {
    $conv = New-Object System.Windows.Media.BrushConverter
    $brush = $conv.ConvertFromString($Value)
    if ($brush -ne $null) { return $brush }
  } catch { }
  $conv2 = New-Object System.Windows.Media.BrushConverter
  return $conv2.ConvertFromString($Fallback)
}

$Win = New-Object System.Windows.Window
$Win.WindowStyle = [System.Windows.WindowStyle]::None
$Win.AllowsTransparency = $true
$Win.Background = [System.Windows.Media.Brushes]::Transparent
$Win.Topmost = $true
$Win.ShowInTaskbar = $false
$Win.ResizeMode = [System.Windows.ResizeMode]::NoResize
$Win.Width = 1000
$Win.SizeToContent = [System.Windows.SizeToContent]::Height
# 一开始完全透明：等第一帧拿到配置、填好内容后再显示，避免闪一下空窗
# （关闭状态下也保持透明待命，所以「打开歌词」几乎没有等待）
$Win.Opacity = 0

$Panel = New-Object System.Windows.Controls.StackPanel
$Panel.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$Panel.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
$Panel.Margin = New-Object System.Windows.Thickness(24, 10, 24, 10)

$Main = New-Object System.Windows.Controls.TextBlock
$Main.TextAlignment = [System.Windows.TextAlignment]::Center
$Main.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
$Main.FontWeight = [System.Windows.FontWeights]::Bold
$Main.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
$Main.FontSize = 30
$Main.Foreground = [System.Windows.Media.Brushes]::White

$Sub = New-Object System.Windows.Controls.TextBlock
$Sub.TextAlignment = [System.Windows.TextAlignment]::Center
$Sub.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
$Sub.TextTrimming = [System.Windows.TextTrimming]::CharacterEllipsis
$Sub.FontSize = 22
$Sub.Margin = New-Object System.Windows.Thickness(0, 4, 0, 0)
$Sub.Foreground = [System.Windows.Media.Brushes]::White

# 阴影做出「描边」效果，深浅背景上都能看清
$MainEffect = New-Object System.Windows.Media.Effects.DropShadowEffect
$MainEffect.ShadowDepth = 0
$MainEffect.BlurRadius = 9
$MainEffect.Opacity = 0.95
$Main.Effect = $MainEffect
$SubEffect = New-Object System.Windows.Media.Effects.DropShadowEffect
$SubEffect.ShadowDepth = 0
$SubEffect.BlurRadius = 7
$SubEffect.Opacity = 0.85
$Sub.Effect = $SubEffect

$Panel.Children.Add($Main) | Out-Null
$Panel.Children.Add($Sub) | Out-Null

# 事件源是不是落在某个容器里（按钮、按钮排都要排除，否则会连带触发窗口拖动/双击锁定）
function Test-Inside {
  param($Source, $Ancestor)
  $node = $Source
  while ($node -ne $null) {
    if ($node -eq $Ancestor) { return $true }
    try { $node = [System.Windows.Media.VisualTreeHelper]::GetParent($node) } catch { return $false }
  }
  return $false
}

# 鼠标移到歌词上时，右上角浮出两个小圆钮：⚙ 改设置、× 直接关掉桌面歌词
function New-RoundButton {
  param([string]$Glyph, [string]$Tip, [string]$Font, [int]$Size = 22, [double]$FontSize = 13)
  $box = New-Object System.Windows.Controls.Border
  $box.Width = $Size
  $box.Height = $Size
  $box.CornerRadius = New-Object System.Windows.CornerRadius($Size / 2)
  $box.Background = To-Brush '#73000000' '#000000'
  $box.Cursor = [System.Windows.Input.Cursors]::Hand
  $box.ToolTip = $Tip
  $txt = New-Object System.Windows.Controls.TextBlock
  $txt.Text = $Glyph
  $txt.FontSize = $FontSize
  $txt.FontFamily = New-Object System.Windows.Media.FontFamily($Font)
  $txt.Foreground = [System.Windows.Media.Brushes]::White
  $txt.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
  $txt.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $box.Child = $txt
  # 注意：这里不要给「按下」事件设 Handled，否则同一个元素上后注册的按下处理器（齿轮）收不到事件；
  # 拖动窗口的处理里改成用 Test-Inside 判断点是否落在按钮上
  return $box
}

# 仿网易云桌面歌词：歌词在上，控制按钮排成一行、居中放在歌词下方
$PrevBox = New-RoundButton -Glyph '|◀' -Tip '上一首' -Font 'Microsoft YaHei' -Size 24 -FontSize 9
$PlayBox = New-RoundButton -Glyph '▶' -Tip '播放 / 暂停' -Font 'Microsoft YaHei' -Size 24 -FontSize 10
$NextBox = New-RoundButton -Glyph '▶|' -Tip '下一首' -Font 'Microsoft YaHei' -Size 24 -FontSize 9
# 竖排：WPF 没有 writing-mode，用「每个字后面加换行」模拟；太长就截断，别让窗口高过屏幕
function Format-Text {
  param([string]$Text, [bool]$Vertical)
  if (-not $Vertical) { return $Text }
  $plain = ($Text -replace '\s', '')
  if ($plain.Length -eq 0) { return '' }
  if ($plain.Length -gt 20) { $plain = $plain.Substring(0, 20) }
  return (($plain.ToCharArray()) -join [Environment]::NewLine)
}

$GearBox = New-RoundButton -Glyph '⚙' -Tip '桌面歌词设置' -Font 'Segoe UI Symbol' -Size 22 -FontSize 12
$CloseBox = New-RoundButton -Glyph '×' -Tip '关闭桌面歌词' -Font 'Microsoft YaHei' -Size 22 -FontSize 15
$PlayBox.Child.FontWeight = [System.Windows.FontWeights]::Bold
$PrevBox.Child.FontWeight = [System.Windows.FontWeights]::Bold
$NextBox.Child.FontWeight = [System.Windows.FontWeights]::Bold
$CloseBox.Child.FontWeight = [System.Windows.FontWeights]::Bold
$CloseBox.Child.Margin = New-Object System.Windows.Thickness(0, -2, 0, 0)
$PrevBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
$PlayBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
$NextBox.Margin = New-Object System.Windows.Thickness(0, 0, 18, 0)
$GearBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)

$Ctrl = New-Object System.Windows.Controls.StackPanel
$Ctrl.Orientation = [System.Windows.Controls.Orientation]::Horizontal
$Ctrl.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$Ctrl.Margin = New-Object System.Windows.Thickness(0, 6, 0, 0)
# 默认完全隐藏：鼠标移到歌词上、或者拖动过后才浮出来，平时不挡歌词
$Ctrl.Opacity = 0
$Ctrl.Children.Add($PrevBox) | Out-Null
$Ctrl.Children.Add($PlayBox) | Out-Null
$Ctrl.Children.Add($NextBox) | Out-Null
$Ctrl.Children.Add($GearBox) | Out-Null
$Ctrl.Children.Add($CloseBox) | Out-Null

# ---------------- 齿轮的快捷菜单 ----------------
# 配色预设：点一下换一套（当前行 / 下一句 / 描边）
$Palettes = @(
  @{ name = '青绿'; color = '#35e0b0'; sub = '#ffffff'; outline = '#000000' },
  @{ name = '暖橙'; color = '#ffb03a'; sub = '#fff0d8'; outline = '#231400' },
  @{ name = '樱花'; color = '#ff8fb1'; sub = '#ffffff'; outline = '#2b0a15' },
  @{ name = '天蓝'; color = '#6cc6ff'; sub = '#e8f6ff'; outline = '#00182a' },
  @{ name = '纯白'; color = '#ffffff'; sub = '#d6d6d6'; outline = '#000000' },
  @{ name = '荧光黄'; color = '#ffe066'; sub = '#fff6c9'; outline = '#1f1900' }
)

# 菜单项左侧的文案块（行数 / 排列方式写的是「点下去会变成什么」，由定时器按当前状态刷新）
$MenuLabel = @{ lines = $null; orientation = $null }
# 子菜单箭头 / 配色项右侧的对勾
$MenuArrow = @{}
$SwatchMark = @{}

function New-MenuItem {
  param([string]$Icon, [string]$Text, [string]$Key, [string]$Arrow = '')
  $row = New-Object System.Windows.Controls.Border
  $row.Background = [System.Windows.Media.Brushes]::Transparent
  $row.CornerRadius = New-Object System.Windows.CornerRadius(6)
  $row.Padding = New-Object System.Windows.Thickness(8, 5, 8, 5)
  $row.Cursor = [System.Windows.Input.Cursors]::Hand
  $row.Tag = $Key

  $grid = New-Object System.Windows.Controls.Grid
  $left = New-Object System.Windows.Controls.StackPanel
  $left.Orientation = [System.Windows.Controls.Orientation]::Horizontal

  $ic = New-Object System.Windows.Controls.TextBlock
  $ic.Text = $Icon
  $ic.Width = 18
  $ic.FontSize = 13
  $ic.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe UI Symbol')
  $ic.Foreground = [System.Windows.Media.Brushes]::White
  $ic.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $left.Children.Add($ic) | Out-Null

  $lbl = New-Object System.Windows.Controls.TextBlock
  $lbl.Text = $Text
  $lbl.FontSize = 12
  $lbl.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
  $lbl.Foreground = [System.Windows.Media.Brushes]::White
  $lbl.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $lbl.Margin = New-Object System.Windows.Thickness(8, 0, 22, 0)
  $left.Children.Add($lbl) | Out-Null
  $grid.Children.Add($left) | Out-Null
  $MenuLabel[$Key] = $lbl

  if ($Arrow -ne '') {
    $ar = New-Object System.Windows.Controls.TextBlock
    $ar.Text = $Arrow
    $ar.FontSize = 11
    $ar.FontFamily = New-Object System.Windows.Media.FontFamily('Segoe UI Symbol')
    $ar.Foreground = To-Brush '#9fb0c8' '#9fb0c8'
    $ar.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
    $ar.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
    $grid.Children.Add($ar) | Out-Null
    $MenuArrow[$Key] = $ar
  }

  $row.Child = $grid
  $row.Add_MouseEnter({ param($s, $e) $s.Background = To-Brush '#26ffffff' '#ffffff' })
  $row.Add_MouseLeave({ param($s, $e) $s.Background = [System.Windows.Media.Brushes]::Transparent })
  $row.Add_MouseLeftButtonUp({
    param($s, $e)
    $e.Handled = $true
    # 配色是子菜单：点一下展开 / 收起配色列表，菜单本身不关
    if ($s.Tag -eq 'palette') {
      if ($PaletteBox.Visibility -eq [System.Windows.Visibility]::Visible) {
        $PaletteBox.Visibility = [System.Windows.Visibility]::Collapsed
        $MenuArrow['palette'].Text = '▸'
      } else {
        $PaletteBox.Visibility = [System.Windows.Visibility]::Visible
        $MenuArrow['palette'].Text = '▾'
      }
      return
    }
    Invoke-MenuItem $s.Tag
  })
  return $row
}

# 配色子菜单里的一行：左边一个色块 + 名称，右边给当前配色打勾
function New-Swatch {
  param([string]$Name, [string]$Color)
  $row = New-Object System.Windows.Controls.Border
  $row.Background = [System.Windows.Media.Brushes]::Transparent
  $row.CornerRadius = New-Object System.Windows.CornerRadius(6)
  $row.Padding = New-Object System.Windows.Thickness(26, 4, 8, 4)
  $row.Cursor = [System.Windows.Input.Cursors]::Hand
  $row.Tag = 'swatch:' + $Name

  $grid = New-Object System.Windows.Controls.Grid
  $left = New-Object System.Windows.Controls.StackPanel
  $left.Orientation = [System.Windows.Controls.Orientation]::Horizontal

  $chip = New-Object System.Windows.Controls.Border
  $chip.Width = 11
  $chip.Height = 11
  $chip.CornerRadius = New-Object System.Windows.CornerRadius(6)
  $chip.Background = To-Brush $Color '#ffffff'
  $chip.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $chip.Margin = New-Object System.Windows.Thickness(0, 0, 8, 0)
  $left.Children.Add($chip) | Out-Null

  $lbl = New-Object System.Windows.Controls.TextBlock
  $lbl.Text = $Name
  $lbl.FontSize = 12
  $lbl.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
  $lbl.Foreground = [System.Windows.Media.Brushes]::White
  $lbl.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $left.Children.Add($lbl) | Out-Null
  $grid.Children.Add($left) | Out-Null

  $mark = New-Object System.Windows.Controls.TextBlock
  $mark.FontSize = 12
  $mark.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
  $mark.Foreground = To-Brush '#7fe0b8' '#7fe0b8'
  $mark.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Right
  $mark.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
  $grid.Children.Add($mark) | Out-Null
  $SwatchMark[$Name] = $mark

  $row.Child = $grid
  $row.Add_MouseEnter({ param($s, $e) $s.Background = To-Brush '#26ffffff' '#ffffff' })
  $row.Add_MouseLeave({ param($s, $e) $s.Background = [System.Windows.Media.Brushes]::Transparent })
  $row.Add_MouseLeftButtonUp({ param($s, $e) $e.Handled = $true; Invoke-MenuItem $s.Tag })
  return $row
}

# 点菜单项：直接把配置改掉（服务端存盘，窗口 300ms 后自己刷新）
function Invoke-MenuItem {
  param([string]$Key)
  $Popup.IsOpen = $false
  $st = Get-State
  if ($st -eq $null) { return }
  $cfg2 = $st.config
  if ($Key -eq 'lines') {
    $n = 2
    if ([int]$cfg2.lines -eq 2) { $n = 1 }
    try { Post-Json -Path '/api/desktop-lyrics/config' -Body ('{"lines":' + $n + '}') } catch { }
  } elseif ($Key -eq 'orientation') {
    $o = 'vertical'
    if ($cfg2.orientation -eq 'vertical') { $o = 'horizontal' }
    try { Post-Json -Path '/api/desktop-lyrics/config' -Body ('{"orientation":"' + $o + '"}') } catch { }
  } elseif ($Key -like 'swatch:*') {
    $name = $Key.Substring(7)
    foreach ($p in $Palettes) {
      if ($p.name -eq $name) {
        $body = '{"color":"' + $p.color + '","subColor":"' + $p.sub + '","outline":"' + $p.outline + '"}'
        try { Post-Json -Path '/api/desktop-lyrics/config' -Body $body } catch { }
        break
      }
    }
  } elseif ($Key -eq 'more') {
    try { Post-Json -Path '/api/desktop-lyrics/action' -Body '{"action":"settings"}' } catch { }
  }
}

$MenuStack = New-Object System.Windows.Controls.StackPanel
$MenuStack.Orientation = [System.Windows.Controls.Orientation]::Vertical
$MenuStack.Children.Add((New-MenuItem -Icon '☰' -Text '切换单行模式' -Key 'lines')) | Out-Null
$MenuStack.Children.Add((New-MenuItem -Icon '↕' -Text '切换竖排歌词' -Key 'orientation')) | Out-Null
$MenuStack.Children.Add((New-MenuItem -Icon '◑' -Text '配色方案' -Key 'palette' -Arrow '▸')) | Out-Null

# 配色的子菜单：直接列出每一套，点哪个用哪个，不用一个个试
$PaletteBox = New-Object System.Windows.Controls.StackPanel
$PaletteBox.Orientation = [System.Windows.Controls.Orientation]::Vertical
$PaletteBox.Margin = New-Object System.Windows.Thickness(0, 2, 0, 2)
$PaletteBox.Visibility = [System.Windows.Visibility]::Collapsed
foreach ($p in $Palettes) {
  $PaletteBox.Children.Add((New-Swatch -Name $p.name -Color $p.color)) | Out-Null
}
$MenuStack.Children.Add($PaletteBox) | Out-Null

$MenuSep = New-Object System.Windows.Controls.Border
$MenuSep.Height = 1
$MenuSep.Background = To-Brush '#29ffffff' '#ffffff'
$MenuSep.Margin = New-Object System.Windows.Thickness(8, 4, 8, 4)
$MenuStack.Children.Add($MenuSep) | Out-Null
$MenuStack.Children.Add((New-MenuItem -Icon '⚙' -Text '更多设置…' -Key 'more')) | Out-Null

$MenuBorder = New-Object System.Windows.Controls.Border
$MenuBorder.Background = To-Brush '#1b1f26' '#1b1f26'
$MenuBorder.CornerRadius = New-Object System.Windows.CornerRadius(10)
$MenuBorder.BorderBrush = To-Brush '#33ffffff' '#ffffff'
$MenuBorder.BorderThickness = New-Object System.Windows.Thickness(1)
$MenuBorder.Padding = New-Object System.Windows.Thickness(4)
$MenuBorder.MinWidth = 196
$MenuBorder.Child = $MenuStack

$Popup = New-Object System.Windows.Controls.Primitives.Popup
$Popup.Child = $MenuBorder
$Popup.PlacementTarget = $GearBox
$Popup.Placement = [System.Windows.Controls.Primitives.PlacementMode]::Top
$Popup.AllowsTransparency = $true
# StaysOpen=false：点菜单外面（包括别的程序）由 WPF 自己关掉，不用我们自己判断
$Popup.StaysOpen = $false
$Popup.PopupAnimation = [System.Windows.Controls.Primitives.PopupAnimation]::Fade
# 每次打开菜单都从收起状态开始（配色列表不要记住上次的展开状态，菜单高度才稳定）
$Popup.Add_Opened({
  $PaletteBox.Visibility = [System.Windows.Visibility]::Collapsed
  if ($MenuArrow['palette'] -ne $null) { $MenuArrow['palette'].Text = '▸' }
})
$Script:MenuClosedAt = [DateTime]::MinValue
$Popup.Add_Closed({
  $Script:MenuClosedAt = [DateTime]::Now
  if (-not $Win.IsMouseOver) { $Ctrl.Opacity = 0; $Bg.Background = $BgOff }
})

$Stage = New-Object System.Windows.Controls.StackPanel
$Stage.Orientation = [System.Windows.Controls.Orientation]::Vertical
$Stage.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
# 透明窗口是按像素透明度判断「鼠标在不在这」的：只有文字笔画/圆钮有像素，字缝、按钮之间和歌词与按钮之间
# 的缝隙都是全透明，鼠标一进去就当成离开了窗口（按钮排会瞬间消失，也点不中）。
# 给整块（歌词 + 按钮排）加一层肉眼看不出来的底（alpha=1），整片区域都能接住鼠标。
$Stage.Background = To-Brush '#01000000' '#000000'

# 淡淡的底色：平时透明，鼠标移到歌词上 / 拖动时才浮出来，给歌词一个视觉范围
# 注意只动背景色的透明度，不能用 Opacity —— 那是整块（含歌词文字）一起透明，歌词就看不见了
$BgOn = To-Brush '#33000000' '#000000'
$BgOff = To-Brush '#00000000' '#000000'
$Bg = New-Object System.Windows.Controls.Border
$Bg.CornerRadius = New-Object System.Windows.CornerRadius(16)
$Bg.Background = $BgOff
$Bg.Padding = New-Object System.Windows.Thickness(12, 6, 12, 8)
$Stage.Children.Add($Panel) | Out-Null
$Stage.Children.Add($Ctrl) | Out-Null

# 锁定后窗口鼠标穿透，用户会「点不动、拖不动、hover 也不出按钮」；锁定时给一句提示，告诉去哪儿解开
$Hint = New-Object System.Windows.Controls.TextBlock
$Hint.Text = '已锁定（鼠标穿透）：到设置里取消「锁定」即可恢复拖动'
$Hint.FontFamily = New-Object System.Windows.Media.FontFamily('Microsoft YaHei')
$Hint.FontSize = 12
$Hint.Foreground = To-Brush '#a8b3c4' '#a8b3c4'
$Hint.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
$Hint.Margin = New-Object System.Windows.Thickness(0, 6, 0, 0)
$Hint.Visibility = [System.Windows.Visibility]::Collapsed
$Stage.Children.Add($Hint) | Out-Null

$Root = New-Object System.Windows.Controls.Grid
# 歌词装在淡底色那一层里：横排铺满整条、竖排刚好包住内容
$Bg.Child = $Stage
$Root.Children.Add($Bg) | Out-Null
$Win.Content = $Root

# 播放控制：动作推给页面去执行（音频在页面里）
$PrevBox.Add_MouseLeftButtonUp({
  param($s, $e)
  $e.Handled = $true
  try { Post-Json -Path '/api/desktop-lyrics/action' -Body '{"action":"prev"}' } catch { }
})
$PlayBox.Add_MouseLeftButtonUp({
  param($s, $e)
  $e.Handled = $true
  try { Post-Json -Path '/api/desktop-lyrics/action' -Body '{"action":"toggle"}' } catch { }
})
$NextBox.Add_MouseLeftButtonUp({
  param($s, $e)
  $e.Handled = $true
  try { Post-Json -Path '/api/desktop-lyrics/action' -Body '{"action":"next"}' } catch { }
})

# 齿轮：弹出快捷菜单（行数 / 排列 / 对齐 / 配色），「更多设置…」再打开设置窗口
$GearBox.Add_MouseLeftButtonUp({
  param($s, $e)
  $e.Handled = $true
  # 菜单开着时点齿轮，WPF 会先把菜单当成「点外面」关掉，这里再用时间差避免又立刻弹出来
  if (([DateTime]::Now - $Script:MenuClosedAt).TotalMilliseconds -lt 300) { return }
  $Popup.IsOpen = $true
})

$CloseBox.Add_MouseLeftButtonUp({
  param($s, $e)
  $e.Handled = $true
  try {
    Post-Json -Path '/api/desktop-lyrics/config' -Body '{"enabled":false}'
  } catch { }
  try { $Win.Close() } catch { }
})
# 鼠标在歌词上时浮出按钮排；移开就收起来（点一下、拖一下同样会让它出现）
$Win.Add_MouseEnter({ $Ctrl.Opacity = 1; $Bg.Background = $BgOn })
$Win.Add_MouseLeave({ if (-not $Popup.IsOpen) { $Ctrl.Opacity = 0; $Bg.Background = $BgOff } })

# 首次出现的默认位置：屏幕下方居中
$Area = [System.Windows.SystemParameters]::WorkArea
$Win.Left = $Area.Left + [Math]::Max(0, ($Area.Width - $Win.Width) / 2)
$Win.Top = $Area.Top + [Math]::Max(0, $Area.Height - 220)

$Script:Hwnd = [IntPtr]::Zero
$Script:LockedApplied = $null
$Script:PosApplied = $false
$Script:UseDefaultPos = $false
$Script:Fails = 0
$Script:LastLocked = $false
$Script:HintUntil = [DateTime]::MinValue
$Script:LayoutMode = ''
$Script:Shown = $null

$Win.Add_SourceInitialized({
  $helper = New-Object System.Windows.Interop.WindowInteropHelper($Win)
  $Script:Hwnd = $helper.Handle
})

# 拖动移动位置；松手后把坐标存到配置里，下次还出现在这里
$Win.Add_MouseLeftButtonDown({
  param($s, $e)
  # 点别处先收起快捷菜单；点在按钮排/菜单上时既不收按钮也不拖动窗口
  if ($Popup.IsOpen) { $Popup.IsOpen = $false }
  if (Test-Inside $e.OriginalSource $Ctrl) { return }
  try {
    # 拖动时把淡底色和按钮一起亮着，拖出窗口范围也不会闪掉
    $Bg.Background = $BgOn
    $Ctrl.Opacity = 1
    # 用户自己拖过位置，就不再自动回缺省位置
    $Script:UseDefaultPos = $false
    $Win.DragMove()
    # 按「歌词+按钮那一块」的实际位置判断边界，而不是整窗：
    # 竖排时窗口仍有 1000 宽、内容只占中间一小条，按窗口算就会觉得有堵无形的墙，贴不到屏幕边
    $c = $Win.PointFromScreen($Stage.PointToScreen([System.Windows.Point]::new(0, 0)))
    $cLeft = $Win.Left + $c.X
    $cTop = $Win.Top + $c.Y
    $cRight = $cLeft + $Stage.ActualWidth
    $cBottom = $cTop + $Stage.ActualHeight
    $dx = 0
    $dy = 0
    # 至少留 80 像素横、60 像素竖在工作区里，别拖丢
    if ($cRight -lt $Area.Left + 80) { $dx = ($Area.Left + 80) - $cRight }
    if ($cLeft -gt $Area.Right - 80) { $dx = ($Area.Right - 80) - $cLeft }
    if ($cBottom -lt $Area.Top + 60) { $dy = ($Area.Top + 60) - $cBottom }
    if ($cTop -gt $Area.Bottom - 60) { $dy = ($Area.Bottom - 60) - $cTop }
    if ([Math]::Abs($dx) -gt 0.5) { $Win.Left = $Win.Left + $dx }
    if ([Math]::Abs($dy) -gt 0.5) { $Win.Top = $Win.Top + $dy }
    $body = '{"x":' + [int]$Win.Left + ',"y":' + [int]$Win.Top + '}'
    Post-Json -Path '/api/desktop-lyrics/config' -Body $body
    $Script:PosApplied = $true
  } catch { }
})

# 双击切换锁定（鼠标穿透）
$Win.Add_MouseDoubleClick({
  param($s, $e)
  if (Test-Inside $e.OriginalSource $Ctrl) { return }
  try {
    $state = Get-State
    if ($state -ne $null) {
      $next = -not [bool]$state.config.locked
      $body = '{"locked":' + $next.ToString().ToLower() + '}'
      Post-Json -Path '/api/desktop-lyrics/config' -Body $body
    }
  } catch { }
})

# 没有歌词时的占位文案：让用户确认窗口真的出来了，也能在这个状态拖动它
$Placeholder = '桌面歌词已就绪，播放歌曲后显示歌词'

$Timer = New-Object System.Windows.Threading.DispatcherTimer
$Timer.Interval = [TimeSpan]::FromMilliseconds(300)
# 每帧要做的事（首帧在 ContentRendered 里手动调一次，之后由定时器驱动）
$Tick = {
  $state = Get-State
  if ($state -eq $null) {
    # 服务已经退出（程序被强杀 / 停止脚本结束掉）：连续拿不到状态就自己关掉，别在桌面上留一个孤儿窗口
    # 阈值压到 8 次：服务一停，两三秒内桌面歌词就该跟着消失
    $Script:Fails = $Script:Fails + 1
    if ($Script:Fails -gt 8) { $Win.Close() }
    return
  }
  $Script:Fails = 0
  $cfg = $state.config

  # 开 / 关：关掉时窗口只是变透明待命，进程还在，所以再开是瞬间的
  $wantShow = [bool]$cfg.enabled
  if ($wantShow -ne $Script:Shown) {
    $Script:Shown = $wantShow
    if ($wantShow) {
      $Win.Opacity = 1
    } else {
      $Win.Opacity = 0
      $Popup.IsOpen = $false
    }
  }

  # 默认位置：页面所在那块屏幕的水平居中、离屏幕底部 1/8 屏高处
  # （多屏时页面会把当前屏幕的工作区传过来；没传就用主屏）
  $scrL = $Area.Left
  $scrT = $Area.Top
  $scrW = $Area.Width
  $scrH = $Area.Height
  if ($cfg.screenW -ne $null -and [double]$cfg.screenW -gt 200 -and $cfg.screenH -ne $null -and [double]$cfg.screenH -gt 200) {
    $scrL = [double]$cfg.screenLeft
    $scrT = [double]$cfg.screenTop
    $scrW = [double]$cfg.screenW
    $scrH = [double]$cfg.screenH
  }
  if (-not $Script:PosApplied) {
    $wCfg = [double]$cfg.width
    $hCfg = $Win.ActualHeight
    if ($hCfg -le 0) { $hCfg = 200 }
    $defLeft = $scrL + [Math]::Max(0, ($scrW - $wCfg) / 2)
    $defTop = [Math]::Max($scrT, $scrT + $scrH - $hCfg - ($scrH / 8))
    $saved = ($cfg.x -ne $null -and $cfg.y -ne $null -and [double]$cfg.y -ge ($scrT + $scrH * 0.5))
    if ($saved) {
      $nx = [Math]::Max($scrL - $wCfg + 120, [Math]::Min([double]$cfg.x, $scrL + $scrW - 120))
      $ny = [Math]::Max($scrT, [Math]::Min([double]$cfg.y, $scrT + $scrH - 60))
      $Script:UseDefaultPos = $false
    } else {
      $nx = $defLeft
      $ny = $defTop
      # 用的是默认位置：之后窗口高度一变（单/双行、竖排）就按新高度重新贴合，别悬在半空
      $Script:UseDefaultPos = $true
    }
    $Win.Left = $nx
    $Win.Top = $ny
    if ($nx -ne [double]$cfg.x -or $ny -ne [double]$cfg.y) {
      Post-Json -Path '/api/desktop-lyrics/config' -Body ('{"x":' + [int]$nx + ',"y":' + [int]$ny + '}')
    }
    $Script:PosApplied = $true
  }

  # 默认位置是一路跟到底部的：窗口高度一变（单双行、横竖排）就按新高度重新贴合，
  # 保证「水平居中、离屏幕底部 1/8 屏高」始终成立；用户自己拖过之后就不再自动挪
  if ($Script:UseDefaultPos) {
    $wantLeft = $scrL + [Math]::Max(0, ($scrW - $Win.Width) / 2)
    $wantTop = [Math]::Max($scrT, $scrT + $scrH - $Win.ActualHeight - ($scrH / 8))
    if ([Math]::Abs($Win.Left - $wantLeft) -gt 1 -or [Math]::Abs($Win.Top - $wantTop) -gt 1) {
      $Win.Left = $wantLeft
      $Win.Top = $wantTop
      try {
        Post-Json -Path '/api/desktop-lyrics/config' -Body ('{"x":' + [int]$wantLeft + ',"y":' + [int]$wantTop + '}')
      } catch { }
    }
  }

  # 宽度按配置来，但不超过工作区
  $wantWidth = [double]$cfg.width
  if ($wantWidth -gt $Area.Width) { $wantWidth = $Area.Width }
  if ([Math]::Abs($Win.Width - $wantWidth) -gt 1) { $Win.Width = $wantWidth }
  # 歌词文字必须限制在窗口内：长句不限制会把整块内容撑宽，按钮排就跟着跑偏、不再居中在窗口中间
  $innerW = [Math]::Max(120, $wantWidth - 48)
  if ([Math]::Abs($Main.MaxWidth - $innerW) -gt 1) { $Main.MaxWidth = $innerW }
  if ([Math]::Abs($Sub.MaxWidth - $innerW) -gt 1) { $Sub.MaxWidth = $innerW }

  $curText = ''
  $nextText = ''
  if ($state.lines -ne $null) {
    $curText = [string]$state.lines.current
    $nextText = [string]$state.lines.next
  }
  $vertical = ($cfg.orientation -eq 'vertical')

  # 横排 / 竖排：竖排时歌词变成左右两列（右往左，当前行在右），按钮也跟着竖着排在歌词右侧
  # 用自己记的模式判断（而不是读控件当前值），这样窗口一开就是竖排时也能正确应用一次
  $mode = 'h'
  if ($vertical) { $mode = 'v' }
  $prevMode = [string]$Script:LayoutMode
  if ($prevMode -ne $mode) {
    $Script:LayoutMode = $mode
    if ($mode -eq 'h' -and $prevMode -eq 'v') {
      # 切回横排就回到缺省位置（水平居中、离底部 1/8 屏高），别停在竖排时的高度上
      $Win.SizeToContent = [System.Windows.SizeToContent]::Height
      $Win.Height = [double]::NaN
      $Script:UseDefaultPos = $true
    }
    if ($vertical) {
      $Stage.Orientation = [System.Windows.Controls.Orientation]::Horizontal
      $Stage.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
      $Bg.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
      $Panel.Orientation = [System.Windows.Controls.Orientation]::Horizontal
      $Panel.FlowDirection = [System.Windows.FlowDirection]::RightToLeft
      $Panel.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Left
      $Sub.Margin = New-Object System.Windows.Thickness(12, 0, 0, 0)
      $Ctrl.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $Ctrl.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Left
      $Ctrl.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $Ctrl.Margin = New-Object System.Windows.Thickness(16, 0, 0, 0)
      $PrevBox.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
      $PlayBox.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
      $NextBox.Margin = New-Object System.Windows.Thickness(0, 0, 0, 16)
      $GearBox.Margin = New-Object System.Windows.Thickness(0, 0, 0, 6)
    } else {
      $Stage.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $Stage.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
      $Bg.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Stretch
      $Panel.Orientation = [System.Windows.Controls.Orientation]::Vertical
      $Panel.FlowDirection = [System.Windows.FlowDirection]::LeftToRight
      # 歌词 + 按钮都要回到中间（竖排时面板被推到左边、按钮贴右侧，不复位就会「一左一右」）
      $Panel.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
      $Sub.Margin = New-Object System.Windows.Thickness(0, 4, 0, 0)
      $Ctrl.Orientation = [System.Windows.Controls.Orientation]::Horizontal
      $Ctrl.HorizontalAlignment = [System.Windows.HorizontalAlignment]::Center
      $Ctrl.VerticalAlignment = [System.Windows.VerticalAlignment]::Center
      $Ctrl.Margin = New-Object System.Windows.Thickness(0, 6, 0, 0)
      $PrevBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
      $PlayBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
      $NextBox.Margin = New-Object System.Windows.Thickness(0, 0, 18, 0)
      $GearBox.Margin = New-Object System.Windows.Thickness(0, 0, 6, 0)
    }
  }

  $showCur = Format-Text -Text $curText -Vertical $vertical
  $showNext = Format-Text -Text $nextText -Vertical $vertical

  # 竖排时给歌词那两列一个固定宽度、并把窗口高度也定死：
  # 不同汉字宽窄不同、每句字数也不同，尺寸跟着变的话，紧跟歌词的按钮列就会左右/上下跳
  if ($vertical) {
    $colW = [double]$cfg.fontSize * 2 + 32
    if ([Math]::Abs($Panel.Width - $colW) -gt 1) { $Panel.Width = $colW }
    if ($Win.SizeToContent -ne [System.Windows.SizeToContent]::Manual) {
      $Win.SizeToContent = [System.Windows.SizeToContent]::Manual
    }
    $wantH = [Math]::Min($Area.Height - 60, [Math]::Max(360, [double]$cfg.fontSize * 20))
    if ([Math]::Abs($Win.Height - $wantH) -gt 1) { $Win.Height = $wantH }
  } else {
    if (-not [double]::IsNaN($Panel.Width)) { $Panel.Width = [double]::NaN }
    if ($Win.SizeToContent -ne [System.Windows.SizeToContent]::Height) {
      $Win.SizeToContent = [System.Windows.SizeToContent]::Height
      $Win.Height = [double]::NaN
    }
  }

  # 没有歌词时显示一句占位，既说明「已就绪」，也让用户能看到窗口并拖动它
  if ($curText.Length -eq 0 -and $nextText.Length -eq 0) {
    if ($Main.Text -ne $Placeholder) { $Main.Text = $Placeholder }
    $Main.Opacity = 0.45
  } else {
    if ($Main.Text -ne $showCur) { $Main.Text = $showCur }
    $Main.Opacity = 1
  }
  if ($Sub.Text -ne $showNext) { $Sub.Text = $showNext }

  # 快捷菜单的文案：直接写「点下去会变成什么」，比如现在是单行就显示「切换双行模式」
  $wantLines = '切换单行模式'
  if ([int]$cfg.lines -eq 1) { $wantLines = '切换双行模式' }
  if ($MenuLabel['lines'] -ne $null -and $MenuLabel['lines'].Text -ne $wantLines) { $MenuLabel['lines'].Text = $wantLines }

  $wantOrient = '切换竖排歌词'
  if ($vertical) { $wantOrient = '切换横排歌词' }
  if ($MenuLabel['orientation'] -ne $null -and $MenuLabel['orientation'].Text -ne $wantOrient) { $MenuLabel['orientation'].Text = $wantOrient }

  # 配色子菜单：给当前正在用的那一套打勾
  foreach ($p in $Palettes) {
    $mark = $SwatchMark[$p.name]
    if ($mark -ne $null) {
      $wantMark = ''
      if ($p.color -eq [string]$cfg.color) { $wantMark = '✓' }
      if ($mark.Text -ne $wantMark) { $mark.Text = $wantMark }
    }
  }

  # 播放中显示暂停图标，暂停时显示播放图标
  $wantGlyph = '▶'
  if ($state.playing -ne $null -and [bool]$state.playing) { $wantGlyph = '||' }
  if ($PlayBox.Child.Text -ne $wantGlyph) { $PlayBox.Child.Text = $wantGlyph }

  if ([int]$cfg.lines -ge 2 -and $nextText.Length -gt 0) {
    $Sub.Visibility = [System.Windows.Visibility]::Visible
  } else {
    $Sub.Visibility = [System.Windows.Visibility]::Collapsed
  }

  $Main.FontSize = [double]$cfg.fontSize
  $Sub.FontSize = [double]$cfg.fontSize * 0.72
  $Main.Foreground = To-Brush $cfg.color '#35e0b0'
  $Sub.Foreground = To-Brush $cfg.subColor '#ffffff'
  try {
    $MainEffect.Color = (To-Brush $cfg.outline '#000000').Color
    $SubEffect.Color = (To-Brush $cfg.outline '#000000').Color
  } catch { }

  # 竖排时窗口会明显变高：超出屏幕下沿就往上顶，别让歌词和按钮跑到屏幕外
  $winH = $Win.ActualHeight
  if (-not [double]::IsNaN($winH) -and $winH -gt 0 -and $Win.Top + $winH -gt $Area.Bottom) {
    if ([System.Windows.Input.Mouse]::LeftButton -ne [System.Windows.Input.MouseButtonState]::Pressed) {
      $Win.Top = [Math]::Max($Area.Top, $Area.Bottom - $winH)
    }
  }

  # 锁定：给窗口加 WS_EX_TRANSPARENT，点击穿透到下面的窗口
  if ($Script:Hwnd -ne [IntPtr]::Zero -and $Script:LockedApplied -ne [bool]$cfg.locked) {
    $style = [UsvLyricWin]::GetWindowLong($Script:Hwnd, -20)
    if ([bool]$cfg.locked) {
      $style = $style -bor 0x20
    } else {
      $style = $style -band (-bnot 0x20)
    }
    [UsvLyricWin]::SetWindowLong($Script:Hwnd, -20, $style) | Out-Null
    $Script:LockedApplied = [bool]$cfg.locked
  }

  # 刚锁定时提示几秒，免得用户以为「卡死了」
  if ([bool]$cfg.locked -ne $Script:LastLocked) {
    $Script:LastLocked = [bool]$cfg.locked
    if ($Script:LastLocked) {
      $Hint.Visibility = [System.Windows.Visibility]::Visible
      $Script:HintUntil = [DateTime]::Now.AddSeconds(6)
    } else {
      $Hint.Visibility = [System.Windows.Visibility]::Collapsed
    }
  } elseif ($Hint.Visibility -eq [System.Windows.Visibility]::Visible -and [DateTime]::Now -gt $Script:HintUntil) {
    $Hint.Visibility = [System.Windows.Visibility]::Collapsed
  }
}
$Timer.Add_Tick($Tick)
$Timer.Start()
# 首帧就填好内容再显示，省掉「先看到空窗/占位文字」的过程
$Win.Add_ContentRendered({ & $Tick }) | Out-Null

$Win.ShowDialog() | Out-Null
`;

module.exports = {
  initOnBoot,
  snapshot,
  updateLines,
  updateConfig,
  start,
  stop,
  preload,
};


