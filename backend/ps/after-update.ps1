# What a game update undid in a game folder, so the frontend can put it back (or ask). Request: { folder }
# Answer: { success, smoke, fixes: [{ fixId, changed: [relative paths] }] }
#  smoke: a steam_api(64)_o.dll is there and steam_api(64).dll is Valve's again (Steam put the real DLL back);
#         another unlocker that keeps a _o DLL (CreamAPI, Goldberg in proxy layout) doesn't count
#  fixes: lua.tools / LuaTools fix records (<game>\.luatools-fix\*.json) with files that are gone or no longer the
#         ones the fix wrote (hashAfter). OnlineFix.ini is skipped (online-fix.me rewrites it on the first launch),
#         and files that can't be read (antivirus) are not counted.
# Goldberg is checked in main.lua (it keeps the record). Read-only: nothing is changed here.
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'lt-common.ps1')

$request = Read-Request $args[0]
try {
    $folder = [string]$request.folder
    if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { Out-Result @{ success = $true; smoke = $false; fixes = @() }; return }
    $root = (Resolve-Path -LiteralPath $folder).ProviderPath.TrimEnd('\')

    $smoke = $false
    foreach ($dll in @(Find-SteamApiDlls $root)) {
        $original = Join-Path $dll.DirectoryName ([IO.Path]::GetFileNameWithoutExtension($dll.Name) + '_o.dll')
        if ((Test-Path -LiteralPath $original) -and (Test-ValveSteamApi $dll.FullName)) { $smoke = $true; break }
    }

    $fixes = @()
    $fixDir = Join-Path $root '.luatools-fix'
    if (Test-Path -LiteralPath $fixDir -PathType Container) {
        foreach ($file in @(Get-ChildItem -LiteralPath $fixDir -Filter '*.json' -File)) {
            try { $record = [IO.File]::ReadAllText($file.FullName) | ConvertFrom-Json } catch { continue }
            if (-not $record.fixId) { continue }
            $changed = @($record.files | Where-Object {
                $item = $_
                if (-not $item.relativePath -or -not $item.hashAfter) { return $false }
                if ((Split-Path -Leaf $item.relativePath) -eq 'OnlineFix.ini') { return $false }
                $target = Join-Path $root ($item.relativePath.Replace('/', '\'))
                if (-not (Test-Path -LiteralPath $target)) { return $true }
                try { return (Get-Sha256 $target) -ne $item.hashAfter } catch { return $false }
            } | ForEach-Object { $_.relativePath })
            if ($changed.Count) { $fixes += @{ fixId = [string]$record.fixId; changed = $changed } }
        }
    }
    Out-Result @{ success = $true; smoke = $smoke; fixes = @($fixes) }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
