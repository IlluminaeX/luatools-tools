# Applies Goldberg (gbe_fork) to a game folder, in the emulator's "regular" mode (the steam_api DLL is replaced).
# Request: { appid, folder, achievements: [{ name, displayName, description, hidden, image }], options, emu }
#   options: { build = "regular" | "experimental", overlay, unlockDlc, achievements, offline }
#   emu: { regular_x64, regular_x86, experimental_x64, experimental_x86 } paths of the emulator DLLs (main.lua finds them)
# For every steam_api.dll / steam_api64.dll under the folder:
#   - the game's own DLL is copied to <dll>.bak first. If a .bak is already there it is replaced: the DLL in the folder
#     is the current game version, an older .bak may be from before a game update. A DLL that already is Goldberg
#     (applied by this plugin, SteaMidra, LuaTools...) is never backed up, its .bak is kept as it is.
#   - steam_settings\ next to it gets: steam_appid.txt, steam_interfaces.txt (interface versions read from the game's
#     own DLL, needed by old games), configs.app.ini (DLC unlock), configs.main.ini, configs.overlay.ini (experimental
#     overlay) and achievements.json (from Steam's own achievement list for the game).
#   - steam_settings\luatools-tools.txt marks a folder this plugin created, so Remove Goldberg deletes only those. In a
#     steam_settings folder made by another tool, only the files missing from it are added.
# Your name, Steam ID, language and avatar are not written per game: gbe_fork reads them from %APPDATA%\GSE Saves\settings.
. (Join-Path $PSScriptRoot 'common.ps1')

$INTERFACE_PATTERN = '(?:SteamClient|SteamGameServerStats|SteamGameServer|SteamUser|SteamFriends|SteamUtils|SteamMatchMakingServers|SteamMatchMaking|STEAMUSERSTATS_INTERFACE_VERSION|STEAMAPPS_INTERFACE_VERSION|SteamNetworkingMessages|SteamNetworkingSockets|SteamNetworkingUtils|SteamNetworking|STEAMREMOTESTORAGE_INTERFACE_VERSION|STEAMSCREENSHOTS_INTERFACE_VERSION|STEAMHTTP_INTERFACE_VERSION|SteamController|STEAMUGC_INTERFACE_VERSION|STEAMAPPLIST_INTERFACE_VERSION|STEAMMUSIC_INTERFACE_VERSION|STEAMMUSICREMOTE_INTERFACE_VERSION|STEAMHTMLSURFACE_INTERFACE_VERSION_|STEAMINVENTORY_INTERFACE_V|STEAMVIDEO_INTERFACE_V|SteamMasterServerUpdater|SteamParentalSettings|SteamInput|SteamParties|SteamRemotePlay|SteamGameSearch|STEAMTIMELINE_INTERFACE_V)\d{3}'
$MARKER = 'luatools-tools.txt'

