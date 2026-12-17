# Lumen · Windows 媒体会话桥
# 持续读取系统当前媒体会话（SMTC），并以 UTF-8 JSON Lines 输出到 stdout。
param(
  [int]$IntervalMs = 700
)

$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]

function Await($WinRtTask, $ResultType) {
  $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
  $netTask = $asTask.Invoke($null, @($WinRtTask))
  $netTask.Wait(-1) | Out-Null
  return $netTask.Result
}

try {
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
} catch {
  [Console]::Error.WriteLine("winrt-init: $($_.Exception.Message)")
}

function Clean-Text([object]$value) {
  if ($null -eq $value) { return '' }
  $text = [string]$value
  if (-not $text) { return '' }
  return ($text -replace '[\u0000-\u001f]+', ' ' -replace '\s+', ' ').Trim()
}

function Get-FriendlyApp([string]$aumid) {
  if (-not $aumid) { return '未知来源' }
  if ($aumid -match 'Spotify') { return 'Spotify' }
  if ($aumid -match 'cloudmusic|NetEase|netease') { return '网易云音乐' }
  if ($aumid -match 'QQMusic|qqmusic') { return 'QQ音乐' }
  if ($aumid -match 'AppleMusic|AppleInc\.AppleMusic') { return 'Apple Music' }
  if ($aumid -match 'ZuneMusic|MediaPlayer') { return '媒体播放器' }
  if ($aumid -match 'msedge|MSEdge') { return 'Microsoft Edge' }
  if ($aumid -match 'Chrome|chrome') { return 'Google Chrome' }
  if ($aumid -match 'firefox|Firefox') { return 'Firefox' }
  if ($aumid -match 'iTunes') { return 'iTunes' }
  $name = $aumid
  if ($name -match '!') { $name = ($name -split '!')[0] }
  if ($name -match '\\([^\\]+)$') { $name = $Matches[1] }
  if ($name -match '^(.+?)_[A-Za-z0-9]{8,}$') { $name = $Matches[1] }
  $name = $name -replace '\.exe$', ''
  if (-not $name) { $name = $aumid }
  return $name
}

