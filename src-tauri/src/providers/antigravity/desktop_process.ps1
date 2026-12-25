$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
if ($env:QUOTO_AG_MODE -in @('close', 'verify')) {
    # A PowerTools relaunch worker can itself run under Antigravity.exe.
    $workers = Get-CimInstance Win32_Process -Filter "Name='node.exe' OR Name='Antigravity.exe' OR Name='cmd.exe'" |
        Where-Object { $_.CommandLine -match 'agy-powertools.*relaunch-worker\.mjs' }
    if ($workers) { exit 14 }
}
if ($env:QUOTO_AG_MODE -in @('find', 'verify')) {
    $paths = @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue |
        ForEach-Object { if ($_.Path) { $_.Path } } | Sort-Object -Unique)
    $paths | ForEach-Object { [Console]::WriteLine($_) }
    exit 0
}
if ($env:QUOTO_AG_MODE -eq 'focus') {
    Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class QuotoFocus {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  public static void Activate(IntPtr hwnd) {
    if (IsIconic(hwnd)) { ShowWindow(hwnd, 9); }
    IntPtr foreground = GetForegroundWindow();
    uint foregroundPid;
    uint foregroundTid = GetWindowThreadProcessId(foreground, out foregroundPid);
    uint currentTid = GetCurrentThreadId();
    if (foregroundTid != 0 && foregroundTid != currentTid) {
      AttachThreadInput(currentTid, foregroundTid, true);
    }
    SetForegroundWindow(hwnd);
    if (foregroundTid != 0 && foregroundTid != currentTid) {
      AttachThreadInput(currentTid, foregroundTid, false);
    }
  }
}
"@
    $exe = $env:QUOTO_AG_EXE
    $focused = $false
    foreach ($proc in @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue)) {
        if ($proc.Path -ne $exe -or $proc.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        [QuotoFocus]::Activate($proc.MainWindowHandle)
        $focused = $true
    }
    if ($focused) { exit 0 }
    exit 1
}
$exe = $env:QUOTO_AG_EXE
$normExe = if ([string]::IsNullOrWhiteSpace($exe)) { $null } else { try { [IO.Path]::GetFullPath($exe) } catch { $exe } }
$exeDir = if ($normExe) { [IO.Path]::GetDirectoryName($normExe) } else { $null }
$exePrefix = if (-not [string]::IsNullOrWhiteSpace($exeDir)) { $exeDir.TrimEnd('\') + '\' } else { $null }
function Get-RelatedAntigravity {
    # Build a flat List so callers never see a nested empty array (PowerShell `return ,@()` pitfall).
    $matched = [Collections.Generic.List[object]]::new()
    $fallback = [Collections.Generic.List[object]]::new()
    foreach ($proc in @(Get-Process -Name Antigravity -ErrorAction SilentlyContinue)) {
        if ($null -eq $normExe) {
            [void]$matched.Add($proc)
            continue
        }
        $path = $proc.Path
        if (-not $path) { continue }
        $full = try { [IO.Path]::GetFullPath($path) } catch { $path }
        if ($full -eq $normExe) {
            [void]$matched.Add($proc)
        } elseif ($exePrefix -and $path.StartsWith($exePrefix, [StringComparison]::OrdinalIgnoreCase)) {
            [void]$fallback.Add($proc)
        }
    }
    if ($matched.Count -gt 0) { return $matched.ToArray() }
    return $fallback.ToArray()
}
$initial = @{}
if ($env:QUOTO_AG_MODE -eq 'close') {
    if (Get-Process -Name agy -ErrorAction SilentlyContinue) { exit 11 }
    $apps = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'")
    $defaultUserDataDir = if ($env:APPDATA) {
        [IO.Path]::GetFullPath((Join-Path $env:APPDATA 'Antigravity')).TrimEnd('\')
    } else {
        $null
    }
    foreach ($app in $apps) {
        if ($app.ExecutablePath -ne $exe -or !$app.CommandLine) { exit 12 }
        # Electron injects --user-data-dir into its own renderer and utility children.
        $helper = $app.CommandLine -match '(?:^|\s)--type=' -and $app.ParentProcessId -in $apps.ProcessId
        if (!$helper -and $app.CommandLine -match '(?:^|\s)--user-data-dir(?:=|\s|$)') {
            $isDefaultDir = $false
            if ($defaultUserDataDir -and $app.CommandLine -match '(?:^|\s)--user-data-dir(?:=|\s+)(?:"([^"]+)"|(\S+))') {
                $rawDir = if ($Matches[1]) { $Matches[1] } else { $Matches[2] }
                $normDir = try { [IO.Path]::GetFullPath($rawDir).TrimEnd('\') } catch { $null }
                if ($normDir -and $normDir.Equals($defaultUserDataDir, [StringComparison]::OrdinalIgnoreCase)) {
                    $isDefaultDir = $true
                }
            }
            if (!$isDefaultDir) { exit 12 }
        }
        $initial[[int]$app.ProcessId] = $app.CreationDate
    }
}
$clock = [Diagnostics.Stopwatch]::StartNew()
$closedWindows = [Collections.Generic.HashSet[IntPtr]]::new()
$firstSeenAt = $null
$readyDeadline = if ($env:QUOTO_AG_MODE -eq 'ready') { 28 } else { 15 }
do {
    $related = @(Get-RelatedAntigravity)
    $windows = @($related | Where-Object { $_.MainWindowHandle -ne 0 })
    if ($env:QUOTO_AG_MODE -eq 'ready') {
        if ($related.Count -gt 0) {
            if ($null -eq $firstSeenAt) { $firstSeenAt = $clock.Elapsed.TotalSeconds }
            if ($windows.Count -gt 0) { exit 0 }
            # Electron can stay tray-only / windowless for a few seconds after relaunch.
            if (($clock.Elapsed.TotalSeconds - $firstSeenAt) -ge 3.0) { exit 0 }
        } else {
            $firstSeenAt = $null
        }
    } else {
        if ($related | Where-Object { !$initial.ContainsKey([int]$_.Id) }) { exit 12 }
        if ($related.Count -eq 0) {
            # The bundled server can outlive Electron and flush the previous session.
            $serverPath = Join-Path $exeDir 'resources\bin\language_server.exe'
            $servers = @(Get-Process -Name language_server -ErrorAction SilentlyContinue |
                Where-Object { $_.Path -eq $serverPath })
            if ($servers.Count -eq 0) { exit 0 }
            Start-Sleep -Milliseconds 350
            continue
        }
        $windows |
            ForEach-Object {
                if ($closedWindows.Add($_.MainWindowHandle)) { [void]$_.CloseMainWindow() }
            }
        if ($windows.Count -eq 0 -and $clock.Elapsed.TotalSeconds -ge 5) {
            # The window closed but Electron may leave background processes alive.
            $remaining = @(Get-CimInstance Win32_Process -Filter "Name = 'Antigravity.exe'")
            foreach ($app in $remaining) {
                $processId = [int]$app.ProcessId
                if ($app.ExecutablePath -ne $exe -or $initial[$processId] -ne $app.CreationDate) { exit 12 }
            }
            foreach ($process in $related) {
                $process.Refresh()
                if (!$process.HasExited -and $process.MainWindowHandle -eq 0) {
                    try { $process.Kill() } catch {
                        if (!$process.HasExited) { throw }
                    }
                }
            }
        }
    }
    Start-Sleep -Milliseconds 350
} while ($clock.Elapsed.TotalSeconds -lt $readyDeadline)
exit 13
