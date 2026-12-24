$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8

function Get-ProcessSnapshot {
    return @(Get-CimInstance Win32_Process -ErrorAction Stop |
        Select-Object ProcessId, ParentProcessId, Name, ExecutablePath, CommandLine, CreationDate)
}

function Get-CodexInstallation($rows) {
    $pkg = $null
    try {
        $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue |
            Sort-Object Version -Descending |
            Select-Object -First 1
        if (-not $pkg) {
            $pkg = Get-AppxPackage -ErrorAction SilentlyContinue |
                Where-Object {
                    $_.Name -like 'OpenAI.Codex*' -or
                    $_.PackageFamilyName -like 'OpenAI.Codex*'
                } |
                Sort-Object Version -Descending |
                Select-Object -First 1
        }
    } catch {}

    if ($pkg -and -not [string]::IsNullOrWhiteSpace($pkg.InstallLocation)) {
        $loc = $pkg.InstallLocation
        $manifestPath = Join-Path $loc 'AppxManifest.xml'
        if (Test-Path -LiteralPath $manifestPath) {
            try {
                [xml]$manifest = Get-Content -LiteralPath $manifestPath
                $app = @($manifest.Package.Applications.Application)[0]
                if ($app -and -not [string]::IsNullOrWhiteSpace($app.Executable)) {
                    $exe = Join-Path $loc $app.Executable
                    if (Test-Path -LiteralPath $exe) {
                        return @{
                            exe = $exe
                            aumid = ($pkg.PackageFamilyName + '!' + $app.Id)
                            root = $loc
                        }
                    }
                }
            } catch {}
        }
        foreach ($rel in @('app\ChatGPT.exe', 'app\Codex.exe')) {
            $exe = Join-Path $loc $rel
            if (Test-Path -LiteralPath $exe) {
                return @{
                    exe = $exe
                    aumid = ($pkg.PackageFamilyName + '!App')
                    root = $loc
                }
            }
        }
    }

    $candidates = @()
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $candidates += @(
            (Join-Path $env:LOCALAPPDATA 'Programs\Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'Programs\Codex\Codex.exe'),
            (Join-Path $env:LOCALAPPDATA 'Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'Codex\Codex.exe'),
            (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\ChatGPT.exe'),
            (Join-Path $env:LOCALAPPDATA 'OpenAI\Codex\Codex.exe')
        )
    }
    if (-not [string]::IsNullOrWhiteSpace($env:ProgramFiles)) {
        $candidates += @(
            (Join-Path $env:ProgramFiles 'Codex\ChatGPT.exe'),
            (Join-Path $env:ProgramFiles 'Codex\Codex.exe')
        )
    }
    foreach ($path in $candidates) {
        if (Test-Path -LiteralPath $path) {
            return @{
                exe = $path
                aumid = $null
                root = Split-Path -Parent $path
            }
        }
    }

    foreach ($row in @($rows)) {
        $rowExe = Get-RowExePath $row
        if ([string]::IsNullOrWhiteSpace($rowExe)) { continue }
        $leaf = [IO.Path]::GetFileName($rowExe)
        if ($leaf -ne 'Codex.exe' -and $leaf -ne 'ChatGPT.exe') { continue }
        $dir = Split-Path -Parent $rowExe
        if ([string]::IsNullOrWhiteSpace($dir)) { continue }
        $asar = Join-Path $dir 'resources\app.asar'
        if (-not (Test-Path -LiteralPath $asar)) { continue }
        if ($rowExe -match '\\OpenAI\.Codex_' -or $rowExe -match '\\Codex\\') {
            $pkgDir = $dir
            if ([IO.Path]::GetFileName($dir) -ieq 'app') {
                $parentDir = Split-Path -Parent $dir
                if ($parentDir -and ([IO.Path]::GetFileName($parentDir) -ilike 'OpenAI.Codex_*')) {
                    $pkgDir = $parentDir
                }
            }
            return @{
                exe = $rowExe
                aumid = $null
                root = $pkgDir
            }
        }
    }

    return $null
}

function Invoke-TaskKill([int]$targetPid, [bool]$tree) {
    $taskkill = Join-Path $env:SystemRoot 'System32\taskkill.exe'
    $psi = [Diagnostics.ProcessStartInfo]::new($taskkill)
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if ($tree) {
        $psi.Arguments = "/PID $targetPid /T /F"
    } else {
        $psi.Arguments = "/PID $targetPid /F"
    }
    $proc = [Diagnostics.Process]::Start($psi)
    try {
        $outTask = $proc.StandardOutput.ReadToEndAsync()
        $errTask = $proc.StandardError.ReadToEndAsync()
        if (-not $proc.WaitForExit(5000)) {
            try { $proc.Kill() } catch {}
        }
        $proc.WaitForExit()
        $null = $outTask.GetAwaiter().GetResult()
        $errText = $errTask.GetAwaiter().GetResult()
        return @{
            Code = $proc.ExitCode
            Stderr = $errText
        }
    } finally {
        $proc.Dispose()
    }
}

$defaultDataDir = if ([string]::IsNullOrWhiteSpace($env:APPDATA)) { '' } else { Join-Path $env:APPDATA 'Codex' }

if ($env:QUOTO_CODEX_MODE -eq 'discover') {
    $rows = Get-ProcessSnapshot
    $install = Get-CodexInstallation $rows
    if ($null -eq $install) { exit 14 }
    $state = Get-CodexTargetState $rows $install.exe $install.root $PID $defaultDataDir
    $payload = @{
        exe = $install.exe
        aumid = $install.aumid
        root = $install.root
        running = ($state.DesktopProcs.Count -gt 0)
    } | ConvertTo-Json -Compress
    [Console]::WriteLine($payload)
    exit 0
}

$exe = $env:QUOTO_CODEX_EXE
$root = $env:QUOTO_CODEX_ROOT
$clock = [Diagnostics.Stopwatch]::StartNew()

if ($env:QUOTO_CODEX_MODE -eq 'focus') {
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
    $rows = Get-ProcessSnapshot
    $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
    $focused = $false
    foreach ($proc in $state.DesktopProcs) {
        $gp = Get-Process -Id ([int]$proc.ProcessId) -ErrorAction SilentlyContinue
        if ($null -eq $gp -or $gp.MainWindowHandle -eq [IntPtr]::Zero) { continue }
        [QuotoFocus]::Activate($gp.MainWindowHandle)
        $focused = $true
    }
    if ($focused) { exit 0 }
    exit 1
}

if ($env:QUOTO_CODEX_MODE -eq 'ready') {
    $firstSeenAt = $null
    do {
        $rows = Get-ProcessSnapshot
        $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
        if ($state.DesktopProcs.Count -gt 0) {
            if ($null -eq $firstSeenAt) {
                $firstSeenAt = $clock.Elapsed.TotalSeconds
            }
            foreach ($proc in $state.DesktopProcs) {
                $gp = Get-Process -Id ([int]$proc.ProcessId) -ErrorAction SilentlyContinue
                if ($gp -and $gp.MainWindowHandle -ne [IntPtr]::Zero) { exit 0 }
            }
            if (($clock.Elapsed.TotalSeconds - $firstSeenAt) -ge 3.0) { exit 0 }
        } else {
            $firstSeenAt = $null
        }
        Start-Sleep -Milliseconds 350
    } while ($clock.Elapsed.TotalSeconds -lt 20)
    exit 13
}

if ($env:QUOTO_CODEX_MODE -eq 'close') {
    $lastKillAt = $null
    $hadPermissionError = $false
    do {
        $rows = Get-ProcessSnapshot
        $state = Get-CodexTargetState $rows $exe $root $PID $defaultDataDir
        if ($state.SelfContained) { exit 17 }
        if ($state.AllTargets.Count -eq 0) { exit 0 }

        if ($null -eq $lastKillAt -or ($clock.Elapsed.TotalSeconds - $lastKillAt) -ge 2.0) {
            $lastKillAt = $clock.Elapsed.TotalSeconds
            $rootsToKill = if ($state.DesktopMains.Count -gt 0) { $state.DesktopMains } else { $state.AllTargets }
            foreach ($proc in $rootsToKill) {
                $res = Invoke-TaskKill ([int]$proc.ProcessId) $true
                if ($res.Code -ne 0 -and $res.Code -ne 128) {
                    if ($res.Stderr -match 'access is denied|denied|\u62d2\u7edd\u8bbf\u95ee') {
                        $hadPermissionError = $true
                    }
                    if (-not [string]::IsNullOrWhiteSpace($res.Stderr)) {
                        [Console]::Error.WriteLine($res.Stderr.Trim())
                    }
                }
            }
            Start-Sleep -Milliseconds 120
            $postRows = Get-ProcessSnapshot
            $postById = @{}
            foreach ($r in @($postRows)) { $postById[[int]$r.ProcessId] = $r }
            foreach ($orig in $state.AllTargets) {
                $oid = [int]$orig.ProcessId
                if ($postById.ContainsKey($oid)) {
                    $live = $postById[$oid]
                    if ($null -eq $orig.CreationDate -or $null -eq $live.CreationDate -or $live.CreationDate -eq $orig.CreationDate) {
                        $res = Invoke-TaskKill $oid $false
                        if ($res.Code -ne 0 -and $res.Code -ne 128) {
                            if ($res.Stderr -match 'access is denied|denied|\u62d2\u7edd\u8bbf\u95ee') {
                                $hadPermissionError = $true
                            }
                            if (-not [string]::IsNullOrWhiteSpace($res.Stderr)) {
                                [Console]::Error.WriteLine($res.Stderr.Trim())
                            }
                        }
                    }
                }
            }
        }
        Start-Sleep -Milliseconds 250
    } while ($clock.Elapsed.TotalSeconds -lt 20)

    if ($hadPermissionError) { exit 16 }
    exit 13
}

exit 15
