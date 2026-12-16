# Lets the user pick a profile picture and copies it to the global Goldberg settings folder as account_avatar.<ext>
# (gbe_fork reads png, jpg or jpeg). Request: { dir }. Other account_avatar.* files are removed first, so only one is
# used; account_avatar_default.* (the picture for players who have none) is left alone.
. (Join-Path $PSScriptRoot 'common.ps1')
if (Restart-Visible $PSCommandPath $args) { return }

try {
    $request = Read-Request $args[0]
    $owner = New-DialogOwner
    $dialog = New-Object System.Windows.Forms.OpenFileDialog -Property @{ Title = 'Goldberg profile picture'; Filter = 'Images (*.png;*.jpg;*.jpeg)|*.png;*.jpg;*.jpeg'; CheckFileExists = $true; Multiselect = $false }
    try { $dialog.InitialDirectory = [Environment]::GetFolderPath('MyPictures') } catch { }
    $picked = $dialog.ShowDialog($owner)
    $owner.Dispose()
    if ($picked -ne [System.Windows.Forms.DialogResult]::OK) { Out-Result @{ success = $false; cancelled = $true }; return }

    $source = $dialog.FileName
    $ext = [IO.Path]::GetExtension($source).ToLowerInvariant()
    if ($ext -notin '.png', '.jpg', '.jpeg') { throw 'Pick a .png, .jpg or .jpeg image.' }
    if ((Get-Item -LiteralPath $source).Length -gt 8MB) { throw 'That image is over 8 MB. Pick a smaller one.' }
    New-Item -ItemType Directory -Force -Path $request.dir | Out-Null
    foreach ($old in '.png', '.jpg', '.jpeg') { Remove-Item -LiteralPath (Join-Path $request.dir ('account_avatar' + $old)) -Force -ErrorAction SilentlyContinue }
    Copy-Item -LiteralPath $source -Destination (Join-Path $request.dir ('account_avatar' + $ext)) -Force
    Out-Result @{ success = $true }
} catch {
    Out-Result @{ success = $false; error = $_.Exception.Message }
}
