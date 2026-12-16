# Removes SteamStub DRM from every exe in the game folder that has it. Request: { folder, steamless }.
#  1. every .exe under the install folder is checked for a ".bind" PE section, the section SteamStub adds (all the
#     variants Steamless unpacks have it). Only the headers are read, so this is quick even for big games. This finds
#     the real DRM exe, which is often not the one in the folder root (e.g. Binaries\Win64\<Game>-Win64-Shipping.exe)
#  2. Steamless.CLI.exe <exe> writes <exe>.unpacked.exe next to it
#  3. the original is renamed to <exe>.bak (as LuaTools does; <exe>.<time>.bak when a .bak is already there, so an
#     older backup is never overwritten) and the unpacked file takes the exe's name
# Result: { success, files: [{ file, backup, variant }], failed: [{ file, error }], scanned } or
#         { success = false, notPacked = true, scanned } when no exe has SteamStub, or { success = false, error }
. (Join-Path $PSScriptRoot 'common.ps1')

function Invoke-Steamless($cli, $exe) {
    $name = Split-Path $exe -Leaf
    $unpacked = $exe + '.unpacked.exe'
    if (Test-Path -LiteralPath $unpacked) { Remove-Item -LiteralPath $unpacked -Force }

    $run = New-Object System.Diagnostics.ProcessStartInfo $cli
    $run.Arguments = '"' + $exe + '"'
    $run.WorkingDirectory = Split-Path $cli
    $run.UseShellExecute = $false
    $run.CreateNoWindow = $true
    $run.RedirectStandardOutput = $true
    $run.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::Start($run)
    $errorTask = $process.StandardError.ReadToEndAsync()
    $log = $process.StandardOutput.ReadToEnd() + $errorTask.Result
    $process.WaitForExit()
    $lines = @($log -split "`r?`n" | Where-Object { $_ -match '^\[' -and $_ -notmatch 'ExamplePlugin|Loaded plugin:' } | ForEach-Object { $_.Trim() })
    $variant = if ($log -match 'File is packed with (.+?)!') { $Matches[1] } else { '' }

    if (-not (Test-Path -LiteralPath $unpacked)) {
        if ($log -match 'All unpackers failed') { throw 'Steamless could not unpack it (unknown SteamStub variant).' }
        throw $(if ($lines.Count) { $lines[-1] } else { 'Steamless did not unpack the file.' })
    }

    $backup = $exe + '.bak'
    if (Test-Path -LiteralPath $backup) { $backup = $exe + '.' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '.bak' }
    try {
        Move-Item -LiteralPath $exe -Destination $backup
    } catch {
        Remove-Item -LiteralPath $unpacked -Force -ErrorAction SilentlyContinue
        throw ('Could not rename ' + $name + ' (is the game running?): ' + $_.Exception.Message)
    }
    try {
        Move-Item -LiteralPath $unpacked -Destination $exe
    } catch {
        Move-Item -LiteralPath $backup -Destination $exe -ErrorAction SilentlyContinue
        throw ('Could not put the unpacked file in place: ' + $_.Exception.Message)
    }
    return @{ backup = (Split-Path $backup -Leaf); variant = $variant }
}

try {
    $request = Read-Request $args[0]
    $folder = $request.folder
    if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { throw 'The game is not installed (no install folder).' }
    # an online fix with StubDRM64.dll needs the SteamStub exe (with a DRM-free one the controller stops working)
    if (Test-StubDrm $folder) { Out-Result @{ success = $false; stubDrm = $true; error = 'This game has an online fix with StubDRM64.dll, which needs the exe with its DRM, so DRM was not removed.' }; return }
    $cli = $request.steamless
    if (-not $cli -or -not (Test-Path -LiteralPath $cli)) { throw 'Steamless was not found. Open LuaTools once so it downloads Steamless, or put Steamless.CLI.exe (with its Plugins folder) in the plugin''s "steamless" folder.' }

    $root = (Resolve-Path -LiteralPath $folder).ProviderPath.TrimEnd('\')
    $exes = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -Filter '*.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike '*.unpacked.exe' })
    $packed = @($exes | Where-Object { (Get-PeSections $_.FullName) -contains '.bind' })
    if ($packed.Count -eq 0) { Out-Result @{ success = $false; notPacked = $true; scanned = $exes.Count }; return }

    $files = @()
    $failed = @()
    foreach ($exe in $packed) {
        $relative = $exe.FullName.Substring($root.Length).TrimStart('\')
        try {
            $done = Invoke-Steamless $cli $exe.FullName
            $files += @{ file = $relative; backup = $done.backup; variant = $done.variant }
        } catch {
            $failed += @{ file = $relative; error = $_.Exception.Message }
        }
    }
    Out-Result @{ success = ($files.Count -gt 0); files = $files; failed = $failed; scanned = $exes.Count
        error = $(if ($files.Count -eq 0) { $failed[0].file + ': ' + $failed[0].error } else { $null }) }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
