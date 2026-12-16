# lua.tools fixes (online fixes, generic cracks), applied the way the LuaTools app applies them so the app and this
# plugin can each revert what the other applied.
# Request: { action: "list" | "install" | "revert", appid, folder, fixId, gameName, force, reapply }
#  list   : public list from lua.tools/api/denuvo/fixes + which of them are applied in this folder
#           { success, name, fixes: [{ id, title, description, tags: [{ name, color }], file, date }], applied: [ids], signedIn }
#  install: starts itself in the background and answers { success, started }. The background run asks
#           lua.tools/api/denuvo/download?fix=<id>&slot=fix (needs the sign-in) for a link, downloads the zip and
#           extracts it into the game folder. Progress: jobs\fix-<appid>.json
#           { state: running | done | error, step, bytes, total, fixId, files, error }
#  install with reapply: the fix is already applied but a game update replaced some of its files. The fix is
#           written again; files the update left alone keep their record entry and original backup, files the update
#           replaced are backed up again (the new game version is what a revert should put back).
#  revert : puts the replaced files back and deletes the added ones, if they are still the ones the fix put there
#           (else { success = false, conflicts }; force = true reverts anyway)
# LuaTools' format: <game>\.luatools-fix\<id with ':' -> '_'>.json { appId, fixId, appliedAt, files: [{ relativePath,
# action: added | modified, backupPath (relative to .luatools-fix, "<id>/<path>.bak"), hashAfter, hashBefore }] }
# (SHA-256), and an entry in %APPDATA%\LuaToolsGui\applied-fixes.json { entries: [{ appId, fixId, gameName,
# installDir, appliedAt, fileCount }] }.
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'lt-common.ps1')

$IndexFile = Join-Path $env:APPDATA 'LuaToolsGui\applied-fixes.json'
if ($env:LTT_TEST_INDEX) { $IndexFile = $env:LTT_TEST_INDEX } # tests use a copy, never the app's real index

function Get-SafeId($fixId) { $fixId -replace '[:\\/*?"<>|]', '_' }

function Get-AppliedIds($folder) {
    $dir = Join-Path $folder '.luatools-fix'
    if (-not (Test-Path -LiteralPath $dir)) { return @() }
    @(Get-ChildItem -LiteralPath $dir -Filter '*.json' -File | ForEach-Object {
        try { ([IO.File]::ReadAllText($_.FullName) | ConvertFrom-Json).fixId } catch { }
    } | Where-Object { $_ })
}

function Update-Index($appid, $fixId, $entry) {
    if (-not (Test-Path -LiteralPath (Split-Path $IndexFile))) { return }
    $entries = @()
    if (Test-Path -LiteralPath $IndexFile) {
        try { $entries = @(([IO.File]::ReadAllText($IndexFile) | ConvertFrom-Json).entries) } catch { $entries = @() }
    }
    $entries = @($entries | Where-Object { $_ -and -not ([string]$_.appId -eq [string]$appid -and $_.fixId -eq $fixId) })
    if ($entry) { $entries += $entry }
    Write-Utf8 $IndexFile ((@{ entries = $entries } | ConvertTo-Json -Depth 5))
}

