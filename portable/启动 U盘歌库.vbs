' U盘歌库 · 绿色版启动器（也可以直接双击 U盘歌库.exe）
' exe 自己负责启动服务并打开应用窗口；已经有一份在运行时，它会只把窗口叫出来
Option Explicit

Dim fso, sh, baseDir, exePath
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = baseDir & "\U盘歌库.exe"

If Not fso.FileExists(exePath) Then
  MsgBox "同目录下找不到 U盘歌库.exe，请把启动器与 exe 放在一起。", 48, "U盘歌库"
  WScript.Quit 1
End If

sh.CurrentDirectory = baseDir
sh.Run """" & exePath & """", 1, False
WScript.Quit 0
