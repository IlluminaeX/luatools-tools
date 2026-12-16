# Downloads a tool the plugin uses from its official GitHub releases and puts it in the plugin's data folder (plugins\luatools-tools-tools), ready to use:
#   goldberg  : Detanup01/gbe_fork, emu-win-release(-vs22).7z  -> goldberg\regular|experimental\x64|x86\steam_api(64).dll
#   smokeapi  : acidicoala/SmokeAPI, SmokeAPI-v*.zip           -> smokeapi\steam_api.dll + steam_api64.dll
#   steamless : atom0s/Steamless, Steamless.v*.zip             -> steamless\Steamless.CLI.exe + Plugins\
# Each folder gets a "version" file with the release tag. Main.lua already looks in these folders first.
# Request: { tool }. Answers { success, started } and continues in the background; progress in jobs\tool-<tool>.json
#   { state: running | done | error, step, bytes, total, version, upToDate, error }.
# The new copy is unpacked next to the old one and only swapped in once it checks out, so a failed download never
# leaves the plugin without a working copy. Test hooks: LTT_TEST_RELEASE (release JSON file), LTT_TEST_ARCHIVE (local archive). .7z needs Windows' own tar (Windows 11) or 7-Zip.
param([string]$requestPath)
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'lt-common.ps1')

$Tools = @{
    goldberg  = @{ repo = 'Detanup01/gbe_fork'; folder = 'goldberg'; pick = { param($assets)
        $win = @($assets | Where-Object { $_.name -match '^emu-win-release.*\.7z$' })
        # vs22 first: the older toolset's runtime is on more PCs
        @($win | Where-Object { $_.name -match 'vs22' }) + @($win | Where-Object { $_.name -notmatch 'vs22' }) | Select-Object -First 1 } }
    smokeapi  = @{ repo = 'acidicoala/SmokeAPI'; folder = 'smokeapi'; pick = { param($assets) $assets | Where-Object { $_.name -match '\.zip$' } | Select-Object -First 1 } }
    steamless = @{ repo = 'atom0s/Steamless'; folder = 'steamless'; pick = { param($assets) $assets | Where-Object { $_.name -match '\.zip$' } | Select-Object -First 1 } }
}

$request = Read-Request $requestPath
$name = [string]$request.tool
$job = 'tool-' + $name
try {
    if (-not $Tools.ContainsKey($name)) { throw 'Unknown tool.' }
    if (Start-Detached $PSCommandPath $requestPath $job) {
        Write-Job $job @{ state = 'running'; step = 'Starting' }
        Out-Result @{ success = $true; started = $true }
        return
    }
} catch {
    if ($env:LTT_DETACHED) { Write-Job $job @{ state = 'error'; error = $_.Exception.Message } }
    else { Out-Result @{ success = $false; error = $_.Exception.Message } }
    return
}

$tool = $Tools[$name]
$target = Join-Path $DataDir $tool.folder
$work = Join-Path $DataDir ($tool.folder + '.download')
$archive = $null

function Expand-Any($file, $dir) {
    New-Item -ItemType Directory -Path $dir -Force | Out-Null
    if ($file -match '\.zip$') { [IO.Compression.ZipFile]::ExtractToDirectory($file, $dir); return } # refuses paths outside $dir
    # .7z: Windows' tar (libarchive, refuses ".." and absolute paths), then 7-Zip
    # (their error output must not throw: common.ps1 sets ErrorActionPreference Stop, which turns stderr into errors)
    $ErrorActionPreference = 'Continue'
    if (-not (Test-Path -LiteralPath $file)) { throw 'GONE' }
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    if (Test-Path -LiteralPath $tar) {
        $null = & $tar -xf $file -C $dir 2>&1
        if ($LASTEXITCODE -eq 0) { return }
        Get-ChildItem -LiteralPath $dir -Force | Remove-Item -Recurse -Force
    }
    if (-not (Test-Path -LiteralPath $file)) { throw 'GONE' }
    foreach ($sz in @((Join-Path $env:ProgramFiles '7-Zip\7z.exe'), (Join-Path ${env:ProgramFiles(x86)} '7-Zip\7z.exe'))) {
        if ($sz -and (Test-Path -LiteralPath $sz)) {
            $null = & $sz x -y ('-o' + $dir) $file 2>&1
            if ($LASTEXITCODE -eq 0) { return }
        }
    }
    if (-not (Test-Path -LiteralPath $file)) { throw 'GONE' }
    throw 'Could not unpack the .7z download: this Windows'' tar can''t open .7z files. Install 7-Zip (7-zip.org) and try again.'
}

