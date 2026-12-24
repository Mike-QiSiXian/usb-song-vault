' U盘歌库 · 桌面启动器
' 双击即可：后台启动本地服务（无命令行窗口），并打开一个独立的客户端窗口。
' 端口默认 5178，被别的程序占用时会自动顺延到空闲端口；窗口地址由服务自己带出来。
Option Explicit

Const DEFAULT_PORT = 5178
Const TITLE = "U盘歌库"

Dim fso, sh, baseDir, logFile, profileDir, port
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
logFile = baseDir & "\data\client.log"
profileDir = baseDir & "\data\app-profile"

' 已经在运行：直接把它的窗口开出来，不再启动第二份服务
port = RunningPort()
If port > 0 Then
  OpenClient port
  WScript.Quit 0
End If

Dim nodeExe
nodeExe = FindNode()
If nodeExe = "" Then
  MsgBox "没有找到 Node.js。" & vbCrLf & vbCrLf & _
         "请先安装 Node.js 18 或更高版本（https://nodejs.org），装好后重新双击本文件。", _
         vbCritical, TITLE
  WScript.Quit 1
End If

If Not fso.FolderExists(baseDir & "\data") Then fso.CreateFolder baseDir & "\data"

' 0 = 隐藏窗口，服务在后台运行，输出写入 data\client.log；窗口由服务自己打开（--client）
sh.CurrentDirectory = baseDir
sh.Run "cmd /c " & Quote(Quote(nodeExe) & " server.js --client >> " & Quote(logFile) & " 2>&1"), 0, False

' 等服务就绪（端口可能是 5178 之后的任意一个），最多 30 秒
Dim i, started
started = False
For i = 1 To 60
  WScript.Sleep 500
  If RunningPort() > 0 Then
    started = True
    Exit For
  End If
Next

If Not started Then
  MsgBox "服务启动超时，请查看日志：" & vbCrLf & logFile, vbExclamation, TITLE
End If

' ---------------------------------------------------------------- 函数

Function Quote(text)
  Quote = """" & text & """"
End Function

' 返回本应用实际在监听的端口；0 表示没在运行
Function RunningPort()
  Dim p
  RunningPort = 0
  p = PortFileValue()
  If p <= 0 Then p = DEFAULT_PORT
  If IsOurService(p) Then RunningPort = p
End Function

' 从 data\port.txt 读取上次/当前使用的端口
Function PortFileValue()
  Dim file, f, txt
  PortFileValue = 0
  file = baseDir & "\data\port.txt"
  If Not fso.FileExists(file) Then Exit Function
  On Error Resume Next
  Set f = fso.OpenTextFile(file, 1)
  txt = Trim(f.ReadAll)
  f.Close
  If Err.Number = 0 Then
    If IsNumeric(txt) Then PortFileValue = CLng(txt)
  End If
  Err.Clear
  On Error GoTo 0
End Function

' 只有 /api/health 带本应用标识时才认为是「自己的服务」，避免误判其它程序
Function IsOurService(port)
  Dim http, body
  IsOurService = False
  On Error Resume Next
  Set http = CreateObject("WinHttp.WinHttpRequest.5.1")
  http.SetTimeouts 800, 800, 800, 1500
  http.Open "GET", "http://127.0.0.1:" & port & "/api/health", False
  http.Send
  If Err.Number = 0 Then
    If http.Status = 200 Then
      body = LCase(http.ResponseText)
      If InStr(body, """app"":""usb-song-vault""") > 0 Then
        IsOurService = True
      ElseIf InStr(body, """ok"":true") > 0 And InStr(body, """library"":") > 0 Then
        IsOurService = True
      End If
    End If
  End If
  Err.Clear
  On Error GoTo 0
End Function

' 依次在 PATH、常见安装目录中查找 node.exe
Function FindNode()
  FindNode = ""
  Dim scopes, scope, parts, p
  scopes = Array("PROCESS", "USER", "SYSTEM")
  For Each scope In scopes
    On Error Resume Next
    parts = Split(sh.Environment(scope)("Path"), ";")
    On Error GoTo 0
    For Each p In parts
      p = Trim(p)
      If p <> "" And fso.FileExists(p & "\node.exe") Then
        FindNode = p & "\node.exe"
        Exit Function
      End If
    Next
  Next

  Dim candidates, c
  candidates = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles%\nodejs\node.exe"), _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%\nodejs\node.exe"), _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\nodejs\node.exe"), _
    "C:\nvm4w\nodejs\node.exe", _
    "C:\Program Files\nodejs\node.exe")
  For Each c In candidates
    If fso.FileExists(c) Then
      FindNode = c
      Exit Function
    End If
  Next
End Function

' 优先用 Edge/Chrome 的「应用模式 + 独立配置目录」，得到一个没有地址栏、
' 且可以随服务一起被关闭的独立窗口；都找不到就用默认浏览器
Sub OpenClient(port)
  Dim url, browsers, b, flags
  url = "http://127.0.0.1:" & port
  flags = " --app=" & url & _
          " --start-maximized" & _
          " --user-data-dir=" & Quote(profileDir) & _
          " --no-first-run --no-default-browser-check"
  browsers = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"), _
    sh.ExpandEnvironmentStrings("%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"), _
    sh.ExpandEnvironmentStrings("%ProgramFiles%\Google\Chrome\Application\chrome.exe"), _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"), _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Google\Chrome\Application\chrome.exe"))
  For Each b In browsers
    If fso.FileExists(b) Then
      sh.Run Quote(b) & flags, 1, False
      Exit Sub
    End If
  Next
  sh.Run url, 1, False
End Sub
