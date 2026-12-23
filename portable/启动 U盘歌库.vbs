' U盘歌库 · 绿色版启动器
' 双击即可：后台隐藏启动 U盘歌库.exe → 等端口就绪 → 用 Edge/Chrome 应用模式打开最大化窗口
Option Explicit

Const PORT = 5178

Dim fso, sh, baseDir, exePath, url, profile, waited, ready
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
exePath = baseDir & "\U盘歌库.exe"
url = "http://127.0.0.1:" & PORT
profile = baseDir & "\data\app-profile"

If Not fso.FileExists(exePath) Then
  MsgBox "同目录下找不到 U盘歌库.exe，请把启动器与 exe 放在一起。", 48, "U盘歌库"
  WScript.Quit 1
End If

' 1) 服务没跑就隐藏启动 exe；已经在跑则直接开窗口
If Not IsServing(url & "/api/health") Then
  sh.CurrentDirectory = baseDir
  sh.Run """" & exePath & """", 0, False

  waited = 0
  ready = False
  Do While waited < 30000
    WScript.Sleep 500
    waited = waited + 500
    If IsServing(url & "/api/health") Then
      ready = True
      Exit Do
    End If
  Loop

  If Not ready Then
    MsgBox "后台服务启动超时。" & vbCrLf & vbCrLf & _
           "请直接双击 U盘歌库.exe 查看控制台报错；" & vbCrLf & _
           "首次运行若被 Windows 阻止，请选择「更多信息 → 仍要运行」。", 48, "U盘歌库"
    WScript.Quit 1
  End If
End If

' 2) 应用模式窗口（独立配置目录，便于停止脚本只关本窗口）
OpenClient profile, url
WScript.Quit 0

' ---------------------------------------------------------------- 函数

Function IsServing(u)
  On Error Resume Next
  Dim http
  Set http = CreateObject("MSXML2.XMLHTTP")
  http.Open "GET", u, False
  http.Send
  IsServing = (Err.Number = 0 And http.Status = 200)
  Err.Clear
  On Error GoTo 0
End Function

Sub OpenClient(prof, target)
  Dim flags, browser
  flags = " --app=" & target & " --start-maximized" & _
          " --user-data-dir=""" & prof & """" & _
          " --no-first-run --no-default-browser-check"

  browser = FindBrowser("msedge.exe")
  If browser = "" Then browser = FindBrowser("chrome.exe")

  If browser <> "" Then
    sh.Run """" & browser & """" & flags, 1, False
  Else
    sh.Run target, 1, False
  End If
End Sub

Function FindBrowser(name)
  Dim bases, i, candidate
  bases = Array( _
    sh.ExpandEnvironmentStrings("%ProgramFiles(x86)%"), _
    sh.ExpandEnvironmentStrings("%ProgramFiles%"), _
    sh.ExpandEnvironmentStrings("%LOCALAPPDATA%"))

  For i = 0 To UBound(bases)
    If name = "msedge.exe" Then
      candidate = bases(i) & "\Microsoft\Edge\Application\" & name
    Else
      candidate = bases(i) & "\Google\Chrome\Application\" & name
    End If
    If fso.FileExists(candidate) Then
      FindBrowser = candidate
      Exit Function
    End If
  Next

  FindBrowser = ""
End Function
