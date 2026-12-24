' U盘歌库 · 停止客户端
' 静默执行：关闭客户端窗口（独立配置目录，不影响你日常的浏览器窗口），并结束后台服务。
' 只结束确认属于本应用的进程：端口上跑的不是本应用时一律不动，绝不误伤其它服务。
Option Explicit

Const DEFAULT_PORT = 5178

Dim fso, sh, baseDir, profileDir
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
profileDir = baseDir & "\data\app-profile"

' 1) 关掉使用本客户端配置目录的浏览器进程（即客户端窗口本身）
CloseClientWindow profileDir

' 2) 关掉本应用的监听进程（先用 /api/health 确认身份）
StopOurService

' 不弹任何提示框，执行完直接退出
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

Sub StopOurService()
  Dim port
  port = PortFileValue()
  If port <= 0 Then port = DEFAULT_PORT
  If IsOurService(port) Then KillListener port
End Sub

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

' 结束监听该端口的进程（调用前已用 IsOurService 确认是本应用）
Sub KillListener(port)
  Dim ps
  ps = "$p = @(Get-NetTCPConnection -LocalPort " & port & " -State Listen -ErrorAction SilentlyContinue | " & _
       "Select-Object -ExpandProperty OwningProcess -Unique); " & _
       "if ($p.Count -eq 0) { exit 0 }; " & _
       "$p | ForEach-Object { Stop-Process -Id $_ -Force -ErrorAction SilentlyContinue }; exit 0"
  sh.Run "powershell -NoProfile -WindowStyle Hidden -Command """ & ps & """", 0, True
End Sub
