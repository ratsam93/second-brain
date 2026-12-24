# Limits a folder to you, Windows itself (SYSTEM) and administrators, and shows it before and after.
#   powershell -ExecutionPolicy Bypass -File secure-folders.ps1 -Folder "C:\path" -WhatIf    only show
#   powershell -ExecutionPolicy Bypass -File secure-folders.ps1 -Folder "C:\path"            do it
[CmdletBinding(SupportsShouldProcess)]
param([Parameter(Mandatory)][string]$Folder)
$ErrorActionPreference = "Stop"
$path = (Resolve-Path -LiteralPath $Folder).ProviderPath.TrimEnd("\")
if (-not (Test-Path -LiteralPath $path -PathType Container)) { throw "$path is not a folder." }
$shared = $env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:USERPROFILE, (Split-Path $env:USERPROFILE)
if ($path -match "^[A-Za-z]:$" -or $shared -contains $path) { throw "$path is too important to change. Name one project folder." }

# A link leads to files elsewhere, and their rights would be changed too. The list does not look inside links.
function Find-Link($items) {
    foreach ($item in $items) {
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -and $item.LinkType) { $item.FullName }
        elseif ($item.PSIsContainer) { Find-Link (Get-ChildItem -LiteralPath $item.FullName -Force) }
    }
}
$links = @(Find-Link (Get-Item -LiteralPath $path -Force))
if ($links) {
    throw "Nothing was changed. These are links to files or folders somewhere else, whose rights would change too. Remove them or move them out first, then run this again:`n$($links -join "`n")"
}

"Before:"
icacls $path
if (-not $PSCmdlet.ShouldProcess($path, "Allow only you, SYSTEM and Administrators")) { return }

# Numbers instead of names (S-1-5-18 SYSTEM, S-1-5-32-544 Administrators), because names differ by language.
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allowed = $me, "S-1-5-18", "S-1-5-32-544"
icacls $path /inheritance:r /grant:r "*${me}:(OI)(CI)F" "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" /Q
if ($LASTEXITCODE) { throw "The rights of $path could not be changed." }
# Anyone else who was given rights on this folder by name.
$type = [System.Security.Principal.SecurityIdentifier]
foreach ($rule in (Get-Acl -LiteralPath $path).GetAccessRules($true, $false, $type)) {
    $sid = $rule.IdentityReference.Value
    if ($allowed -notcontains $sid) { icacls $path /remove "*$sid" /Q | Out-Null }
}
# Everything inside takes its rights from the folder again.
if (Get-ChildItem -LiteralPath $path -Force | Select-Object -First 1) {
    icacls "$path\*" /reset /T /C /Q
    if ($LASTEXITCODE) { Write-Warning "Some files inside could not be changed. Close the programs that use them and run this again." }
}
"After:"
icacls $path
