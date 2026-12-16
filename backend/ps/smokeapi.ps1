# DLC unlocker: SmokeAPI (https://github.com/acidicoala/SmokeAPI) in proxy mode, the way SteaMidra and CreamInstaller
# install it. Request: { action: "status" | "install" | "remove", folder, smokeapi (folder with steam_api.dll and
# steam_api64.dll from a SmokeAPI release) }.
#  install: for every steam_api.dll / steam_api64.dll under the game folder, the game's own DLL becomes
#           steam_api_o.dll / steam_api64_o.dll (SmokeAPI loads it from there) and SmokeAPI takes its name.
#           SmokeAPI needs no config: by default it reports every DLC as owned.
#           { success, files: [relative paths], warnings } or { success = false, error, conflict }
#  remove : puts the _o DLLs back and deletes SmokeAPI's config/log files. { success, restored, warnings }
#  status : { success, installed, files, stale } (stale: a Steam update put the real DLL back, so SmokeAPI is gone)
# The _o DLL is always the game's CURRENT real DLL: after a game update the old _o is replaced, never restored over a
# newer DLL (a .bak from an older version broke Avatar Legends with Goldberg).
. (Join-Path $PSScriptRoot 'common.ps1')

function Get-OriginalName($dll) { [IO.Path]::GetFileNameWithoutExtension($dll) + '_o.dll' }

# DLLs whose steam_api was replaced by an online fix LuaTools (or this plugin) recorded: SmokeAPI would chain to the
# fix's DLL, which is untested, so it is refused like Goldberg
function Get-FixedSteamApis($folder) {
    $out = @()
    $fixDir = Join-Path $folder '.luatools-fix'
    if (Test-Path -LiteralPath $fixDir) {
        foreach ($record in Get-ChildItem -LiteralPath $fixDir -Filter '*.json' -File -ErrorAction SilentlyContinue) {
            try {
                $files = ([IO.File]::ReadAllText($record.FullName) | ConvertFrom-Json).files
                $out += @($files | Where-Object { (Split-Path -Leaf $_.relativePath) -match '^steam_api(64)?\.dll$' } | ForEach-Object { $_.relativePath })
            } catch { }
        }
    }
    return $out
}

