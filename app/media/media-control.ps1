# Lumen · 播放控制
# 优先调用系统媒体会话（SMTC）的控制方法；不支持时回退到系统媒体键。
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('playpause', 'next', 'prev', 'seek')]
  [string]$Action,
  [long]$PositionMs = -1
)

$ErrorActionPreference = 'Stop'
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

function Press-MediaKey([byte]$vk) {
  if (-not ('LumenMediaKeys' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class LumenMediaKeys {
    [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
    public static void Press(byte vk) {
        keybd_event(vk, 0, 0, UIntPtr.Zero);
        System.Threading.Thread.Sleep(48);
        keybd_event(vk, 0, 2, UIntPtr.Zero);
    }
}
"@
  }
  [LumenMediaKeys]::Press($vk)
}

function Write-Result([bool]$ok, [string]$via, [string]$errorText) {
  $payload = [ordered]@{
    ok = $ok
    via = $via
    action = $Action
    error = $(if ($errorText) { $errorText } else { '' })
  }
  [Console]::Out.WriteLine(($payload | ConvertTo-Json -Compress))
  [Console]::Out.Flush()
  exit 0
}

try {
  [Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType = WindowsRuntime] | Out-Null
  $manager = $null
  $session = $null
  try {
    $manager = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
    if ($null -ne $manager) { $session = $manager.GetCurrentSession() }
  } catch { }

  if ($Action -eq 'seek') {
    if ($PositionMs -lt 0) { Write-Result $false 'none' '无效的播放位置' }
    if ($null -eq $session) { Write-Result $false 'none' '当前没有可控制的媒体会话' }
    $ticks = [long]($PositionMs * 10000)
    $ok = $false
    try { $ok = [bool](Await ($session.TryChangePlaybackPositionAsync($ticks)) ([bool])) } catch { $ok = $false }
    if ($ok) { Write-Result $true 'session' '' }
    Write-Result $false 'session' '当前播放器不支持拖动进度'
  }

  $sessionOk = $false
  try {
    if ($null -ne $session) {
      if ($Action -eq 'playpause') { $sessionOk = [bool](Await ($session.TryTogglePlayPauseAsync()) ([bool])) }
      elseif ($Action -eq 'next') { $sessionOk = [bool](Await ($session.TrySkipNextAsync()) ([bool])) }
      elseif ($Action -eq 'prev') { $sessionOk = [bool](Await ($session.TrySkipPreviousAsync()) ([bool])) }
    }
  } catch { $sessionOk = $false }

  if ($sessionOk) { Write-Result $true 'session' '' }

  $vk = [byte]0
  if ($Action -eq 'playpause') { $vk = [byte]0xB3 }
  elseif ($Action -eq 'next') { $vk = [byte]0xB0 }
  elseif ($Action -eq 'prev') { $vk = [byte]0xB1 }
  try {
    Press-MediaKey $vk
    Write-Result $true 'keys' ''
  } catch {
    Write-Result $false 'none' '无法向当前播放器发送控制指令'
  }
} catch {
  Write-Result $false 'none' ($_.Exception.Message)
}