function Make-State {
  param($Session, $Manager)

  if ($null -eq $Session) {
    $fallback = Get-WindowFallback
    if ($null -ne $fallback) { return $fallback }
    return [ordered]@{
      source = 'none'
      appId = ''
      app = ''
      title = ''
      artist = ''
      album = ''
      playing = $false
      status = 'None'
      positionMs = 0
      durationMs = 0
      positionAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      canPlayPause = $false
      canNext = $false
      canPrev = $false
      canSeek = $false
    }
  }

  $info = $Session.GetPlaybackInfo()
  $props = $null
  try {
    $props = Await ($Session.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
  } catch {
    $props = $null
  }

  $title = ''
  $artist = ''
  $album = ''
  if ($null -ne $props) {
    $title = Clean-Text $props.Title
    $artist = Clean-Text $props.Artist
    $album = Clean-Text $props.AlbumTitle
  }

  if (-not $title) {
    $fallback = Get-WindowFallback
    if ($null -ne $fallback) { return $fallback }
  }

  $status = 'Unknown'
  $playing = $false
  $canPlayPause = $false
  $canNext = $false
  $canPrev = $false
  if ($null -ne $info) {
    $status = "$($info.PlaybackStatus)"
    $playing = ($status -eq 'Playing')
    $controls = $info.Controls
    if ($null -ne $controls) {
      $canPlayPause = [bool]($controls.IsPlayEnabled -or $controls.IsPauseEnabled)
      $canNext = [bool]$controls.IsNextEnabled
      $canPrev = [bool]$controls.IsPreviousEnabled
    }
  }

  $durationMs = [long]0
  $positionMs = [long]0
  $positionAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
  $canSeek = $false
  try {
    $timeline = $Session.GetTimelineProperties()
    if ($null -ne $timeline) {
      $spanMs = [long]($timeline.EndTime - $timeline.StartTime).TotalMilliseconds
      if ($spanMs -gt 0) { $durationMs = $spanMs }
      $rawPosition = [long]($timeline.Position - $timeline.StartTime).TotalMilliseconds
      if ($rawPosition -lt 0) { $rawPosition = 0 }
      if ($durationMs -gt 0 -and $rawPosition -gt $durationMs) { $rawPosition = $durationMs }
      $positionMs = $rawPosition
      $updated = $timeline.LastUpdatedTime
      if ($null -ne $updated -and $updated.Year -ge 2000) {
        $positionAt = $updated.ToUnixTimeMilliseconds()
      }
    }
  } catch { }

  try {
    if ($null -ne $info -and $null -ne $info.Controls) {
      $canSeek = [bool]$info.Controls.IsPlaybackPositionEnabled
    }
  } catch { }

  $aumid = ''
  try { $aumid = "$($Session.SourceAppUserModelId)" } catch { }
  $friendly = Get-FriendlyApp $aumid

  return [ordered]@{
    source = 'smtc'
    appId = $aumid
    app = $friendly
    title = $title
    artist = $artist
    album = $album
    playing = $playing
    status = $status
    positionMs = $positionMs
    durationMs = $durationMs
    positionAt = $positionAt
    canPlayPause = $canPlayPause
    canNext = $canNext
    canPrev = $canPrev
    canSeek = $canSeek
  }
}

function Get-WindowFallback {
  $candidates = @(
    @{ Process = 'cloudmusic'; App = '网易云音乐'; Marker = '网易云音乐' },
    @{ Process = 'QQMusic'; App = 'QQ音乐'; Marker = 'QQ音乐' },
    @{ Process = 'QQMusicE'; App = 'QQ音乐'; Marker = 'QQ音乐' }
  )
  foreach ($candidate in $candidates) {
    $procs = @(Get-Process -Name $candidate.Process -ErrorAction SilentlyContinue)
    foreach ($proc in $procs) {
      $raw = Clean-Text $proc.MainWindowTitle
      if (-not $raw) { continue }
      if ($raw -eq $candidate.App) { continue }
      $clean = $raw -replace ('\s*-\s*' + [regex]::Escape($candidate.Marker) + '\s*$'), ''
      $clean = $clean.Trim()
      if (-not $clean) { continue }
      $parts = @($clean -split '\s+-\s+', 2)
      $song = Clean-Text $parts[0]
      if (-not $song) { continue }
      if ($song -eq $candidate.App) { continue }
      $singer = ''
      if ($parts.Count -gt 1) { $singer = Clean-Text $parts[1] }
      return [ordered]@{
        source = 'window'
        appId = $candidate.Process
        app = $candidate.App
        title = $song
        artist = $singer
        album = ''
        playing = $true
        status = 'Playing'
        positionMs = 0
        durationMs = 0
        positionAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
        canPlayPause = $true
        canNext = $true
        canPrev = $true
        canSeek = $false
      }
    }
  }
  return $null
}

function Write-StateLine($state) {
  try {
    $json = $state | ConvertTo-Json -Compress -Depth 4
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
  } catch {
    [Console]::Error.WriteLine("state-write: $($_.Exception.Message)")
  }
}

$manager = $null
$startedAt = [DateTimeOffset]::UtcNow
if ($IntervalMs -lt 250) { $IntervalMs = 250 }

while ($true) {
  try {
    if ($null -eq $manager) {
      $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    }
    $session = $null
    if ($null -ne $manager) {
      $session = $manager.GetCurrentSession()
    }
    $state = Make-State -Session $session -Manager $manager
    Write-StateLine $state
  } catch {
    [Console]::Error.WriteLine("poll-error: $($_.Exception.Message) @ $($_.InvocationInfo.ScriptLineNumber)")
    Write-StateLine ([ordered]@{
      source = 'none'
      appId = ''
      app = ''
      title = ''
      artist = ''
      album = ''
      playing = $false
      status = 'Error'
      positionMs = 0
      durationMs = 0
      positionAt = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
      canPlayPause = $false
      canNext = $false
      canPrev = $false
      canSeek = $false
    })
  }
  Start-Sleep -Milliseconds $IntervalMs
}
