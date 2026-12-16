# LuaTools Tools - helpers dot-sourced by the other scripts in this folder.
# Every script gets one argument: a UTF-8 JSON request file written by main.lua, and prints one JSON line back.
# Keep these files ASCII: Windows PowerShell 5.1 reads scripts without a BOM in the ANSI code page.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

# The output is read in the console code page, so non-ASCII characters are written as \uXXXX
function Out-Result($result) {
    $text = $result | ConvertTo-Json -Compress -Depth 6
    [regex]::Replace($text, '[^\x00-\x7f]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
}

function Read-Request($path) {
    [IO.File]::ReadAllText($path, [Text.Encoding]::UTF8) | ConvertFrom-Json
}

function Write-Utf8($path, $text) {
    [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding $false))
}

# A dialog must not belong to a process that was started hidden (its window would stay invisible), so a script that
# shows one runs itself again in a child process that has no console but is not hidden, and passes on its answer.
# Returns $true in the parent (which should then stop).
function Restart-Visible($scriptPath, $scriptArgs) {
    if ($env:LTT_VISIBLE_CHILD) { return $false }
    $env:LTT_VISIBLE_CHILD = '1'
    $info = New-Object System.Diagnostics.ProcessStartInfo 'powershell.exe'
    $quoted = ($scriptArgs | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $info.Arguments = '-NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "' + $scriptPath + '" ' + $quoted
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $child = [System.Diagnostics.Process]::Start($info)
    # straight to stdout: as function output it would be swallowed by the caller's if (...)
    [Console]::Out.Write($child.StandardOutput.ReadToEnd())
    $child.WaitForExit()
    return $true
}

# an invisible always-on-top window to own a dialog, so the dialog opens in front of Steam
function New-DialogOwner {
    Add-Type -AssemblyName System.Windows.Forms
    $owner = New-Object System.Windows.Forms.Form -Property @{ TopMost = $true; ShowInTaskbar = $false; Opacity = 0; FormBorderStyle = 'None'; StartPosition = 'CenterScreen' }
    $owner.Show()
    $owner.Activate()
    return $owner
}

# Goldberg (gbe_fork) DLLs contain the text "steam_settings" (the folder they read); Valve's steam_api DLLs don't.
function Test-GoldbergDll($path) {
    $bytes = [IO.File]::ReadAllBytes($path)
    return [Text.Encoding]::ASCII.GetString($bytes).Contains('steam_settings')
}

# steam_api.dll / steam_api64.dll anywhere under the game folder (games often keep them in a bin or Plugins folder)
function Find-SteamApiDlls($folder) {
    @(Get-ChildItem -LiteralPath $folder -Recurse -File -Force -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -ieq 'steam_api.dll' -or $_.Name -ieq 'steam_api64.dll' })
}

# section names from the PE header; $null when the file isn't a PE file
function Get-PeSections($path) {
    $stream = $null
    try {
        $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
        $reader = New-Object IO.BinaryReader $stream
        if ($stream.Length -lt 0x40 -or $reader.ReadUInt16() -ne 0x5A4D) { return $null }   # "MZ"
        $stream.Position = 0x3C
        $pe = $reader.ReadInt32()
        if ($pe -le 0 -or $pe + 24 -gt $stream.Length) { return $null }
        $stream.Position = $pe
        if ($reader.ReadUInt32() -ne 0x4550) { return $null }   # "PE\0\0"
        $reader.ReadUInt16() | Out-Null                       # machine
        $count = $reader.ReadUInt16()
        $stream.Position = $pe + 20
        $optionalSize = $reader.ReadUInt16()
        $stream.Position = $pe + 24 + $optionalSize
        $names = @()
        for ($i = 0; $i -lt $count -and $stream.Position + 40 -le $stream.Length; $i++) {
            $names += [Text.Encoding]::ASCII.GetString($reader.ReadBytes(8)).TrimEnd([char]0)
            $stream.Position += 32
        }
        return $names
    } catch {
        return $null
    } finally {
        if ($stream) { $stream.Dispose() }
    }
}


# the PE header's build time stamp; Steamless keeps it, so a DRM .bak and the unpacked exe made from it share it
function Get-PeStamp($path) {
    $stream = $null
    try {
        $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite')
        $reader = New-Object IO.BinaryReader $stream
        $stream.Position = 0x3C
        $stream.Position = $reader.ReadInt32() + 8
        return $reader.ReadUInt32()
    } catch { return $null } finally { if ($stream) { $stream.Dispose() } }
}

# online-fix.me fixes that ship StubDRM64.dll expect the game's SteamStub exe; with a DRM-free exe the controller
# stops working (Avatar Legends). Puts back every exe Remove DRM unpacked, from its .bak, when the .bak still has
# SteamStub (".bind") and the same build stamp (so it's from this game version). The DRM-free exe is kept as
# <exe>.nodrm.bak. Returns @({ file, backup }) relative to the folder.
function Restore-DrmExes($folder) {
    $root = (Resolve-Path -LiteralPath $folder).ProviderPath.TrimEnd('\')
    $restored = @()
    $exes = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force -Filter '*.exe' -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -notlike '*.unpacked.exe' })
    foreach ($exe in $exes) {
        if ((Get-PeSections $exe.FullName) -contains '.bind') { continue }  # still has its DRM
        $stamp = Get-PeStamp $exe.FullName
        if ($null -eq $stamp) { continue }
        $backup = @(Get-ChildItem -LiteralPath $exe.DirectoryName -File -Force -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -like ($exe.Name + '.*bak') -and $_.Name -ne ($exe.Name + '.nodrm.bak') -and
                ($_.Name -eq ($exe.Name + '.bak') -or $_.Name -match '\.\d{8}-\d{6}\.bak$') } |
            Where-Object { (Get-PeSections $_.FullName) -contains '.bind' -and (Get-PeStamp $_.FullName) -eq $stamp } |
            Sort-Object LastWriteTime -Descending) | Select-Object -First 1
        if (-not $backup) { continue }
        $keep = $exe.FullName + '.nodrm.bak'
        if (Test-Path -LiteralPath $keep) { Remove-Item -LiteralPath $keep -Force }
        Move-Item -LiteralPath $exe.FullName -Destination $keep
        try { Move-Item -LiteralPath $backup.FullName -Destination $exe.FullName }
        catch { Move-Item -LiteralPath $keep -Destination $exe.FullName; throw }
        $restored += @{ file = $exe.FullName.Substring($root.Length).TrimStart('\'); backup = $backup.Name }
    }
    return ,$restored
}

function Test-StubDrm($folder) {
    [bool](Get-ChildItem -LiteralPath $folder -Recurse -File -Force -Filter 'StubDRM64.dll' -ErrorAction SilentlyContinue | Select-Object -First 1)
}

# SmokeAPI (DLC unlocker) puts its own steam_api(64).dll in place of the game's
function Test-SmokeApiDll($path) {
    try { return [Diagnostics.FileVersionInfo]::GetVersionInfo($path).ProductName -eq 'SmokeAPI' } catch { return $false }
}

# Valve's own steam_api(64).dll (what a game update or file check puts back) calls itself "Steam Client API".
# Goldberg ("GSE Client API"), CreamAPI and other unlockers that also keep a _o DLL don't, so they never count as
# "an update undid SmokeAPI".
function Test-ValveSteamApi($path) {
    try { return [Diagnostics.FileVersionInfo]::GetVersionInfo($path).ProductName -eq 'Steam Client API' } catch { return $false }
}