$request = Read-Request $args[0]
try {
    $folder = [string]$request.folder
    if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { throw 'The game folder was not found. Is the game installed?' }
    $root = (Resolve-Path -LiteralPath $folder).ProviderPath.TrimEnd('\')
    $dlls = @(Find-SteamApiDlls $root)
    $rel = { param($p) $p.Substring($root.Length).TrimStart('\') }

    switch ($request.action) {
        'status' {
            $smoke = @($dlls | Where-Object { Test-SmokeApiDll $_.FullName })
            $stale = @($dlls | Where-Object { (Test-ValveSteamApi $_.FullName) -and (Test-Path -LiteralPath (Join-Path $_.DirectoryName (Get-OriginalName $_.Name))) })
            Out-Result @{ success = $true; installed = ($smoke.Count -gt 0); files = @($smoke | ForEach-Object { & $rel $_.FullName }); stale = ($stale.Count -gt 0) }
            return
        }
        'install' {
            if (-not $dlls.Count) { throw 'This game has no steam_api.dll or steam_api64.dll, so SmokeAPI can''t be installed (the game may not use Steam''s DLC checks, or keeps them elsewhere).' }
            $source = [string]$request.smokeapi
            if (-not $source -or -not (Test-Path -LiteralPath $source)) { throw 'SmokeAPI was not found. Open SteaMidra once, or put a SmokeAPI release''s steam_api.dll and steam_api64.dll in this plugin''s "smokeapi" folder.' }
            $fixed = @(Get-FixedSteamApis $root)
            if ($fixed.Count) { Out-Result @{ success = $false; conflict = 'fix'; error = ('A lua.tools fix replaced ' + ($fixed -join ', ') + '. Revert that fix first: only one thing can replace steam_api.') }; return }
            if (Get-ChildItem -LiteralPath $root -Recurse -File -Force -Filter 'OnlineFix64.dll' -ErrorAction SilentlyContinue | Select-Object -First 1) {
                Out-Result @{ success = $false; conflict = 'fix'; error = 'This game has an online-fix.me fix, which replaces steam_api. Revert it first: only one thing can replace steam_api.' }; return
            }
            foreach ($dll in $dlls) {
                if (Test-GoldbergDll $dll.FullName) { Out-Result @{ success = $false; conflict = 'goldberg'; error = 'Goldberg is applied to this game. Remove Goldberg first (it has its own DLC unlock option on the settings page).' }; return }
            }

            $done = New-Object System.Collections.ArrayList   # @{ dll; original; hadOriginal } for undo
            $warnings = @()
            try {
                foreach ($dll in $dlls) {
                    $is64 = $dll.Name -ieq 'steam_api64.dll'
                    $smokeDll = Join-Path $source $(if ($is64) { 'steam_api64.dll' } else { 'steam_api.dll' })
                    if (-not (Test-Path -LiteralPath $smokeDll)) { throw ('The SmokeAPI folder has no ' + (Split-Path -Leaf $smokeDll) + '.') }
                    $original = Join-Path $dll.DirectoryName (Get-OriginalName $dll.Name)
                    if (Test-SmokeApiDll $dll.FullName) {
                        if (-not (Test-Path -LiteralPath $original)) { $warnings += ((& $rel $dll.FullName) + ' is SmokeAPI but its _o DLL is missing; verify the game files in Steam'); continue }
                        Copy-Item -LiteralPath $smokeDll -Destination $dll.FullName -Force   # refresh SmokeAPI, keep _o
                        continue
                    }
                    # the current DLL is the game's real one (a game update may have put it back over SmokeAPI): it becomes _o
                    $hadOriginal = Test-Path -LiteralPath $original
                    $keep = $null
                    if ($hadOriginal) { $keep = $original + '.old'; Move-Item -LiteralPath $original -Destination $keep -Force }
                    try { Move-Item -LiteralPath $dll.FullName -Destination $original }
                    catch { if ($keep) { Move-Item -LiteralPath $keep -Destination $original -Force }; throw ('Could not rename ' + $dll.Name + ' (is the game running?): ' + $_.Exception.Message) }
                    [void]$done.Add(@{ dll = $dll.FullName; original = $original; keep = $keep })
                    Copy-Item -LiteralPath $smokeDll -Destination $dll.FullName
                }
            } catch {
                $message = $_.Exception.Message
                for ($i = $done.Count - 1; $i -ge 0; $i--) {
                    $d = $done[$i]
                    try {
                        if (Test-Path -LiteralPath $d.dll) { Remove-Item -LiteralPath $d.dll -Force }
                        Move-Item -LiteralPath $d.original -Destination $d.dll
                        if ($d.keep) { Move-Item -LiteralPath $d.keep -Destination $d.original }
                    } catch { $message += ' (could not undo ' + (Split-Path -Leaf $d.dll) + ')' }
                }
                throw $message
            }
            foreach ($d in $done) { if ($d.keep) { Remove-Item -LiteralPath $d.keep -Force -ErrorAction SilentlyContinue } }
            $files = @($dlls | Where-Object { Test-SmokeApiDll $_.FullName } | ForEach-Object { & $rel $_.FullName })
            if (-not $files.Count) { throw ($warnings -join '. ') }
            Out-Result @{ success = $true; files = $files; warnings = $warnings }
            return
        }
        'remove' {
            $restored = 0; $warnings = @()
            foreach ($dll in $dlls) {
                $original = Join-Path $dll.DirectoryName (Get-OriginalName $dll.Name)
                if (-not (Test-Path -LiteralPath $original)) {
                    if (Test-SmokeApiDll $dll.FullName) { $warnings += ((& $rel $dll.FullName) + ' has no _o DLL to put back; verify the game files in Steam') }
                    continue
                }
                if (Test-SmokeApiDll $dll.FullName) {
                    try { Remove-Item -LiteralPath $dll.FullName -Force } catch { throw ('Could not remove SmokeAPI from ' + $dll.Name + ' (is the game running?): ' + $_.Exception.Message) }
                    Move-Item -LiteralPath $original -Destination $dll.FullName
                    $restored++
                } else {
                    # a Steam update already put the real DLL back; the _o is an older copy, so it is just deleted
                    Remove-Item -LiteralPath $original -Force
                }
                foreach ($extra in 'SmokeAPI.config.json', 'SmokeAPI.log.log', 'SmokeAPI.log') {
                    $p = Join-Path $dll.DirectoryName $extra
                    if (Test-Path -LiteralPath $p) { Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue }
                }
            }
            if (-not $restored -and -not $warnings.Count) { Out-Result @{ success = $true; restored = 0; warnings = @('SmokeAPI was not installed in this game') }; return }
            Out-Result @{ success = ($restored -gt 0); restored = $restored; warnings = $warnings; error = $(if ($restored) { $null } else { $warnings -join '. ' }) }
            return
        }
        default { throw 'Unknown action.' }
    }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