# Antivirus: gbe_fork (and sometimes Steamless) is often flagged by Windows Security, which then deletes the download
# or the unpacked DLLs. That is reported as such, with the detection's name, instead of a confusing unpack error.
# Nothing here changes Windows Security; allowing it is the user's choice.
function Find-Quarantine($since, $paths) {
    try {
        foreach ($d in @(Get-MpThreatDetection -ErrorAction Stop | Where-Object { $_.InitialDetectionTime -ge $since })) {
            $hit = @($d.Resources | Where-Object { $r = [string]$_; @($paths | Where-Object { $_ -and $r.IndexOf($_, [StringComparison]::OrdinalIgnoreCase) -ge 0 }).Count })
            if ($hit.Count) {
                $threat = try { (Get-MpThreat -ThreatID $d.ThreatID -ErrorAction Stop).ThreatName } catch { 'a threat' }
                return [string]$threat
            }
        }
    } catch { }
    return $null
}
function Get-QuarantineMessage($threat) {
    'Windows Security deleted the download as "' + $threat + '". Emulators and DRM tools like this are often flagged even when they come from the official page (github.com/' + $tool.repo + '). Only if you trust it: allow it under Windows Security > Virus & threat protection > Protection history, or add the folder ' + $DataDir + ' as an exclusion, then press Download again.'
}
$startedAt = (Get-Date).AddSeconds(-5)

