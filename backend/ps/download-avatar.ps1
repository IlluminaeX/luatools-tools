# Downloads your Steam profile picture (main.lua only passes avatars.*steamstatic.com links) into the global Goldberg
# settings folder as account_avatar.jpg / .png. Request: { url, dir }.
. (Join-Path $PSScriptRoot 'common.ps1')

try {
    $request = Read-Request $args[0]
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $client = New-Object Net.WebClient
    $bytes = $client.DownloadData($request.url)
    if ($bytes.Length -lt 4) { throw 'Steam sent an empty picture.' }
    $ext = if ($bytes[0] -eq 0xFF -and $bytes[1] -eq 0xD8) { '.jpg' } elseif ($bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) { '.png' } else { throw 'Steam did not send a jpg or png picture.' }
    New-Item -ItemType Directory -Force -Path $request.dir | Out-Null
    foreach ($old in '.png', '.jpg', '.jpeg') { Remove-Item -LiteralPath (Join-Path $request.dir ('account_avatar' + $old)) -Force -ErrorAction SilentlyContinue }
    [IO.File]::WriteAllBytes((Join-Path $request.dir ('account_avatar' + $ext)), $bytes)
    Out-Result @{ success = $true }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
