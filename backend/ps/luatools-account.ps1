# lua.tools account. Request: { action: "status" | "signin" | "signout" }.
#  status : { success, signedIn, name, avatar }
#  signin : starts itself in the background and answers { success, started }. The background run opens the lua.tools
#           Discord sign-in in the browser, waits up to 5 minutes for http://localhost:53789/callback?code=..., trades
#           the code for a session and saves it. Progress: jobs\signin.json { state: waiting | done | error, name, error }
#  signout: forgets this plugin's session (the LuaTools app's own sign-in is not affected)
. (Join-Path $PSScriptRoot 'common.ps1')
. (Join-Path $PSScriptRoot 'lt-common.ps1')

$request = Read-Request $args[0]

switch ($request.action) {
    'status' {
        $session = Read-Session
        if ($session) { Out-Result @{ success = $true; signedIn = $true; name = $session.name; avatar = $session.avatar } }
        else { Out-Result @{ success = $true; signedIn = $false } }
        return
    }
    'signout' {
        Remove-Session
        Out-Result @{ success = $true; signedIn = $false }
        return
    }
    'signin' { }
    default { Out-Result @{ success = $false; error = 'Unknown action.' }; return }
}

if (Start-Detached $PSCommandPath $args[0] 'signin') {
    Write-Job 'signin' @{ state = 'waiting' }
    Out-Result @{ success = $true; started = $true }
    return
}

$listener = $null
try {
    $anon = Get-AnonKey
    $random = New-Object byte[] 48
    [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($random)
    $verifier = ConvertTo-Base64Url $random
    $challenge = ConvertTo-Base64Url ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::ASCII.GetBytes($verifier)))

    $listener = New-Object System.Net.HttpListener
    $listener.Prefixes.Add('http://localhost:53789/')
    try { $listener.Start() } catch { throw 'Port 53789 is busy. Is the LuaTools app signing in right now? Try again in a minute.' }

    $url = $Supabase + '/auth/v1/authorize?provider=discord&redirect_to=' + [uri]::EscapeDataString($Redirect) +
        '&code_challenge=' + $challenge + '&code_challenge_method=s256'
    Start-Process $url

    $deadline = (Get-Date).AddMinutes(5)
    $code = $null
    while (-not $code) {
        $wait = $listener.GetContextAsync()
        while (-not $wait.Wait(1000)) {
            if ((Get-Date) -gt $deadline) { throw 'Sign-in timed out (5 minutes). Try again.' }
        }
        $context = $wait.Result
        $query = [Web.HttpUtility]::ParseQueryString($context.Request.Url.Query)
        if ($context.Request.Url.AbsolutePath -ne '/callback') { $context.Response.StatusCode = 404; $context.Response.Close(); continue }
        $code = $query['code']
        $problem = $query['error_description']
        $message = if ($code) { 'Signed in to lua.tools for LuaTools Tools. You can close this tab.' } else { 'Sign-in was not completed: ' + [Net.WebUtility]::HtmlEncode([string]$problem) }
        $page = [Text.Encoding]::UTF8.GetBytes('<!doctype html><meta charset="utf-8"><title>LuaTools Tools</title><body style="font-family:sans-serif;background:#1b2838;color:#dcdedf;padding:40px"><h2>' + $message + '</h2></body>')
        $context.Response.ContentType = 'text/html; charset=utf-8'
        $context.Response.OutputStream.Write($page, 0, $page.Length)
        $context.Response.Close()
        if (-not $code) { throw ('Sign-in was not completed: ' + $problem) }
    }

    $response = Invoke-Json ($Supabase + '/auth/v1/token?grant_type=pkce') @{ apikey = $anon } @{ auth_code = $code; code_verifier = $verifier }
    $session = Save-Session $response
    Write-Job 'signin' @{ state = 'done'; name = $session.name }
} catch {
    Write-Job 'signin' @{ state = 'error'; error = $_.Exception.Message }
} finally {
    if ($listener) { $listener.Close() }
}
