# Eddy's desktop sensor for Windows. Prints one JSON line every two seconds:
#
#   {"app":"Code","idle":0.4,"keys":7,"span":2}
#
# app   the process name of the foreground window. Never its title.
# idle  seconds since the last keyboard or pointer input (GetLastInputInfo).
# keys  how many tenths of a second saw new input while the pointer stayed still.
#       This is a typing-pace estimate. There is no keyboard hook and no key is read:
#       the only inputs are a timestamp and the pointer position.
#
# src/sensors/desktop.js turns the process name into a category (editor, browser, ...)
# and forwards only that.

$ErrorActionPreference = 'Stop'

Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class EddySense {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO info);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
  [DllImport("kernel32.dll")] public static extern uint GetTickCount();
}
"@

$culture = [Globalization.CultureInfo]::InvariantCulture
$info = New-Object EddySense+LASTINPUTINFO
$info.cbSize = 8

while ($true) {
  $keys = 0
  [void][EddySense]::GetLastInputInfo([ref]$info)
  $last = $info.dwTime
  $at = New-Object EddySense+POINT
  [void][EddySense]::GetCursorPos([ref]$at)

  for ($i = 0; $i -lt 20; $i++) {
    Start-Sleep -Milliseconds 100
    [void][EddySense]::GetLastInputInfo([ref]$info)
    $now = New-Object EddySense+POINT
    [void][EddySense]::GetCursorPos([ref]$now)
    if ($info.dwTime -ne $last -and $now.X -eq $at.X -and $now.Y -eq $at.Y) { $keys++ }
    $last = $info.dwTime
    $at = $now
  }

  $idle = ([EddySense]::GetTickCount() - $info.dwTime) / 1000.0
  if ($idle -lt 0) { $idle = 0 }

  $app = ''
  $window = [EddySense]::GetForegroundWindow()
  if ($window -ne [IntPtr]::Zero) {
    $processId = [uint32]0
    [void][EddySense]::GetWindowThreadProcessId($window, [ref]$processId)
    try { $app = (Get-Process -Id $processId -ErrorAction Stop).ProcessName } catch { $app = '' }
  }
  $app = $app -replace '[^\w .+\-]', ''

  $line = '{"app":"' + $app + '","idle":' + ([math]::Round($idle, 1)).ToString($culture) + ',"keys":' + $keys + ',"span":2}'
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
}