function Join-Rel($root, $rel) { Join-Path $root ($rel.Replace('/', '\')) }

$requestPath = $args[0]
$request = Read-Request $requestPath
$appid = [string]$request.appid
if ($appid -notmatch '^\d+$') { Out-Result @{ success = $false; error = 'Unknown app id.' }; return }
$folder = [string]$request.folder
$job = 'fix-' + $appid

try {
    switch ($request.action) {
        'list' {
            # lua.tools answers 404 for a game it has no entry for: that is "no fixes", not an error
            try { $data = Invoke-Json ($Site + '/api/denuvo/fixes?appid=' + $appid) }
            catch {
                $status = $null
                try { $status = [int]$_.Exception.Response.StatusCode } catch { }
                if ($status -ne 404 -and $_.Exception.Message -notmatch '\(404\)') { throw }
                $data = [pscustomobject]@{ name = ''; fixes = @() }
            }
            $fixes = @($data.fixes | Where-Object { $_.hasFix } | ForEach-Object {
                [ordered]@{
                    id = $_.id; title = $_.title; description = $_.description; file = $_.fixFilename
                    tags = @($_.tags | ForEach-Object { @{ name = $_.name; color = $_.color } })
                    date = $(if ($_.createdAt -and $_.createdAt -notlike '1970*') { $_.createdAt } else { '' })
                }
            })
            $applied = if ($folder -and (Test-Path -LiteralPath $folder)) { Get-AppliedIds $folder } else { @() }
            Out-Result @{ success = $true; name = $data.name; fixes = $fixes; applied = @($applied); signedIn = [bool](Read-Session) }
            return
        }
        'revert' {
            $fixId = [string]$request.fixId
            $fixDir = Join-Path $folder '.luatools-fix'
            $recordPath = Join-Path $fixDir ((Get-SafeId $fixId) + '.json')
            if (-not (Test-Path -LiteralPath $recordPath)) { throw 'This fix has no LuaTools record in the game folder, so there is nothing to revert.' }
            $record = [IO.File]::ReadAllText($recordPath) | ConvertFrom-Json
            # a file that can't be read (antivirus blocks fix DLLs now and then) can't be checked; it is reverted anyway
            $unchecked = @()
            $conflicts = @($record.files | Where-Object {
                $file = $_
                $target = Join-Rel $folder $file.relativePath
                if (-not (Test-Path -LiteralPath $target) -or -not $file.hashAfter) { return $false }
                # online-fix.me's fix rewrites its own OnlineFix.ini on the first launch (adds [Hashes]): not a conflict
                if ((Split-Path -Leaf $file.relativePath) -eq 'OnlineFix.ini') { return $false }
                try { return (Get-Sha256 $target) -ne $file.hashAfter } catch { $script:unchecked += $file.relativePath; return $false }
            } | ForEach-Object { $_.relativePath })
            if ($conflicts.Count -and -not $request.force) {
                Out-Result @{ success = $false; conflicts = $conflicts; error = ($conflicts.Count.ToString() + ' file(s) changed since the fix was applied (a game update?): ' + ($conflicts -join ', ')) }
                return
            }
            $restored = 0; $deleted = 0; $problems = @()
            foreach ($f in $record.files) {
                $target = Join-Rel $folder $f.relativePath
                try {
                    if ($f.action -eq 'modified') {
                        $backup = if ($f.backupPath) { Join-Rel $fixDir $f.backupPath } else { $null }
                        if ($backup -and (Test-Path -LiteralPath $backup)) { Copy-Item -LiteralPath $backup -Destination $target -Force; $restored++ }
                        else { $problems += ($f.relativePath + ': backup missing') }
                    } elseif (Test-Path -LiteralPath $target) {
                        Remove-Item -LiteralPath $target -Force; $deleted++
                    }
                } catch { $problems += ($f.relativePath + ': ' + $_.Exception.Message) }
            }
            if ($problems.Count) { throw ('Could not revert everything (is the game running?): ' + ($problems -join '; ')) }
            $backupDir = Join-Path $fixDir (Get-SafeId $fixId)
            if (Test-Path -LiteralPath $backupDir) { Remove-Item -LiteralPath $backupDir -Recurse -Force }
            Remove-Item -LiteralPath $recordPath -Force
            if (-not (Get-ChildItem -LiteralPath $fixDir -Force)) { Remove-Item -LiteralPath $fixDir -Force }
            Update-Index $appid $fixId $null
            Out-Result @{ success = $true; restored = $restored; deleted = $deleted; unchecked = @($unchecked) }
            return
        }
        'install' { }
        default { throw 'Unknown action.' }
    }

    # ---- install
    $fixId = [string]$request.fixId
    if (-not $fixId) { throw 'No fix given.' }
    if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { throw 'The game is not installed (no install folder).' }
    if (-not $request.reapply -and (Get-AppliedIds $folder) -contains $fixId) { throw 'This fix is already applied. Revert it first.' }
    # fixes often replace steam_api; over SmokeAPI the revert would put SmokeAPI back without its _o DLL
    if (@(Find-SteamApiDlls $folder | Where-Object { Test-SmokeApiDll $_.FullName }).Count) { throw 'The DLC unlocker (SmokeAPI) is installed in this game. Remove it first (REMOVE DLC UNLOCK), then install the fix.' }
    if (Start-Detached $PSCommandPath $requestPath $job) {
        Write-Job $job @{ state = 'running'; step = 'Starting'; fixId = $fixId }
        Out-Result @{ success = $true; started = $true }
        return
    }
} catch {
    if ($env:LTT_DETACHED) { Write-Job $job @{ state = 'error'; fixId = [string]$request.fixId; error = $_.Exception.Message } }
    else { Out-Result @{ success = $false; error = $_.Exception.Message } }
    return
}

# ---- background part of install
$zipPath = Join-Path $env:TEMP ('ltt-fix-' + [guid]::NewGuid().ToString('N') + '.zip')
$zip = $null
$done = New-Object System.Collections.ArrayList
$safe = Get-SafeId $fixId
$fixDir = Join-Path $folder '.luatools-fix'
$reapply = [bool]$request.reapply
# reapply: the record as it was, by path; entries for files the update left alone are kept as they are
$old = @{}
$oldRecordPath = Join-Path $fixDir ($safe + '.json')
if ($reapply -and (Test-Path -LiteralPath $oldRecordPath)) {
    try { foreach ($f in @(([IO.File]::ReadAllText($oldRecordPath) | ConvertFrom-Json).files)) { if ($f.relativePath) { $old[[string]$f.relativePath] = $f } } } catch { $old = @{} }
}
$kept = @{} # paths whose old entry was kept: never undone on failure (they already held the fix's file)
try {
  if ($env:LTT_TEST_ZIP) {
    Copy-Item -LiteralPath $env:LTT_TEST_ZIP -Destination $zipPath # tests: a local zip instead of the download
  } else {
    Write-Job $job @{ state = 'running'; step = 'Getting the download link'; fixId = $fixId }
    $token = Get-AccessToken
    try {
        $link = Invoke-Json ($Site + '/api/denuvo/download?fix=' + [uri]::EscapeDataString($fixId) + '&slot=fix') @{ Authorization = 'Bearer ' + $token }
    } catch {
        $code = $_.Exception.Response.StatusCode.value__
        if ($code -eq 401) { throw 'lua.tools did not accept the sign-in. Sign in again on the plugin''s settings page.' }
        throw ('lua.tools refused the download (' + $code + '): ' + $_.ErrorDetails.Message)
    }
    if (-not $link.url) { throw 'lua.tools gave no download link.' }

    # download, reporting progress about twice a second
    $web = [Net.HttpWebRequest]::Create([string]$link.url)
    $web.UserAgent = $UserAgent
    $web.Timeout = 30000
    $response = $web.GetResponse()
    $total = $response.ContentLength
    $in = $response.GetResponseStream()
    $out = [IO.File]::Create($zipPath)
    try {
        $buffer = New-Object byte[] 1048576
        $bytes = 0; $last = [DateTime]::MinValue
        while (($read = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $out.Write($buffer, 0, $read); $bytes += $read
            if (([DateTime]::Now - $last).TotalMilliseconds -gt 500) {
                Write-Job $job @{ state = 'running'; step = 'Downloading'; bytes = $bytes; total = $total; fixId = $fixId }
                $last = [DateTime]::Now
            }
        }
    } finally { $out.Dispose(); $in.Dispose(); $response.Dispose() }
  }

    Write-Job $job @{ state = 'running'; step = 'Extracting'; fixId = $fixId }
    $zip = [IO.Compression.ZipFile]::OpenRead($zipPath)
    $entries = @($zip.Entries | Where-Object { $_.Name })
    if (-not $entries.Count) { throw 'The fix archive is empty.' }
    $names = @($entries | ForEach-Object { $_.FullName.Replace('\', '/').TrimStart('/') })
    foreach ($n in $names) { if ($n -match '(^|/)\.\.(/|$)' -or $n -match '^[A-Za-z]:') { throw ('Unsafe path in the archive: ' + $n) } }
    # a zip that wraps everything in one folder the game doesn't have: extract that folder's contents
    $prefix = ''
    $tops = @($names | ForEach-Object { if ($_.Contains('/')) { $_.Split('/')[0] } else { '' } } | Select-Object -Unique)
    if ($tops.Count -eq 1 -and $tops[0] -and -not (Test-Path -LiteralPath (Join-Path $folder $tops[0]))) { $prefix = $tops[0] + '/' }

    for ($i = 0; $i -lt $entries.Count; $i++) {
        $rel = $names[$i].Substring($prefix.Length)
        if ((Split-Path -Leaf $rel) -like 'OnlineFix*.url') { continue } # online-fix.me's web shortcut: not needed
        $target = Join-Rel $folder $rel
        $item = [ordered]@{ relativePath = $rel; action = 'added'; backupPath = $null; hashAfter = $null; hashBefore = $null }
        $was = $old[$rel]
        $same = $false
        if ($was -and $was.hashAfter -and (Test-Path -LiteralPath $target)) { try { $same = (Get-Sha256 $target) -eq $was.hashAfter } catch { $same = $false } }
        if ($same) {
            # still the fix's file: keep how it was recorded (its backup is the real original)
            $item.action = [string]$was.action; $item.backupPath = $was.backupPath; $item.hashBefore = $was.hashBefore
            $kept[$rel] = $true
        } elseif (Test-Path -LiteralPath $target) {
            $item.action = 'modified'
            $item.hashBefore = Get-Sha256 $target
            $item.backupPath = $safe + '/' + $rel + '.bak'
            $backup = Join-Rel $fixDir $item.backupPath
            New-Item -ItemType Directory -Path (Split-Path $backup) -Force | Out-Null
            Copy-Item -LiteralPath $target -Destination $backup -Force
        } else {
            New-Item -ItemType Directory -Path (Split-Path $target) -Force | Out-Null
        }
        [void]$done.Add($item)
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[$i], $target, $true)
        $item.hashAfter = Get-Sha256 $target
    }

    # reapply: entries of the old record the archive no longer has stay in the record, so a revert still handles them
    foreach ($rel in @($old.Keys)) {
        if (-not @($done | Where-Object { $_.relativePath -eq $rel }).Count) { [void]$done.Add($old[$rel]); $kept[$rel] = $true }
    }
    if (-not (Test-Path -LiteralPath $fixDir)) { New-Item -ItemType Directory -Path $fixDir -Force | Out-Null } # fixes that only add files
    $record = [ordered]@{ appId = [long]$appid; fixId = $fixId; appliedAt = [DateTimeOffset]::UtcNow.ToString('o'); files = @($done) }
    Write-Utf8 (Join-Path $fixDir ($safe + '.json')) ($record | ConvertTo-Json -Depth 5)
    Update-Index $appid $fixId ([ordered]@{ appId = [long]$appid; fixId = $fixId; gameName = [string]$request.gameName; installDir = $folder; appliedAt = $record.appliedAt; fileCount = $done.Count })
    # a fix that adds StubDRM64.dll needs the SteamStub exe: put back any exe Remove DRM unpacked (not part of the record)
    $drm = @{}
    if (@($done | Where-Object { (Split-Path -Leaf $_.relativePath) -eq 'StubDRM64.dll' }).Count) {
        try { $drm.restoredDrm = @(Restore-DrmExes $folder | ForEach-Object { $_.file }) }
        catch { $drm.drmError = 'Could not put the DRM exe back (is the game running?): ' + $_.Exception.Message }
    }
    Write-Job $job (@{ state = 'done'; fixId = $fixId; files = $done.Count } + $drm)
} catch {
    $message = $_.Exception.Message
    # undo whatever was already written, newest first
    for ($i = $done.Count - 1; $i -ge 0; $i--) {
        $item = $done[$i]
        if ($kept[[string]$item.relativePath]) { continue }
        $target = Join-Rel $folder $item.relativePath
        try {
            if ($item.action -eq 'modified') { Copy-Item -LiteralPath (Join-Rel $fixDir $item.backupPath) -Destination $target -Force }
            elseif (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force }
        } catch { $message += ' (could not undo ' + $item.relativePath + ')' }
    }
    $backupDir = Join-Path $fixDir $safe
    # reapply: the folder still holds the original backups the old record points to
    if (-not $reapply -and (Test-Path -LiteralPath $backupDir)) { Remove-Item -LiteralPath $backupDir -Recurse -Force -ErrorAction SilentlyContinue }
    if ((Test-Path -LiteralPath $fixDir) -and -not (Get-ChildItem -LiteralPath $fixDir -Force)) { Remove-Item -LiteralPath $fixDir -Force }
    Write-Job $job @{ state = 'error'; fixId = $fixId; error = $message }
} finally {
    if ($zip) { $zip.Dispose() }
    Remove-Item -LiteralPath $zipPath -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $requestPath -Force -ErrorAction SilentlyContinue # the copy Start-Detached made
}