try {
    Write-Job $job @{ state = 'running'; step = 'Looking for the latest release' }
    if ($env:LTT_TEST_RELEASE) { $release = [IO.File]::ReadAllText($env:LTT_TEST_RELEASE) | ConvertFrom-Json } else { # tests: fixed release info
    $release = Invoke-RestMethod -Uri ('https://api.github.com/repos/' + $tool.repo + '/releases/latest') -UserAgent $UserAgent -Headers @{ Accept = 'application/vnd.github+json' } -TimeoutSec 30 }
    $tag = [string]$release.tag_name
    $asset = & $tool.pick @($release.assets)
    if (-not $asset) { throw ('The latest ' + $tool.repo + ' release (' + $tag + ') has no Windows download.') }
    $versionFile = Join-Path $target 'version'
    if ((Test-Path -LiteralPath $versionFile) -and ([IO.File]::ReadAllText($versionFile).Trim() -eq $tag)) {
        Write-Job $job @{ state = 'done'; version = $tag; upToDate = $true }
        return
    }

    # download, with progress, into the data folder (so an exclusion the user sets for it covers the download)
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    $archive = Join-Path $work ('download' + [IO.Path]::GetExtension([string]$asset.name))
    if ($env:LTT_TEST_ARCHIVE) { Copy-Item -LiteralPath $env:LTT_TEST_ARCHIVE -Destination $archive; $bytes = (Get-Item -LiteralPath $archive).Length } else { # tests: a local file
    $web = [Net.HttpWebRequest]::Create([string]$asset.browser_download_url)
    $web.UserAgent = $UserAgent
    $web.Timeout = 30000
    $response = $web.GetResponse()
    $total = $response.ContentLength
    $in = $response.GetResponseStream()
    $out = [IO.File]::Create($archive)
    try {
        $buffer = New-Object byte[] 1048576
        $bytes = 0; $last = [DateTime]::MinValue
        while (($read = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $out.Write($buffer, 0, $read); $bytes += $read
            if (([DateTime]::Now - $last).TotalMilliseconds -gt 500) {
                Write-Job $job @{ state = 'running'; step = 'Downloading'; bytes = $bytes; total = $total; version = $tag }
                $last = [DateTime]::Now
            }
        }
    } finally { $out.Dispose(); $in.Dispose(); $response.Dispose() }
    }
    if ([long]$asset.size -gt 0 -and $bytes -ne [long]$asset.size) { throw ('The download stopped early (' + $bytes + ' of ' + $asset.size + ' bytes).') }

    Write-Job $job @{ state = 'running'; step = 'Unpacking'; version = $tag }
    Start-Sleep -Milliseconds 1500 # Windows Security scans a new file right away; give it the time to act first
    $unpacked = Join-Path $work 'unpacked'
    $ready = Join-Path $work 'ready'
    Expand-Any $archive $unpacked
    New-Item -ItemType Directory -Path $ready -Force | Out-Null

    switch ($name) {
        'goldberg' {
            # the folder that holds regular\ (gbe_fork puts everything under release\)
            $dll = Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter 'steam_api64.dll' |
                Where-Object { $_.Directory.Name -eq 'x64' -and $_.Directory.Parent.Name -eq 'regular' } | Select-Object -First 1
            if (-not $dll) { throw 'The gbe_fork download has no regular\x64\steam_api64.dll.' }
            $root = $dll.Directory.Parent.Parent.FullName
            Get-ChildItem -LiteralPath $root -Force | Move-Item -Destination $ready
            if (-not (Test-GoldbergDll (Join-Path $ready 'regular\x64\steam_api64.dll'))) { throw 'The downloaded steam_api64.dll is not a Goldberg DLL.' }
        }
        'smokeapi' {
            # SmokeAPI ships its DLLs under the names they take in a game (steam_api(64).dll); older or newer
            # releases may name them smoke_api32/64.dll. Each must be a SmokeAPI DLL (version info ProductName).
            $found = @{}
            foreach ($f in Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter '*.dll') {
                if (-not (Test-SmokeApiDll $f.FullName)) { continue }
                $as = if ($f.Name -match '64') { 'steam_api64.dll' } elseif ($f.Name -match '^(steam_api|smoke_api(32)?)\.dll$') { 'steam_api.dll' } else { $null }
                if ($as -and -not $found.ContainsKey($as)) { $found[$as] = $f.FullName }
            }
            if (-not $found.ContainsKey('steam_api64.dll') -or -not $found.ContainsKey('steam_api.dll')) { throw 'The SmokeAPI download doesn''t have both the 32-bit and the 64-bit DLL.' }
            foreach ($as in $found.Keys) { Copy-Item -LiteralPath $found[$as] -Destination (Join-Path $ready $as) }
        }
        'steamless' {
            $cli = Get-ChildItem -LiteralPath $unpacked -Recurse -File -Filter 'Steamless.CLI.exe' | Select-Object -First 1
            if (-not $cli) { throw 'The Steamless download has no Steamless.CLI.exe.' }
            if (-not (Test-Path -LiteralPath (Join-Path $cli.DirectoryName 'Plugins'))) { throw 'The Steamless download has no Plugins folder.' }
            Get-ChildItem -LiteralPath $cli.DirectoryName -Force | Move-Item -Destination $ready
        }
    }
    Write-Utf8 (Join-Path $ready 'version') $tag

    # swap: the old copy goes only once the new one is in place
    Write-Job $job @{ state = 'running'; step = 'Installing'; version = $tag }
    $old = Join-Path $work 'old'
    if (Test-Path -LiteralPath $target) {
        try { Move-Item -LiteralPath $target -Destination $old }
        catch { throw ('Could not replace the old ' + $tool.folder + ' folder (is a game using it right now?): ' + $_.Exception.Message) }
    }
    try { Move-Item -LiteralPath $ready -Destination $target }
    catch {
        if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination $target -ErrorAction SilentlyContinue }
        throw
    }
    # Windows Security can also delete the unpacked DLLs a moment later
    Start-Sleep -Milliseconds 1500
    $key = @{ goldberg = 'regular\x64\steam_api64.dll'; smokeapi = 'steam_api64.dll'; steamless = 'Steamless.CLI.exe' }[$name]
    if (-not (Test-Path -LiteralPath (Join-Path $target $key))) {
        Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue # what's left of the new copy
        if (Test-Path -LiteralPath $old) { Move-Item -LiteralPath $old -Destination $target -ErrorAction SilentlyContinue } # the old one back
        throw 'GONE'
    }
    Write-Job $job @{ state = 'done'; version = $tag; asset = [string]$asset.name }
} catch {
    $message = $_.Exception.Message
    $threat = Find-Quarantine $startedAt @($work, $target, $archive)
    if ($threat) { $message = Get-QuarantineMessage $threat }
    elseif ($message -eq 'GONE') { $message = 'The download disappeared (deleted by an antivirus?). Check Windows Security > Protection history, then press Download again.' }
    Write-Job $job @{ state = 'error'; error = $message; quarantined = [bool]$threat }
} finally {
    if ($archive) { Remove-Item -LiteralPath $archive -Force -ErrorAction SilentlyContinue }
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $requestPath -Force -ErrorAction SilentlyContinue # the copy Start-Detached made
}