try {
    $request = Read-Request $args[0]
    $folder = $request.folder
    $appid = [int]$request.appid
    $options = $request.options
    if (-not $folder -or -not (Test-Path -LiteralPath $folder -PathType Container)) { throw 'The game folder was not found. Is the game installed?' }
    if ($appid -le 0) { throw 'Unknown app id.' }

    $dlls = Find-SteamApiDlls $folder
    if (-not $dlls.Count) { throw 'This game has no steam_api.dll or steam_api64.dll, so Goldberg''s regular mode can''t be applied to it.' }
    # SmokeAPI's DLL would be taken for the game's own and backed up as such
    if (@($dlls | Where-Object { Test-SmokeApiDll $_.FullName }).Count) { throw 'The DLC unlocker (SmokeAPI) is installed in this game. Remove it first (REMOVE DLC UNLOCK): only one thing can replace steam_api.' }

    $build = if ($options.build -eq 'experimental') { 'experimental' } else { 'regular' }
    $overlay = $build -eq 'experimental' -and $options.overlay
    $warnings = New-Object System.Collections.ArrayList
    $done = New-Object System.Collections.ArrayList
    $usedBuilds = @{}

    # achievements.json, the same for every steam_settings folder (icons are only fetched when the overlay can show them)
    $achievements = @($request.achievements | Where-Object { $_ -and $_.name })

    foreach ($dll in $dlls) {
        $path = $dll.FullName
        $arch = if ($dll.Name -ieq 'steam_api64.dll') { 'x64' } else { 'x86' }
        $source = $request.emu.($build + '_' + $arch)
        $sourceBuild = $build
        if (-not $source -or -not (Test-Path -LiteralPath $source)) {
            $other = if ($build -eq 'regular') { 'experimental' } else { 'regular' }
            $source = $request.emu.($other + '_' + $arch)
            $sourceBuild = $other
            if (-not $source -or -not (Test-Path -LiteralPath $source)) { throw ('No Goldberg ' + $arch + ' DLL was found. Open SteaMidra or LuaTools'' SteamAutoCrack once so it downloads gbe_fork, or put a gbe_fork release in the plugin''s "goldberg" folder.') }
            [void]$warnings.Add('No ' + $build + ' ' + $arch + ' build found, used the ' + $other + ' one.')
        }
        $usedBuilds[$sourceBuild] = $true

        $backup = $path + '.bak'
        $original = $null
        if (Test-GoldbergDll $path) {
            if (Test-Path -LiteralPath $backup) { $original = $backup }
            else { [void]$warnings.Add($dll.Name + ' was already Goldberg and has no backup of the original. To get it back, verify the game files in Steam.') }
        } else {
            try { Copy-Item -LiteralPath $path -Destination $backup -Force }
            catch { throw ('Could not back up ' + $dll.Name + ': ' + $_.Exception.Message) }
            $original = $backup
        }

        $interfaces = @()
        if ($original -and -not (Test-GoldbergDll $original)) {
            $text = [Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($original))
            $interfaces = @([regex]::Matches($text, $INTERFACE_PATTERN) | ForEach-Object { $_.Value } | Sort-Object -Unique)
        }

        try { Copy-Item -LiteralPath $source -Destination $path -Force }
        catch { throw ('Could not replace ' + $dll.Name + ' (is the game running?): ' + $_.Exception.Message) }

        $settings = Join-Path $dll.DirectoryName 'steam_settings'
        $existed = Test-Path -LiteralPath $settings
        $owned = (-not $existed) -or (Test-Path -LiteralPath (Join-Path $settings $MARKER))
        New-Item -ItemType Directory -Force -Path $settings | Out-Null
        if (-not $existed) { Write-Utf8 (Join-Path $settings $MARKER) ("Made by LuaTools Tools (Millennium plugin). Remove Goldberg deletes this folder.`r`n") }
        if (-not $owned) { [void]$warnings.Add('Kept the existing steam_settings folder in ' + $dll.DirectoryName + ' (made by another tool); only missing files were added.') }

        # writes a file when this plugin owns the folder, or when it isn't there yet
        $put = {
            param($name, $text)
            $file = Join-Path $settings $name
            if ($owned -or -not (Test-Path -LiteralPath $file)) { Write-Utf8 $file $text }
        }

        & $put 'steam_appid.txt' ([string]$appid)
        if ($interfaces.Count) { & $put 'steam_interfaces.txt' (($interfaces -join "`r`n") + "`r`n") }
        & $put 'configs.app.ini' ("[app::dlcs]`r`n# 1 = report every DLC as owned`r`nunlock_all=" + $(if ($options.unlockDlc) { '1' } else { '0' }) + "`r`n")
        $main = "[main::general]`r`nnew_app_ticket=1`r`ngc_token=1`r`nenable_account_avatar=1`r`n"
        if ($options.offline) { $main += "`r`n[main::connectivity]`r`noffline=1`r`n" }
        & $put 'configs.main.ini' $main
        $overlayFile = Join-Path $settings 'configs.overlay.ini'
        if ($overlay) { & $put 'configs.overlay.ini' "[overlay::general]`r`nenable_experimental_overlay=1`r`n" }
        elseif ($owned -and (Test-Path -LiteralPath $overlayFile)) { Remove-Item -LiteralPath $overlayFile -Force }

        if ($options.achievements -and $achievements.Count) {
            $images = Join-Path $settings 'achievement_images'
            $client = $null
            if ($overlay -and ($owned -or -not (Test-Path -LiteralPath (Join-Path $settings 'achievements.json')))) {
                New-Item -ItemType Directory -Force -Path $images | Out-Null
                [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
                $client = New-Object Net.WebClient
            }
            $list = foreach ($a in $achievements) {
                $icon = ''
                if ($client -and $a.image -match '^https://[a-z0-9.-]*steamstatic\.com/') {
                    $file = ($a.name -replace '[^A-Za-z0-9_.-]', '_') + '.jpg'
                    try {
                        if (-not (Test-Path -LiteralPath (Join-Path $images $file))) { $client.DownloadFile($a.image, (Join-Path $images $file)) }
                        $icon = 'achievement_images/' + $file
                    } catch { }
                }
                [ordered]@{ name = [string]$a.name; displayName = [string]$a.displayName; description = [string]$a.description; hidden = $(if ($a.hidden) { '1' } else { '0' }); icon = $icon; icongray = $icon }
            }
            & $put 'achievements.json' (ConvertTo-Json -InputObject @($list) -Depth 3)
        }
        [void]$done.Add($path)
    }

    Out-Result @{ success = $true; dlls = @($done); build = (@($usedBuilds.Keys) -join ', '); achievements = $(if ($options.achievements) { $achievements.Count } else { 0 }); overlay = $overlay; warnings = @($warnings) }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
