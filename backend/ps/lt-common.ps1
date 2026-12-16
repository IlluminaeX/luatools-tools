# LuaTools Tools - lua.tools account and job helpers, dot-sourced after common.ps1.
# lua.tools signs in through its Supabase project (db.lua.tools) with Discord, the same way the LuaTools app does:
# PKCE, redirect to http://localhost:53789/callback (the address lua.tools allows), then the session's access token
# goes to lua.tools/api/... as "Authorization: Bearer". This plugin keeps its OWN session (signed in separately), so it
# never touches the app's login. The session is stored encrypted for the current Windows user (DPAPI).
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.Web
Add-Type -AssemblyName System.IO.Compression.FileSystem
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$PluginDir = Split-Path (Split-Path $PSScriptRoot)
# what the plugin writes lives in Steam\millennium\plugins\luatools-tools-tools, next to the plugin: the same folder
# main.lua uses (DATA_DIR)
$DataDir = if ($env:LTT_DATA_DIR) { $env:LTT_DATA_DIR } else { Join-Path (Split-Path $PluginDir) 'luatools-tools-tools' }
if (-not (Test-Path -LiteralPath $DataDir)) { New-Item -ItemType Directory -Path $DataDir -Force | Out-Null }
$SessionFile = Join-Path $DataDir 'lua-tools-session.dat'
$JobsDir = Join-Path $DataDir 'jobs'
$Supabase = 'https://db.lua.tools'
$Site = 'https://lua.tools'
$Redirect = 'http://localhost:53789/callback'
$UserAgent = 'LuaTools-Tools (Millennium plugin)'

function ConvertFrom-Base64Url($text) {
    $s = $text.Replace('-', '+').Replace('_', '/')
    switch ($s.Length % 4) { 2 { $s += '==' } 3 { $s += '=' } }
    [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($s))
}

function ConvertTo-Base64Url([byte[]]$bytes) {
    [Convert]::ToBase64String($bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_')
}

# The Supabase "anon" key is a public client key (every lua.tools page and the app carry it). It is read from the
# installed LuaTools app each time, so it follows the app if lua.tools changes it.
function Get-AnonKey {
    $dll = Join-Path $env:LOCALAPPDATA 'LuaTools\current\LuaTools.dll'
    if (-not (Test-Path -LiteralPath $dll)) { throw 'The LuaTools app was not found. It is needed for lua.tools sign-in.' }
    $bytes = [IO.File]::ReadAllBytes($dll)
    foreach ($offset in 0, 1) {
        $text = [Text.Encoding]::Unicode.GetString($bytes, $offset, $bytes.Length - $offset)
        foreach ($m in [regex]::Matches($text, 'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}')) {
            try {
                $claims = ConvertFrom-Base64Url ($m.Value.Split('.')[1]) | ConvertFrom-Json
                if ($claims.role -eq 'anon') { return $m.Value }
            } catch { }
        }
    }
    throw 'Could not find lua.tools sign-in settings in the LuaTools app.'
}

function Read-Session {
    if (-not (Test-Path -LiteralPath $SessionFile)) { return $null }
    try {
        $plain = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($SessionFile), $null, 'CurrentUser')
        return [Text.Encoding]::UTF8.GetString($plain) | ConvertFrom-Json
    } catch {
        return $null
    }
}

function Save-Session($response) {
    $meta = $response.user.user_metadata
    $name = @($meta.custom_claims.global_name, $meta.full_name, $meta.name, $meta.user_name, $response.user.email) |
        Where-Object { $_ } | Select-Object -First 1
    $expires = if ($response.expires_at) { [long]$response.expires_at } else { [DateTimeOffset]::UtcNow.ToUnixTimeSeconds() + [long]$response.expires_in }
    $session = @{ access_token = $response.access_token; refresh_token = $response.refresh_token; expires_at = $expires; name = [string]$name; avatar = [string]$meta.avatar_url }
    $plain = [Text.Encoding]::UTF8.GetBytes(($session | ConvertTo-Json -Compress))
    [IO.File]::WriteAllBytes($SessionFile, [Security.Cryptography.ProtectedData]::Protect($plain, $null, 'CurrentUser'))
    return $session
}

function Remove-Session { if (Test-Path -LiteralPath $SessionFile) { Remove-Item -LiteralPath $SessionFile -Force } }

# JSON from lua.tools, always read as UTF-8 (Windows PowerShell 5.1's Invoke-RestMethod falls back to Latin-1)
function Invoke-Json($uri, $headers, $body) {
    $params = @{ Uri = $uri; UserAgent = $UserAgent; UseBasicParsing = $true; TimeoutSec = 30 }
    if ($headers) { $params.Headers = $headers }
    if ($body) { $params.Method = 'Post'; $params.ContentType = 'application/json'; $params.Body = [Text.Encoding]::UTF8.GetBytes(($body | ConvertTo-Json -Compress)) }
    $response = Invoke-WebRequest @params
    [Text.Encoding]::UTF8.GetString($response.RawContentStream.ToArray()) | ConvertFrom-Json
}

function Invoke-SupabaseToken($grant, $body) {
    Invoke-Json ($Supabase + '/auth/v1/token?grant_type=' + $grant) @{ apikey = (Get-AnonKey) } $body
}

# a valid access token, refreshed when it expires within 2 minutes (Supabase rotates the refresh token each time)
function Get-AccessToken {
    $session = Read-Session
    if (-not $session) { throw 'Not signed in to lua.tools. Sign in on the plugin''s settings page.' }
    if ([long]$session.expires_at - 120 -gt [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { return $session.access_token }
    try {
        $fresh = Invoke-SupabaseToken 'refresh_token' @{ refresh_token = $session.refresh_token }
    } catch {
        $code = $_.Exception.Response.StatusCode.value__
        if ($code -ge 400 -and $code -lt 500) { Remove-Session; throw 'The lua.tools sign-in expired. Sign in again on the plugin''s settings page.' }
        throw ('Could not reach lua.tools: ' + $_.Exception.Message)
    }
    return (Save-Session $fresh).access_token
}

# background jobs write their state to jobs\<name>.json; main.lua reads it directly when the page polls
function Write-Job($name, $state) {
    if (-not (Test-Path -LiteralPath $JobsDir)) { New-Item -ItemType Directory -Path $JobsDir | Out-Null }
    $state.updated = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    $path = Join-Path $JobsDir ($name + '.json')
    $text = $state | ConvertTo-Json -Compress -Depth 6
    $text = [regex]::Replace($text, '[^\x00-\x7f]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
    Write-Utf8 ($path + '.tmp') $text
    Move-Item -LiteralPath ($path + '.tmp') -Destination $path -Force
}

# Runs this script again as a hidden background process with the same request (copied, since main.lua deletes its
# request file when the first process answers). Returns $true in the first process, which should then answer
# "started" and stop.
function Start-Detached($scriptPath, $requestPath, $jobName) {
    if ($env:LTT_DETACHED) { return $false }
    if (-not (Test-Path -LiteralPath $JobsDir)) { New-Item -ItemType Directory -Path $JobsDir | Out-Null }
    $copy = Join-Path $JobsDir ($jobName + '.request.json')
    Copy-Item -LiteralPath $requestPath -Destination $copy -Force
    $env:LTT_DETACHED = '1'
    Start-Process -FilePath 'powershell.exe' -WindowStyle Hidden -ArgumentList @(
        '-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $scriptPath + '"'), ('"' + $copy + '"'))
    return $true
}

function Get-Sha256($path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($path)
    try { return (-join ($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') })) } finally { $stream.Dispose(); $sha.Dispose() }
}
