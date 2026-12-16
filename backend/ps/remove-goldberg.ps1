# Removes Goldberg from a game folder. Request: { folder }.
# Every steam_api.dll / steam_api64.dll that is Goldberg and has a <dll>.bak that is the game's own DLL gets that
# backup back. steam_settings folders this plugin made (they hold luatools-tools.txt) are deleted; others are kept.
. (Join-Path $PSScriptRoot 'common.ps1')
$MARKER = 'luatools-tools.txt'

try {
    $request = Read-Request $args[0]
    $folder = $request.folder
    if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { throw 'The game folder was not found. Is the game installed?' }

    $restored = 0
    $removedSettings = 0
    $warnings = New-Object System.Collections.ArrayList
    foreach ($dll in (Find-SteamApiDlls $folder)) {
        $path = $dll.FullName
        if (Test-GoldbergDll $path) {
            $backup = $path + '.bak'
            if ((Test-Path -LiteralPath $backup) -and -not (Test-GoldbergDll $backup)) {
                try { Copy-Item -LiteralPath $backup -Destination $path -Force }
                catch { throw ('Could not restore ' + $dll.Name + ' (is the game running?): ' + $_.Exception.Message) }
                Remove-Item -LiteralPath $backup -Force
                $restored++
            } else {
                [void]$warnings.Add($dll.Name + ' has no backup of the original. Verify the game files in Steam to get it back.')
            }
        }
        $settings = Join-Path $dll.DirectoryName 'steam_settings'
        if (Test-Path -LiteralPath (Join-Path $settings $MARKER)) {
            Remove-Item -LiteralPath $settings -Recurse -Force
            $removedSettings++
        }
    }
    if (-not $restored -and -not $removedSettings -and -not $warnings.Count) { throw 'Goldberg is not applied to this game.' }
    Out-Result @{ success = $true; restored = $restored; removedSettings = $removedSettings; warnings = @($warnings) }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
