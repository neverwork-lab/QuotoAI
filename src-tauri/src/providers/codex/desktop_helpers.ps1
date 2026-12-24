function Normalize-WindowsPath([string]$path) {
    if ([string]::IsNullOrWhiteSpace($path)) { return $null }
    $value = $path.Trim().Trim('"')
    if ($value.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = '\\' + $value.Substring(8)
    } elseif ($value.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = $value.Substring(4)
    }
    $value = $value -replace '/', '\'
    try { $value = [IO.Path]::GetFullPath($value) } catch {}
    if ($value.StartsWith('\\?\UNC\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = '\\' + $value.Substring(8)
    } elseif ($value.StartsWith('\\?\', [StringComparison]::OrdinalIgnoreCase)) {
        $value = $value.Substring(4)
    }
    if ($value.Length -gt 3 -and $value.EndsWith('\')) {
        $value = $value.TrimEnd('\')
    }
    return $value.ToLowerInvariant()
}

function Get-ExePathFromCommandLine([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $null }
    $trimmed = $cmdLine.Trim()
    if ($trimmed.StartsWith('"')) {
        $end = $trimmed.IndexOf('"', 1)
        if ($end -gt 1) { return $trimmed.Substring(1, $end - 1) }
    }
    $m = [regex]::Match($trimmed, '^[^"]+?\.exe(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($m.Success) { return $m.Value.Trim() }
    $space = $trimmed.IndexOf(' ')
    if ($space -gt 0) { return $trimmed.Substring(0, $space) }
    return $trimmed
}

function Get-RowExePath($row) {
    if ($null -ne $row -and -not [string]::IsNullOrWhiteSpace($row.ExecutablePath)) {
        return [string]$row.ExecutablePath
    }
    if ($null -ne $row) {
        return Get-ExePathFromCommandLine $row.CommandLine
    }
    return $null
}

function Get-StorePackagePrefix([string]$root) {
    $normRoot = Normalize-WindowsPath $root
    if ([string]::IsNullOrWhiteSpace($normRoot)) { return $null }
    $leaf = [IO.Path]::GetFileName($normRoot)
    if ([string]::IsNullOrWhiteSpace($leaf) -or -not $leaf.StartsWith('openai.codex_', [StringComparison]::OrdinalIgnoreCase)) {
        return $null
    }
    $parent = [IO.Path]::GetDirectoryName($normRoot)
    if ([string]::IsNullOrWhiteSpace($parent)) { return $null }
    return ($parent.TrimEnd('\') + '\openai.codex_')
}

function Test-MatchesDesktopExe([string]$actualPath, [string]$expectedExe, [string]$expectedRoot) {
    $normActual = Normalize-WindowsPath $actualPath
    $normExpected = Normalize-WindowsPath $expectedExe
    if ([string]::IsNullOrWhiteSpace($normActual) -or [string]::IsNullOrWhiteSpace($normExpected)) { return $false }
    if ($normActual -eq $normExpected) { return $true }

    $prefix = Get-StorePackagePrefix $expectedRoot
    if ($null -ne $prefix -and $normActual.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        $rest = $normActual.Substring($prefix.Length)
        $slash = $rest.IndexOf('\')
        if ($slash -gt 0) {
            $relActual = $rest.Substring($slash + 1)
            $normRoot = Normalize-WindowsPath $expectedRoot
            $relExpected = $null
            if (-not [string]::IsNullOrWhiteSpace($normRoot) -and $normExpected.StartsWith(($normRoot + '\'), [StringComparison]::OrdinalIgnoreCase)) {
                $relExpected = $normExpected.Substring($normRoot.Length + 1)
            }
            if (($null -ne $relExpected -and $relActual -eq $relExpected) -or $relActual -eq 'app\codex.exe' -or $relActual -eq 'app\chatgpt.exe') {
                return $true
            }
        }
    }
    return $false
}

function Test-UnderPackageRoot([string]$actualPath, [string]$expectedRoot) {
    $normActual = Normalize-WindowsPath $actualPath
    $normRoot = Normalize-WindowsPath $expectedRoot
    if ([string]::IsNullOrWhiteSpace($normActual) -or [string]::IsNullOrWhiteSpace($normRoot)) { return $false }
    if ($normActual.StartsWith(($normRoot + '\'), [StringComparison]::OrdinalIgnoreCase)) { return $true }
    $prefix = Get-StorePackagePrefix $expectedRoot
    if ($null -ne $prefix -and $normActual.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    return $false
}

function Get-UserDataDirArg([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $null }
    $m1 = [regex]::Match($cmdLine, '(?:^|\s)"--user-data-dir=([^"]+)"')
    if ($m1.Success) { return $m1.Groups[1].Value }
    $m2 = [regex]::Match($cmdLine, '(?:^|\s)--user-data-dir=(?:"([^"]+)"|([^\s"]+))')
    if ($m2.Success) {
        if ($m2.Groups[1].Success) { return $m2.Groups[1].Value }
        return $m2.Groups[2].Value
    }
    $m3 = [regex]::Match($cmdLine, '(?:^|\s)--user-data-dir\s+(?:"([^"]+)"|([^\s"]+))')
    if ($m3.Success) {
        if ($m3.Groups[1].Success) { return $m3.Groups[1].Value }
        return $m3.Groups[2].Value
    }
    return $null
}

function Test-IsElectronHelper([string]$cmdLine) {
    if ([string]::IsNullOrWhiteSpace($cmdLine)) { return $false }
    return ($cmdLine -match '(?:^|\s|")--type(?:=|\s)' -or $cmdLine -match 'crashpad_handler')
}

function Test-ChildNotOlderThanParent($child, $parent) {
    if ($null -ne $child.CreationDate -and $null -ne $parent.CreationDate) {
        try {
            return ([datetime]$child.CreationDate -ge [datetime]$parent.CreationDate)
        } catch {}
    }
    return $true
}

function Get-CodexTargetState($rows, [string]$exe, [string]$root, [int]$selfPid, [string]$defaultDataDir) {
    $byId = @{}
    $childrenByParent = @{}
    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $id = [int]$row.ProcessId
        $ppid = [int]$row.ParentProcessId
        $byId[$id] = $row
        if (-not $childrenByParent.ContainsKey($ppid)) {
            $childrenByParent[$ppid] = [System.Collections.ArrayList]::new()
        }
        [void]$childrenByParent[$ppid].Add($row)
    }

    $protectedPids = [System.Collections.Generic.HashSet[int]]::new()
    $curId = $selfPid
    $walkVisited = [System.Collections.Generic.HashSet[int]]::new()
    while ($curId -gt 0 -and $walkVisited.Add($curId)) {
        [void]$protectedPids.Add($curId)
        if (-not $byId.ContainsKey($curId)) { break }
        $cur = $byId[$curId]
        $parentId = [int]$cur.ParentProcessId
        if ($parentId -le 0 -or -not $byId.ContainsKey($parentId)) { break }
        $parent = $byId[$parentId]
        if (-not (Test-ChildNotOlderThanParent $cur $parent)) { break }
        $curId = $parentId
    }

    $normDefaultData = Normalize-WindowsPath $defaultDataDir
    $customProfilePids = [System.Collections.Generic.HashSet[int]]::new()
    $customQueue = [System.Collections.Queue]::new()
    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rowExe = Get-RowExePath $row
        if (-not (Test-MatchesDesktopExe $rowExe $exe $root)) { continue }
        if (Test-IsElectronHelper $row.CommandLine) { continue }
        $userData = Get-UserDataDirArg $row.CommandLine
        if ([string]::IsNullOrWhiteSpace($userData)) { continue }
        $normUserData = Normalize-WindowsPath $userData
        if (-not [string]::IsNullOrWhiteSpace($normUserData) -and $normUserData -ne $normDefaultData) {
            $rid = [int]$row.ProcessId
            if ($customProfilePids.Add($rid)) {
                $customQueue.Enqueue($row)
            }
        }
    }
    while ($customQueue.Count -gt 0) {
        $parent = $customQueue.Dequeue()
        $pidKey = [int]$parent.ProcessId
        if ($childrenByParent.ContainsKey($pidKey)) {
            foreach ($child in $childrenByParent[$pidKey]) {
                $cid = [int]$child.ProcessId
                if ((Test-ChildNotOlderThanParent $child $parent) -and $customProfilePids.Add($cid)) {
                    $customQueue.Enqueue($child)
                }
            }
        }
    }

    $desktopProcs = @()
    $desktopMains = @()
    $allMap = @{}
    $queue = [System.Collections.Queue]::new()

    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rid = [int]$row.ProcessId
        if ($customProfilePids.Contains($rid)) { continue }
        $rowExe = Get-RowExePath $row
        if (Test-MatchesDesktopExe $rowExe $exe $root) {
            $desktopProcs += $row
            if (-not (Test-IsElectronHelper $row.CommandLine)) {
                $desktopMains += $row
            }
            if (-not $allMap.ContainsKey($rid)) {
                $allMap[$rid] = $row
                $queue.Enqueue($row)
            }
        }
    }

    foreach ($row in @($rows)) {
        if ($null -eq $row) { continue }
        $rid = [int]$row.ProcessId
        if ($customProfilePids.Contains($rid) -or $allMap.ContainsKey($rid)) { continue }
        $rowExe = Get-RowExePath $row
        if (-not (Test-UnderPackageRoot $rowExe $root)) { continue }
        $leafName = [IO.Path]::GetFileName($rowExe)
        if ([string]::IsNullOrWhiteSpace($leafName)) { continue }
        $leafLower = $leafName.ToLowerInvariant()
        $isOrphanDesktopHelper = (
            $leafLower -eq 'codex-code-mode-host.exe' -or
            $leafLower -eq 'codex-computer-use-swift.exe' -or
            ($leafLower -eq 'codex.exe' -and $row.CommandLine -match '(?:^|\s)app-server(?:\s|$)')
        )
        if ($isOrphanDesktopHelper) {
            $allMap[$rid] = $row
            $queue.Enqueue($row)
        }
    }

    while ($queue.Count -gt 0) {
        $parent = $queue.Dequeue()
        $pidKey = [int]$parent.ProcessId
        if ($childrenByParent.ContainsKey($pidKey)) {
            foreach ($child in $childrenByParent[$pidKey]) {
                $cid = [int]$child.ProcessId
                if ($customProfilePids.Contains($cid)) { continue }
                if ((Test-ChildNotOlderThanParent $child $parent) -and -not $allMap.ContainsKey($cid)) {
                    $allMap[$cid] = $child
                    $queue.Enqueue($child)
                }
            }
        }
    }

    $selfContained = $false
    foreach ($tid in $allMap.Keys) {
        if ($protectedPids.Contains([int]$tid)) {
            $selfContained = $true
            break
        }
    }

    return @{
        SelfContained = $selfContained
        DesktopProcs = @($desktopProcs)
        DesktopMains = @($desktopMains)
        AllTargets = @($allMap.Values)
    }
}
