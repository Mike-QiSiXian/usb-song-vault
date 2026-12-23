' U盘歌库 · 绿色版停止器
' 静默执行：关闭客户端窗口（独立配置目录，不影响日常浏览器），并结束 U盘歌库.exe
Option Explicit

Dim fso, sh, baseDir, exePath, profile
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = baseDir & "\U盘歌库.exe"
profile = baseDir & "\data\app-profile"

CloseClientWindow profile
StopExe exePath

WScript.Quit 0

' ---------------------------------------------------------------- 函数

Function CloseClientWindow(dir)
  On Error Resume Next
  Dim svc, procs, p, cmdline
  Set svc = GetObject("winmgmts:\\.\root\cimv2")
  Set procs = svc.ExecQuery("SELECT ProcessId, CommandLine FROM Win32_Process WHERE Name='msedge.exe' OR Name='chrome.exe'")
  For Each p In procs
    cmdline = p.CommandLine
    If Not IsNull(cmdline) Then
      If InStr(LCase(cmdline), LCase(dir)) > 0 Then p.Terminate
    End If
  Next
  Err.Clear
  On Error GoTo 0
End Function

Function StopExe(target)
  On Error Resume Next
  Dim svc, procs, p, path
  Set svc = GetObject("winmgmts:\\.\root\cimv2")
  Set procs = svc.ExecQuery("SELECT ProcessId, ExecutablePath FROM Win32_Process WHERE Name='U盘歌库.exe'")
  For Each p In procs
    path = p.ExecutablePath
    If Not IsNull(path) Then
      If LCase(path) = LCase(target) Then p.Terminate
    End If
  Next
  Err.Clear
  On Error GoTo 0
End Function
